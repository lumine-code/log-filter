const { Emitter, CompositeDisposable } = require("lumine");
const RowRanges = require("./row-ranges");
const { literalRows, regexRows } = require("./text-matches");

const EMPTY_ROWS = new RowRanges();

function escapeRegExp(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

class Filter {
  constructor(textEditor) {
    this.textEditor = textEditor;
    this.buffer = textEditor.getBuffer();
    this.emitter = new Emitter();
    this.hiddenRows = { text: EMPTY_ROWS, levels: EMPTY_ROWS };
    this.combinedRows = EMPTY_ROWS;
    this.requests = { text: null, levels: null };
    this.revisions = {};
    this.foldIds = [];
    this.foldGeneration = 0;
    this.work = new Set();
    this.reportedFailures = new Map();
    this.errors = new Map();
    this.caseInsensitive = true;
    this.regexEnabled = false;
    this.updateState();

    this.subscriptions = new CompositeDisposable(
      this.buffer.onDidChangeText(({ origin }) => {
        const restoresFolds =
          this.ownedFolds && (origin === "undo" || origin === "redo" || origin === "mixed");
        if (
          this.requests.text ||
          this.requests.levels ||
          this.combinedRows.length ||
          restoresFolds
        ) {
          this.cancelRequests();
          this.hiddenRows.text = this.hiddenRows.levels = this.combinedRows = EMPTY_ROWS;
          this.unfold(restoresFolds);
        }
        this.updateState();
      }),
      textEditor.onDidStopChanging(() => {
        const revision = this.buffer.getTextRevision();
        if (this.lastQuery && this.revisions.text !== revision) this.filterText(this.lastQuery);
        if (this.lastScopes?.length && this.revisions.levels !== revision)
          this.filterLevels(this.lastScopes);
      }),
    );
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelRequests();
    this.timestampController?.abort();
    this.subscriptions.dispose();
    this.hiddenRows.text = this.hiddenRows.levels = this.combinedRows = EMPTY_ROWS;
    this.unfold();
    this.emitter.dispose();
  }

  cancelRequests() {
    const { text, levels } = this.requests;
    this.requests.text = this.requests.levels = null;
    this.work.delete("text");
    this.work.delete("levels");
    text?.abort();
    levels?.abort();
  }

  setCaseInsensitive(caseInsensitive) {
    if (this.caseInsensitive !== caseInsensitive) this.requests.text?.abort();
    this.caseInsensitive = caseInsensitive;
  }

  setRegexEnabled(regexEnabled) {
    if (this.regexEnabled !== regexEnabled) this.requests.text?.abort();
    this.regexEnabled = regexEnabled;
  }

  onDidChangeState(callback) {
    return this.emitter.on("did-change-state", callback);
  }

  get status() {
    return this.errors.size ? [...this.errors.values()].join("; ") : null;
  }

  updateState() {
    if (this.destroyed) return;
    const lines = this.textEditor.getLineCount();
    const hidden = this.combinedRows.length;
    const working = this.work.size > 0;
    const status = working ? null : this.status;
    const previous = this.state;
    if (
      previous &&
      previous.lines === lines &&
      previous.hidden === hidden &&
      previous.working === working &&
      previous.status === status
    )
      return;
    this.state = { lines, hidden, working, status };
    this.emitter.emit("did-change-state", this.state);
  }

  getHiddenRowRanges() {
    return this.combinedRows.ranges.map((range) => range.slice());
  }

  getHiddenRows() {
    return this.combinedRows.toArray();
  }

  getHiddenCount() {
    return this.combinedRows.length;
  }

  publishRows(kind, rows) {
    if (this.hiddenRows[kind].isEqual(rows)) return false;
    const other = this.hiddenRows[kind === "text" ? "levels" : "text"];
    const combined = other.length && rows.length ? rows.union(other) : rows.length ? rows : other;
    this.hiddenRows[kind] = rows;
    if (this.combinedRows.isEqual(combined)) return false;
    this.combinedRows = combined;
    return true;
  }

  reportFailure(kind, error) {
    this.errors.set(kind, error.message);
    const previous = this.reportedFailures.get(kind);
    const state = {
      message: error.message,
      query: this.lastQuery,
      regex: this.regexEnabled,
      scopes: this.lastScopes?.join("|"),
    };
    if (!previous || Object.keys(state).some((key) => previous[key] !== state[key])) {
      this.reportedFailures.set(kind, state);
      lumine.notifications.addWarning("Log Filter", { detail: error.message, dismissable: true });
    }
  }

  runFilter(kind, calculate) {
    if (this.destroyed || this.textEditor.isDestroyed()) return;
    const previous = this.requests[kind];
    const controller = (this.requests[kind] = new AbortController());
    const revision = (this.revisions[kind] = this.buffer.getTextRevision());
    previous?.abort();

    const { signal } = controller;
    const isCurrent = () =>
      !signal.aborted &&
      !this.destroyed &&
      !this.textEditor.isDestroyed() &&
      this.requests[kind] === controller &&
      this.buffer.getTextRevision() === revision;
    const check = () => {
      signal.throwIfAborted();
      if (!isCurrent())
        throw Object.assign(new Error("Log filter superseded"), { name: "AbortError" });
    };
    const finish = (rows, error) => {
      if (this.requests[kind] !== controller) return;
      const current = isCurrent();
      this.requests[kind] = null;
      this.work.delete(kind);
      if (!current) {
        this.updateState();
        return;
      }

      let changed;
      if (!error) {
        try {
          changed = this.publishRows(kind, rows);
        } catch (failure) {
          error = failure;
        }
      }
      if (error) {
        changed = this.publishRows(kind, EMPTY_ROWS);
        this.reportFailure(kind, error);
      } else {
        this.errors.delete(kind);
        this.reportedFailures.delete(kind);
      }

      let result;
      if (changed || (!this.work.has("folds") && this.hasMissingFolds())) result = this.refold();
      else this.updateState();
      if (!error) return result;
      return result?.then ? result.then(() => false) : false;
    };

    if (!isCurrent()) return;
    let result;
    try {
      result = calculate({ check, isCurrent, signal });
    } catch (error) {
      return finish(EMPTY_ROWS, error);
    }
    if (!result?.then) return finish(result);

    if (isCurrent()) {
      this.work.add(kind);
      this.updateState();
    }
    return result.then(finish, (error) => finish(EMPTY_ROWS, error));
  }

  filterText(query) {
    this.lastQuery = query;
    return this.runFilter("text", ({ check, signal }) => {
      if (!query) return EMPTY_ROWS;
      if (query.length > 65536)
        throw new Error("Filter queries are limited to 65536 UTF-16 units.");
      const expression = this.getRegexFromText(query);
      if (!expression) return EMPTY_ROWS;
      const source = this.buffer.getTextSnapshot();
      const adjacent = Math.max(0, lumine.config.get("log-filter.adjacentLines") || 0);
      const visible = this.regexEnabled
        ? regexRows(source, expression, adjacent, check, signal)
        : literalRows(source, expression, query, adjacent, check);
      const hidden = (rows) => {
        check();
        return rows.complement(source.lineCount);
      };
      return visible?.then ? visible.then(hidden) : hidden(visible);
    });
  }

  filterLevels(scopes) {
    const requestedScopes = (this.lastScopes = scopes.slice());
    return this.runFilter("levels", ({ isCurrent, signal }) => {
      if (!requestedScopes.length) return EMPTY_ROWS;
      const rows = new RowRanges();
      let accepting = true;
      return this.textEditor
        .analyzeSyntax(
          require.resolve("./syntax-analysis"),
          "levels",
          { scopes: requestedScopes },
          {
            signal,
            onChunk: (packet) => {
              if (!accepting || !isCurrent()) return;
              for (const [start, end] of packet) rows.add(start, end);
            },
          },
        )
        .then((summary) => {
          accepting = false;
          if (!isCurrent() || !summary) return EMPTY_ROWS;
          if (summary.count !== rows.length) throw new Error("Incomplete severity filter stream");
          return rows;
        });
    });
  }

  hasMissingFolds() {
    const { foldsMarkerLayer } = this.textEditor.displayLayer;
    return this.foldIds.some((id) => !foldsMarkerLayer.getMarker(id));
  }

  refold() {
    if (this.destroyed || this.textEditor.isDestroyed()) return;
    const generation = this.unfold();
    const isCurrent = () =>
      this.foldGeneration === generation && !this.destroyed && !this.textEditor.isDestroyed();
    if (!isCurrent()) return;

    const ranges = this.combinedRows.ranges;
    const endOfLine = lumine.config.get("log-filter.foldPosition") === "end-of-line";
    const fold = (start, end) => {
      const id = this.foldRows(start, end, endOfLine);
      if (this.textEditor.isDestroyed()) return;
      const { displayLayer } = this.textEditor;
      const marker = displayLayer.foldsMarkerLayer.getMarker(id);
      // Undo restores the original marker objects. Remember ownership weakly
      // so old history does not keep a second list of dead folds alive here.
      if (marker) (this.ownedFolds ??= new WeakSet()).add(marker);
      if (isCurrent()) this.foldIds.push(id);
      else displayLayer.destroyFold(id);
    };
    if (ranges.length <= 128) {
      for (const [start, end] of ranges) {
        if (!isCurrent()) break;
        fold(start, end);
      }
      this.updateState();
      return;
    }

    this.work.add("folds");
    this.updateState();
    return (async () => {
      let deadline = performance.now() + 4;
      for (const [start, end] of ranges) {
        if (!isCurrent()) return;
        fold(start, end);
        if (performance.now() >= deadline) {
          await new Promise((resolve) => setImmediate(resolve));
          deadline = performance.now() + 4;
        }
      }
    })().finally(() => {
      if (!isCurrent()) return;
      this.work.delete("folds");
      this.updateState();
    });
  }

  foldRows(start, end, endOfLine) {
    // At end of line the fold glyph stays on the preceding visible row.
    const from =
      endOfLine && start > 0 ? [start - 1, this.buffer.lineLengthForRow(start - 1)] : [start, 0];
    return this.textEditor.foldBufferRange([from, [end, this.buffer.lineLengthForRow(end)]]);
  }

  unfold(restored = false) {
    const generation = ++this.foldGeneration;
    this.work.delete("folds");
    const ids = this.foldIds;
    this.foldIds = [];
    if ((ids.length || restored) && !this.textEditor.isDestroyed()) {
      const display = this.textEditor.displayLayer;
      const layer = display.foldsMarkerLayer;
      const markers = restored
        ? layer.findMarkers({}).filter((marker) => this.ownedFolds.has(marker))
        : ids.map((id) => layer.getMarker(id)).filter(Boolean);
      display.destroyFoldMarkers(markers);
    }
    return generation;
  }

  getRegexFromText(text) {
    try {
      const pattern = this.regexEnabled ? text : escapeRegExp(text);
      return new RegExp(pattern, this.caseInsensitive ? "i" : "");
    } catch {
      lumine.notifications.addWarning("Log Filter", { detail: "Invalid filter regex" });
      return null;
    }
  }

  getFirstTimestamp() {
    return this.getRowTimestamp(0);
  }
  getLastTimestamp() {
    const result = this.getTimestamps();
    return result?.then ? result.then((value) => value?.end) : result?.end;
  }
  timestampRows(rows) {
    this.timestampController?.abort();
    const controller = (this.timestampController = new AbortController());
    const result = this.textEditor.getBuffer().getLanguageMode().asynchronousSyntax
      ? this.textEditor.analyzeSyntax(
          require.resolve("./syntax-analysis"),
          "timestamps",
          { rows },
          { signal: controller.signal },
        )
      : require("./timestamp-candidates")(this.textEditor, rows, { signal: controller.signal });
    const parse = (values) =>
      !values || controller.signal.aborted || this.destroyed
        ? null
        : values.map((candidates) =>
            candidates.map((value) => this.parseTimestamp(value)).find(Boolean),
          );
    return result?.then
      ? result.then(parse).catch((error) => {
          if (error.name === "AbortError") return null;
          throw error;
        })
      : parse(result);
  }
  getTimestamps() {
    const last = this.textEditor.getLastBufferRow();
    const result = this.timestampRows([0, last, last - 1, last - 2]);
    const finish = (values) =>
      values ? { start: values[0], end: values.slice(1).find(Boolean) } : null;
    return result?.then ? result.then(finish) : finish(result);
  }
  getRowTimestamp(row) {
    const result = this.timestampRows([row]);
    return result?.then ? result.then((values) => values?.[0]) : result?.[0];
  }

  parseTimestamp(timestamp) {
    const regexes = [/^\d{6}[-\s]/, /[0-9]{4}:[0-9]{2}/, /[0-9]T[0-9]/];
    const yearless =
      /^\[?(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s+\d{2}:\d{2}(?::\d{2})?\]?$/i.test(
        timestamp.trim(),
      );

    timestamp = timestamp.replace(/[[\]]?/g, "");
    timestamp = timestamp.replace(/,/g, ".");

    // An explicit zone identifies an instant. Normalize it to ISO before the
    // legacy local-time path strips suffixes or changes the date separator.
    const zoned = timestamp
      .trim()
      .match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:?\d{2})$/i);
    if (zoned) {
      const zone = zoned[3].replace(/^([+-]\d{2})(\d{2})$/, "$1:$2").toUpperCase();
      const time = new Date(`${zoned[1]}T${zoned[2]}${zone}`);
      return isNaN(time.getTime()) ? false : time;
    }

    timestamp = timestamp.replace(/([A-Za-z]*|[-+][0-9]{4}|[-+][0-9]{2}:[0-9]{2})$/, "");

    let part;
    const match = timestamp.match(regexes[0]);
    if ((part = match != null ? match[0] : undefined)) {
      part = `20${part.substr(0, 2)}-${part.substr(2, 2)}-${part.substr(4, 2)} `;
      timestamp = timestamp.replace(regexes[0], part);
    }
    if (timestamp.match(regexes[1])) {
      timestamp = timestamp.replace(":", " ");
    }

    if (timestamp.match(regexes[2])) {
      timestamp = timestamp.replace(/([0-9])T([0-9])/, "$1 $2");
    }

    if (timestamp.length < 8) {
      return false;
    }

    const time = new Date(timestamp);
    if (isNaN(time.getTime())) {
      return false;
    }
    // Date strings without a year (e.g. syslog "Dec 25 13:00") parse to 2001;
    // assume such timestamps belong to the current year.
    if (yearless && time.getFullYear() === 2001) {
      time.setFullYear(new Date().getFullYear());
    }
    return time;
  }
}

module.exports = Filter;
