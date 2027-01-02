const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Emitter } = require("lumine");

const { formatTimestamp } = require("../../lib/util");

const LINES = [
  "2026-01-01 10:00:00 INFO server started",
  "2026-01-01 10:00:01 WARNING disk almost full",
  "2026-01-01 10:00:02 ERROR connection lost",
  "2026-01-01 10:00:03 INFO retrying",
  "2026-01-01 10:00:04 ERROR gave up",
];

describe("log-filter", () => {
  let workspaceElement, mainModule, editor, Filter;

  const getPanel = () =>
    lumine.workspace.getBottomPanels().find((panel) => panel.className === "log-filter-panel");

  beforeEach(async () => {
    workspaceElement = lumine.views.getView(lumine.workspace);
    globalThis.attachToDOM(workspaceElement);
    await lumine.packages.activatePackage("language-log");

    const pack = await lumine.packages.activatePackage("log-filter");
    mainModule = pack.mainModule;
    // Reacquire helpers from the active package generation. The test runner
    // unloads package modules between specs, so a top-level require would spy
    // on a discarded Filter constructor rather than the one FilterView uses.
    Filter = require("../../lib/filter");

    editor = await lumine.workspace.open("sample.log");
    editor.setText(LINES.join("\n"));
    await editor.languageMode.ready;
    await editor.getBuffer().getLanguageMode().atTransactionEnd();
  });

  describe("the filter engine", () => {
    let filter;

    beforeEach(() => {
      filter = new Filter(editor);
    });

    afterEach(() => filter.destroy());

    it("hides the lines a query does not match", () => {
      filter.filterText("ERROR");
      assert.deepEqual(filter.getHiddenRows(), [0, 1, 3]);
    });

    it("matches the query literally unless regex mode is enabled", async () => {
      filter.filterText("10:00:0.");
      assert.deepEqual(filter.getHiddenRows(), [0, 1, 2, 3, 4]);

      filter.setRegexEnabled(true);
      await filter.filterText("10:00:0.");
      assert.deepEqual(filter.getHiddenRows(), []);
    });

    it("ignores case until case sensitivity is enabled", () => {
      filter.filterText("error");
      assert.deepEqual(filter.getHiddenRows(), [0, 1, 3]);

      filter.setCaseInsensitive(false);
      filter.filterText("error");
      assert.deepEqual(filter.getHiddenRows(), [0, 1, 2, 3, 4]);
    });

    it("warns instead of throwing on an invalid regex", (t) => {
      t.mock.method(lumine.notifications, "addWarning", () => {});
      filter.setRegexEnabled(true);
      filter.filterText("([unclosed");

      assert.ok(lumine.notifications.addWarning.mock.callCount() > 0);
      assert.deepEqual(filter.getHiddenRows(), []);
    });

    it("keeps the configured number of lines around each match visible", () => {
      lumine.config.set("log-filter.adjacentLines", 1);
      filter.filterText("ERROR");
      // Rows 1 and 3 neighbour a match, row 0 does not.
      assert.deepEqual(filter.getHiddenRows(), [0]);

      lumine.config.set("log-filter.adjacentLines", 2);
      filter.filterText("ERROR");
      assert.deepEqual(filter.getHiddenRows(), []);
    });

    it("hides the lines carrying a filtered severity scope", async () => {
      await filter.filterLevels(["keyword.other.log.log-error"]);
      assert.deepEqual(filter.getHiddenRows(), [2, 4]);

      await filter.filterLevels(["keyword.other.log.log-info", "keyword.other.log.log-warning"]);
      assert.deepEqual(filter.getHiddenRows(), [0, 1, 3]);
    });

    it("merges the rows hidden by the query and by the severities", async () => {
      filter.filterText("ERROR");
      await filter.filterLevels(["keyword.other.log.log-error"]);
      assert.deepEqual(filter.getHiddenRows(), [0, 1, 2, 3, 4]);
      assert.equal(filter.getHiddenCount(), 5);
    });

    it("folds the hidden rows away and restores them when the query is cleared", () => {
      lumine.config.set("log-filter.foldPosition", "end-of-line");
      assert.equal(editor.getScreenLineCount(), 5);

      filter.filterText("ERROR");
      // Rows 0-1 collapse into one screen row, row 3 folds into row 2.
      assert.equal(editor.getScreenLineCount(), 3);

      filter.filterText("");
      assert.equal(editor.getScreenLineCount(), 5);
    });

    it("anchors the fold between the lines by default", () => {
      filter.filterText("ERROR");

      // Row 3 now folds onto itself instead of onto row 2, so it keeps its own
      // screen row and only its text is collapsed.
      assert.equal(editor.getScreenLineCount(), 4);
      assert.equal(editor.lineTextForScreenRow(1), LINES[2]);
    });
  });

  describe("the panel", () => {
    beforeEach(() => {
      lumine.config.set("log-filter.autoShow", true);
    });

    it("renders labeled actions with the shared outline icons and no external symbols", () => {
      const view = mainModule.view;
      assert.equal(view.element.querySelectorAll("symbol, use").length, 0);
      for (const [button, label, name] of [
        [view.closeButton, "Close log filter", "clear"],
        [view.tailButton, "Tail on file changes", "arrow-down"],
        [view.regexButton, "Use Regex", "regex"],
        [view.caseSensitiveButton, "Match Case", "match-case"],
        [view.levelButtons.get("verbose"), "Hide Verbose entries", "eye"],
        [view.levelButtons.get("info"), "Hide Info entries", "info"],
        [view.levelButtons.get("debug"), "Hide Debug entries", "bug"],
        [view.levelButtons.get("warning"), "Hide Warning entries", "warning"],
        [view.levelButtons.get("error"), "Hide Error entries", "caution"],
      ]) {
        assert.equal(button.getAttribute("aria-label"), label);
        const svg = button.querySelector("svg");
        assert.equal(svg.getAttribute("aria-hidden"), "true");
        assert.equal(
          svg.querySelector("path").getAttribute("d"),
          lumine.icons.getData(name, { set: "svg" }).d,
        );
        const style = getComputedStyle(svg);
        assert.equal(style.fill, "none");
        assert.equal(style.stroke, getComputedStyle(button).color);
        assert.equal(style.pointerEvents, "none");
      }
      const arrows = view.timestamps.querySelectorAll("svg > path");
      assert.deepEqual(
        Array.from(arrows, (path) => path.getAttribute("d")),
        ["previous", "next"].map((name) => lumine.icons.getData(name, { set: "svg" }).d),
      );
      view.regexButton.click();
      assert.equal(view.regexButton.getAttribute("aria-pressed"), "true");
      assert.equal(view.caseSensitiveButton.getAttribute("aria-pressed"), "false");
    });

    it("persists per-file filters and applies project storage updates to the existing view", async () => {
      const view = mainModule.view;
      view.filterBuffer.setText("ERROR");
      await view.saveState();
      assert.equal(mainModule.workspaceState.get("filters")[editor.getPath()].filterText, "ERROR");

      await mainModule.workspaceState.update("filters", {
        [editor.getPath()]: { filterText: "WARNING", caseInsensitive: true },
      });
      assert.equal(mainModule.view, view);
      assert.equal(view.filterBuffer.getText(), "WARNING");
      assert.deepEqual(view.filter.getHiddenRows(), [0, 2, 3, 4]);
    });

    it("keeps an in-progress query and its selection when another file's filter changes", async (t) => {
      const view = mainModule.view;
      view.filterBuffer.setText("ERROR");
      await view.saveState();
      view.filterBuffer.setText("disk");
      view.filterEditor.setSelectedBufferRange([
        [0, 1],
        [0, 3],
      ]);
      const restore = t.mock.method(view, "restoreState");
      const refold = t.mock.method(view.filter, "refold");

      await mainModule.workspaceState.mutate("filters", (filters) => ({
        ...filters,
        "another.log": { filterText: "INFO" },
      }));

      assert.equal(view.filterBuffer.getText(), "disk");
      assert.equal(view.filterEditor.getSelectedText(), "is");
      assert.equal(restore.mock.callCount(), 0);
      assert.equal(refold.mock.callCount(), 0);
    });

    it("applies a later committed filter after a local write finishes", async (t) => {
      const view = mainModule.view;
      const store = mainModule.workspaceState;
      const mutate = store.mutate.bind(store);
      let release;
      let didCommit;
      const committed = new Promise((resolve) => (didCommit = resolve));
      t.mock.method(store, "mutate", (...args) =>
        mutate(...args).then(
          (value) =>
            new Promise((resolve) => {
              release = () => resolve(value);
              didCommit();
            }),
        ),
      );
      view.filterBuffer.setText("ERROR");
      const saving = view.saveState();
      await committed;
      await store.update("filters", {
        [editor.getPath()]: { filterText: "WARNING", caseInsensitive: true },
      });
      release();
      await saving;

      assert.equal(view.filterBuffer.getText(), "WARNING");
      assert.deepEqual(view.filter.getHiddenRows(), [0, 2, 3, 4]);
    });

    it("restores the incoming project's filters while an outgoing write is still pending", async (t) => {
      const view = mainModule.view;
      const store = mainModule.workspaceState;
      const originalPaths = lumine.project.getPaths();
      lumine.project.setPaths([require("node:path").resolve(__dirname, "../../spec")]);
      await store.update("filters", {
        [editor.getPath()]: { filterText: "WARNING", caseInsensitive: true },
      });
      lumine.project.setPaths(originalPaths);
      const mutate = store.mutate.bind(store);
      let release;
      let didCommit;
      const committed = new Promise((resolve) => (didCommit = resolve));
      t.mock.method(store, "mutate", (...args) =>
        mutate(...args).then(
          (value) =>
            new Promise((resolve) => {
              release = () => resolve(value);
              didCommit();
            }),
        ),
      );
      view.filterBuffer.setText("ERROR");
      const saving = view.saveState();
      await committed;
      try {
        lumine.project.setPaths([require("node:path").resolve(__dirname, "../../spec")]);
        assert.equal(view.filterBuffer.getText(), "WARNING");
        assert.deepEqual(view.filter.getHiddenRows(), [0, 2, 3, 4]);
        view.filterBuffer.setText("incoming draft");
        release();
        await saving;
        assert.equal(view.filterBuffer.getText(), "incoming draft");
        assert.equal(store.get("filters")[editor.getPath()].filterText, "WARNING");
      } finally {
        release();
        await saving;
        lumine.project.setPaths(originalPaths);
      }
    });

    it("closes the center editor from its input and follows the remaining log", async () => {
      const closingEditor = await lumine.workspace.open("second.log");
      await closingEditor.languageMode.ready;
      const view = mainModule.view;

      await lumine.commands.dispatch(view.filterEditorElement, "core:close");

      assert.equal(closingEditor.isDestroyed(), true);
      assert.ok(getPanel());
      assert.equal(mainModule.view.textEditor, editor);
      assert.equal(editor.isDestroyed(), false);
    });

    it("tolerates package teardown while the grammar changes", (t) => {
      t.mock.method(lumine.config, "get", () => undefined);

      assert.doesNotThrow(() => mainModule.isLogEditor(editor));
      assert.equal(mainModule.isLogEditor(editor), false);
    });

    it("opens for a log grammar and closes again on toggle", () => {
      assert.ok(getPanel());

      lumine.commands.dispatch(workspaceElement, "log-filter:toggle");
      assert.ok(!getPanel());

      lumine.commands.dispatch(workspaceElement, "log-filter:toggle");
      assert.ok(getPanel());
    });

    it("does not open on its own for other grammars", async () => {
      const plain = await lumine.workspace.open("notes.txt");
      assert.notEqual(plain.getGrammar().scopeName, "source.log");
      assert.ok(!getPanel());

      // ...but the command still opens it, without the severity buttons.
      lumine.commands.dispatch(workspaceElement, "log-filter:toggle");
      assert.ok(getPanel());
      assert.equal(mainModule.view.levelButtonGroup.style.display, "none");
    });

    it("stays closed when the automatic panel is disabled", async () => {
      lumine.config.set("log-filter.autoShow", false);
      assert.ok(!getPanel());

      const other = await lumine.workspace.open("other.log");
      other.setText(LINES.join("\n"));
      assert.ok(!getPanel());
    });

    it("keeps the manual panel with its folded document across tab switches", async (t) => {
      lumine.config.set("log-filter.autoShow", false);
      await lumine.commands.dispatch(workspaceElement, "log-filter:toggle");
      const view = mainModule.view;
      view.filterBuffer.setText("ERROR");
      await view.confirm();
      assert.equal(editor.getScreenLineCount(), 4);
      const other = await lumine.workspace.open("notes.txt");
      assert.ok(!getPanel());
      const timestamps = t.mock.method(view.filter, "getTimestamps", () => null);
      view.updateTimestamps();
      const hiddenQueries = timestamps.mock.callCount();
      const pane = lumine.workspace.paneForItem(editor);
      pane.activateItem(editor);
      assert.ok(getPanel());
      assert.equal(mainModule.view, view);
      assert.equal(hiddenQueries, 0);
      assert.equal(timestamps.mock.callCount(), 1);
      assert.equal(view.filterBuffer.getText(), "ERROR");
      assert.equal(editor.getScreenLineCount(), 4);
      view.closeButton.click();
      assert.equal(editor.getScreenLineCount(), 5);
      pane.activateItem(other);
      pane.activateItem(editor);
      assert.ok(!getPanel());
      other.destroy();
    });

    it("filters the editor when the query is confirmed", () => {
      const view = mainModule.view;
      view.filterBuffer.setText("ERROR");
      lumine.commands.dispatch(view.filterEditorElement, "core:confirm");

      assert.equal(editor.getScreenLineCount(), 4);
      assert.equal(view.descriptionLabel.textContent, "Showing 2 of 5 log lines");
    });

    it("filters the editor when a severity button is clicked", async (t) => {
      const view = mainModule.view;
      const toggle = t.mock.method(view, "toggleLevel");
      view.levelButtons.get("error").click();
      await toggle.mock.calls.at(-1).result;

      assert.deepEqual(view.filter.getHiddenRows(), [2, 4]);
      assert.equal(editor.getScreenLineCount(), 5);
      assert.equal(view.levelButtons.get("error").classList.contains("selected"), true);
      assert.equal(view.levelButtons.get("error").getAttribute("aria-pressed"), "true");
    });

    it("restores every line when the panel is closed", () => {
      const view = mainModule.view;
      view.filterBuffer.setText("ERROR");
      lumine.commands.dispatch(view.filterEditorElement, "core:confirm");
      assert.equal(editor.getScreenLineCount(), 4);

      view.closeButton.click();
      assert.ok(!getPanel());
      assert.equal(editor.getScreenLineCount(), 5);
    });

    it("reapplies the filter of an editor it is reopened on", async () => {
      const view = mainModule.view;
      view.filterBuffer.setText("ERROR");
      lumine.commands.dispatch(view.filterEditorElement, "core:confirm");
      // The state is stored when the filter input settles.
      await conditionPromise(
        () => view.store.get(editor)?.filterText === "ERROR",
        "filter state to be saved",
      );

      lumine.commands.dispatch(workspaceElement, "log-filter:toggle");
      assert.equal(editor.getScreenLineCount(), 5);

      lumine.commands.dispatch(workspaceElement, "log-filter:toggle");
      assert.equal(mainModule.view.filterBuffer.getText(), "ERROR");
      assert.equal(editor.getScreenLineCount(), 4);
    });

    it("closes when the editor it filters is destroyed", () => {
      editor.destroy();
      assert.ok(!getPanel());
      assert.equal(mainModule.view, null);
    });
  });

  describe("timestamps", () => {
    it("shows timestamps after querying an editor that has already tokenized", async (t) => {
      mainModule.closePanel();
      const onDidTokenize = t.mock.method(editor, "onDidTokenize");

      mainModule.showPanel(editor);
      const view = mainModule.view;
      await view.updateTimestamps();

      assert.equal(view.timestamps.style.display, "");
      assert.equal(view.timestampStart.textContent, "01-01-2026 10:00:00");
      assert.equal(view.timestampEnd.textContent, "01-01-2026 10:00:04");
      assert.ok(onDidTokenize.mock.callCount() > 0);
    });

    it("shows timestamps when a cold editor finishes tokenizing", (t) => {
      mainModule.closePanel();
      let timestampsReady = false;
      t.mock.method(Filter.prototype, "getTimestamps", () =>
        timestampsReady
          ? { start: new Date(2026, 0, 1, 10, 0, 0), end: new Date(2026, 0, 1, 10, 0, 4) }
          : undefined,
      );
      const tokenization = new Emitter();
      t.mock.method(editor, "onDidTokenize", (callback) =>
        tokenization.on("did-tokenize", callback),
      );

      mainModule.showPanel(editor);

      const view = mainModule.view;
      assert.equal(view.timestamps.style.display, "none");

      timestampsReady = true;
      tokenization.emit("did-tokenize");

      assert.equal(view.timestamps.style.display, "");
      assert.equal(view.timestampStart.textContent, "01-01-2026 10:00:00");
      assert.equal(view.timestampEnd.textContent, "01-01-2026 10:00:04");
      tokenization.dispose();
    });

    it("does not update timestamps after teardown during tokenization", (t) => {
      mainModule.closePanel();
      let timestampsReady = false;
      t.mock.method(Filter.prototype, "getTimestamps", () =>
        timestampsReady
          ? { start: new Date(2026, 0, 1, 10, 0, 0), end: new Date(2026, 0, 1, 10, 0, 4) }
          : undefined,
      );
      const tokenization = new Emitter();
      t.mock.method(editor, "onDidTokenize", (callback) =>
        tokenization.on("did-tokenize", callback),
      );

      mainModule.showPanel(editor);

      const view = mainModule.view;
      const updateTimestamps = t.mock.method(view, "updateTimestamps");
      mainModule.closePanel();
      timestampsReady = true;
      tokenization.emit("did-tokenize");

      assert.equal(mainModule.view, null);
      assert.equal(updateTimestamps.mock.callCount(), 0);
      assert.equal(view.timestamps.style.display, "none");
      tokenization.dispose();
    });

    it("formats timestamps as DD-MM-YYYY HH:mm:ss", () => {
      assert.equal(formatTimestamp(new Date(2026, 0, 2, 3, 4, 5)), "02-01-2026 03:04:05");
    });

    it("parses ISO-like timestamps", () => {
      const filter = new Filter(editor);
      const time = filter.parseTimestamp("2026-03-04 05:06:07");

      assert.equal(time instanceof Date, true);
      assert.equal(time.getFullYear(), 2026);
      assert.equal(time.getMonth(), 2);
      assert.equal(time.getDate(), 4);
      assert.equal(time.getHours(), 5);
      assert.equal(time.getMinutes(), 6);
      assert.equal(time.getSeconds(), 7);
      assert.equal(
        filter.parseTimestamp("2026-03-04T05:06:07.123").getTime(),
        new Date(2026, 2, 4, 5, 6, 7, 123).getTime(),
      );
      filter.destroy();
    });

    describe("explicit timezones", () => {
      let filter;

      beforeEach(() => {
        filter = new Filter(editor);
      });

      afterEach(() => filter.destroy());

      it("preserves UTC and an explicit year", () => {
        assert.equal(
          filter.parseTimestamp("2001-10-08T12:34:56Z").getTime(),
          Date.UTC(2001, 9, 8, 12, 34, 56),
        );
      });

      it("preserves a positive offset", () => {
        assert.equal(
          filter.parseTimestamp("2026-10-08T12:34:56+05:00").getTime(),
          Date.UTC(2026, 9, 8, 7, 34, 56),
        );
      });

      it("preserves a negative offset with nonzero minutes", () => {
        assert.equal(
          filter.parseTimestamp("2026-10-08T12:34:56-03:30").getTime(),
          Date.UTC(2026, 9, 8, 16, 4, 56),
        );
      });

      it("accepts compact numeric offsets", () => {
        assert.equal(
          filter.parseTimestamp("2026-10-08 12:34:56+0530").getTime(),
          Date.UTC(2026, 9, 8, 7, 4, 56),
        );
        assert.equal(
          filter.parseTimestamp("2026-10-08 12:34:56-0330").getTime(),
          Date.UTC(2026, 9, 8, 16, 4, 56),
        );
      });

      it("preserves milliseconds with bracket and decimal-comma normalization", () => {
        assert.equal(
          filter.parseTimestamp("[2026-10-08T12:34:56,789+05:00]").getTime(),
          Date.UTC(2026, 9, 8, 7, 34, 56, 789),
        );
        assert.equal(
          filter.parseTimestamp("2026-10-08 12:34:56.123z").getTime(),
          Date.UTC(2026, 9, 8, 12, 34, 56, 123),
        );
      });

      it("preserves an offset through the raw log-line fallback", async () => {
        await lumine.packages.activatePackage("language-text");
        editor.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
        editor.setText("2026-10-08T12:34:56.789-03:30 INFO server started");
        assert.equal(
          (await filter.getRowTimestamp(0)).getTime(),
          Date.UTC(2026, 9, 8, 16, 4, 56, 789),
        );
      });

      it("rejects an invalid explicit offset instead of treating it as local time", () => {
        assert.equal(filter.parseTimestamp("2026-10-08T12:34:56+25:00"), false);
      });
    });

    it("assumes the current year for year-less timestamps", () => {
      const filter = new Filter(editor);
      const time = filter.parseTimestamp("Dec 25 13:00:00");

      assert.equal(time instanceof Date, true);
      assert.equal(time.getFullYear(), new Date().getFullYear());
      filter.destroy();
    });

    it("rejects unparsable timestamps", () => {
      const filter = new Filter(editor);
      assert.equal(filter.parseTimestamp("not a timestamp"), false);
      filter.destroy();
    });
  });
});
