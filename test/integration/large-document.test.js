const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { TextBuffer } = require("lumine");

describe("Log Filter compressed source operations", () => {
  let editor, filter;
  beforeEach(async () => {
    await lumine.packages.activatePackage("log-filter");
    editor = lumine.workspace.buildTextEditor();
    filter = new (require("../../lib/filter"))(editor);
  });
  afterEach(async () => {
    filter?.destroy();
    editor?.destroy();
    await lumine.packages.deactivatePackage("log-filter");
  });

  it("represents a million hidden rows with one interval and one fold", async () => {
    editor.setText("line\n".repeat(1000000));
    await filter.filterText("missing");
    assert.equal(filter.getHiddenCount(), 1000001);
    assert.deepEqual(filter.getHiddenRowRanges(), [[0, 1000000]]);
    assert.equal(editor.displayLayer.foldsMarkerLayer.getMarkerCount(), 1);
    assert.throws(
      () => filter.getHiddenRows(),
      (error) => error instanceof Error && /materialization budget/.test(error.message),
    );
    filter.filterText("");
    assert.ok(filter.getHiddenCount() === 0);
  });

  it("reuses the combined intervals for counts, reads and unchanged folds", async (t) => {
    editor.setText("keep\nhide\nkeep\nhide");
    await filter.filterText("keep");
    let hiddenLevels = [[0, 0]];
    t.mock.method(editor, "analyzeSyntax", (_path, _name, _args, { onChunk }) => {
      onChunk(hiddenLevels);
      return Promise.resolve({ count: hiddenLevels[0][1] + 1 });
    });
    const union = t.mock.method(require("../../lib/row-ranges").prototype, "union");
    await filter.filterLevels(["first"]);
    assert.equal(union.mock.callCount(), 1);
    const ranges = filter.getHiddenRowRanges();
    assert.deepEqual(ranges, [
      [0, 1],
      [3, 3],
    ]);
    ranges[0][1] = 100;
    assert.deepEqual(filter.getHiddenRows(), [0, 1, 3]);
    assert.equal(filter.getHiddenCount(), 3);
    assert.equal(union.mock.callCount(), 1);

    const fold = t.mock.method(editor, "foldBufferRange");
    hiddenLevels = [[0, 1]];
    await filter.filterLevels(["first and second"]);
    assert.deepEqual(filter.getHiddenRowRanges(), [
      [0, 1],
      [3, 3],
    ]);
    assert.equal(union.mock.callCount(), 2);
    assert.equal(fold.mock.callCount(), 0);
  });

  it("preserves manual folds through filtering, an edit, clearing and disposal", async () => {
    editor.setText("first\nsecond\nkeep\nhide\nkeep");
    const manual = editor.foldBufferRange([
      [0, 5],
      [1, 6],
    ]);
    const layer = editor.displayLayer.foldsMarkerLayer;
    const manualMarker = layer.getMarker(manual);
    await filter.filterText("keep");
    assert.equal(layer.getMarkerCount(), 3);
    assert.equal(layer.getMarker(manual), manualMarker);

    editor.getBuffer().append(" updated");
    assert.equal(layer.getMarkerCount(), 1);
    assert.equal(layer.getMarker(manual), manualMarker);
    assert.equal(editor.getBuffer().undo(), true);
    assert.equal(layer.getMarkerCount(), 1);
    assert.equal(layer.getMarker(manual), manualMarker);

    await filter.filterText("keep");
    filter.filterText("");
    assert.equal(layer.getMarkerCount(), 1);
    await filter.filterText("keep");
    filter.destroy();
    assert.equal(layer.getMarkerCount(), 1);
    assert.equal(layer.getMarker(manual), manualMarker);
  });

  it("only publishes an idle edit when the displayed line count changes", (t) => {
    editor.setText("line");
    const state = t.mock.fn();
    filter.onDidChangeState(state);
    const unfold = t.mock.method(editor, "unfoldAll");
    editor.getBuffer().append(" extended");
    assert.equal(state.mock.callCount(), 0);

    editor.getBuffer().append("\nnext");
    assert.deepEqual(
      state.mock.calls.map((call) => call.arguments),
      [[{ lines: 2, hidden: 0, working: false, status: null }]],
    );
    assert.equal(unfold.mock.callCount(), 0);
  });

  it("skips the remainder of a giant row after its first literal match", async () => {
    const source = TextBuffer.createTextSnapshot("word".repeat(1024 * 1024));
    let reads = 0;
    const wrapped = {
      length: source.length,
      lineCount: source.lineCount,
      lineStart: source.lineStart.bind(source),
      positionAt: source.positionAt.bind(source),
      charCodeAt: source.charCodeAt.bind(source),
      slice(start, end) {
        reads++;
        assert.ok(end - start < 65536);
        return source.slice(start, end);
      },
    };
    const visible = await require("../../lib/text-matches").literalRows(
      wrapped,
      /word/i,
      "word",
      0,
      () => {},
    );
    assert.deepEqual(visible.ranges, [[0, 0]]);
    assert.equal(reads, 1);
  });

  it("preserves native literal matching across CRLF, lone CR, Unicode and window boundaries", async () => {
    const lines = ["K I İ i Σ σ ς", "😀[literal]", "a\rb", "last\r"];
    const text = lines.slice(0, -1).join("\r\n") + "\r\n" + lines.at(-1);
    editor.setText(text);
    for (const query of ["k", "i", "σ", "😀", "[", "\r", "\n", "a\rb"]) {
      await filter.filterText(query);
      const expression = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      assert.deepEqual(
        filter.getHiddenRows(),
        lines.flatMap((line, row) => (expression.test(line) ? [] : [row])),
        query,
      );
    }
    editor.setText("x".repeat(32767) + "MATCH\nother");
    await filter.filterText("MATCH");
    assert.deepEqual(filter.getHiddenRows(), [1]);
  });

  it("tests regexes against complete individual rows with native anchors and lookaround", async () => {
    const lines = ["a", "ab", "ba", "", "a\r", "a\u2028", "b"];
    editor.setText(lines.join("\n"));
    const actualLines = [...editor.getBuffer().getTextSnapshot().lines()];
    filter.setRegexEnabled(true);
    for (const pattern of ["^a$", "(?<=a)b", "a(?=$)", "^$", "a\\nb", "\\r", ".", "\\s"]) {
      await filter.filterText(pattern);
      const expression = new RegExp(pattern, "i");
      assert.deepEqual(
        filter.getHiddenRows(),
        actualLines.flatMap((line, row) => (expression.test(line) ? [] : [row])),
        pattern,
      );
    }
  });

  it("rejects giant regex rows before reading them while literal filtering remains available", async () => {
    editor.setText("x".repeat(1024 * 1024 + 1));
    filter.setRegexEnabled(true);
    assert.equal(await filter.filterText("x"), false);
    assert.ok(filter.status.includes("regular-expression input budget"));
    assert.ok(filter.getHiddenCount() === 0);
    filter.setRegexEnabled(false);
    await filter.filterText("x");
    assert.equal(filter.status, null);
    assert.ok(filter.getHiddenCount() === 0);
  });

  it("bounds excessive fold fragmentation without applying a partial filter", async () => {
    editor.setText("show\nhide\n".repeat(10001));
    assert.equal(await filter.filterText("show"), false);
    assert.ok(filter.status.includes("10000"));
    assert.ok(filter.getHiddenCount() === 0);
    assert.ok(editor.displayLayer.foldsMarkerLayer.getMarkerCount() === 0);
  });

  it("terminates catastrophic regex work without blocking the UI or retaining stale rows", async () => {
    editor.setText("a".repeat(500) + "!");
    filter.setRegexEnabled(true);
    let responsive = false;
    const timer = setTimeout(() => (responsive = true), 25);
    try {
      assert.equal(await filter.filterText("^(a+)+$"), false);
      assert.equal(responsive, true);
      assert.ok(filter.status.includes("one-second"));
      assert.ok(filter.getHiddenCount() === 0);
      await filter.filterText("!");
      assert.equal(filter.status, null);
      assert.ok(filter.work.size === 0);
    } finally {
      clearTimeout(timer);
    }
  });

  it("cancels sparse work when a newer query or revision takes ownership", async () => {
    editor.setText("x".repeat(4 * 1024 * 1024));
    const older = filter.filterText("missing");
    const newer = filter.filterText("x");
    await Promise.all([older, newer]);
    assert.ok(filter.getHiddenCount() === 0);
    const pending = filter.filterText("missing");
    editor.getBuffer().append("changed");
    await pending;
    assert.ok(filter.getHiddenCount() === 0);
    assert.ok(filter.work.size === 0);
  });

  it("retires a regex worker before readiness without publishing late results", async () => {
    editor.setText("one\ntwo");
    const errors = [];
    const track = (event) => errors.push(event);
    window.addEventListener("error", track);
    window.addEventListener("unhandledrejection", track);
    try {
      filter.setRegexEnabled(true);
      const pending = filter.filterText("one");
      filter.setRegexEnabled(false);
      await filter.filterText("two");
      await pending;
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.deepEqual(filter.getHiddenRows(), [0]);
      assert.ok(filter.work.size === 0);
      assert.deepEqual(errors, []);
    } finally {
      window.removeEventListener("error", track);
      window.removeEventListener("unhandledrejection", track);
    }
  });

  it("ignores packets from severity requests that were replaced, edited or completed", async (t) => {
    editor.setText("first\nsecond\nthird");
    const requests = [];
    t.mock.method(editor, "analyzeSyntax", (_path, _name, _args, options) => {
      const { promise, resolve } = Promise.withResolvers();
      requests.push({ ...options, resolve });
      return promise;
    });
    const changed = t.mock.fn();
    filter.onDidChangeState(changed);
    const first = filter.filterLevels(["first"]);
    const second = filter.filterLevels(["second"]);
    assert.equal(requests[0].signal.aborted, true);
    assert.equal(changed.mock.callCount(), 1);

    editor.getBuffer().append(" updated");
    assert.equal(requests[1].signal.aborted, true);
    const third = filter.filterLevels(["third"]);
    requests[2].onChunk([[2, 2]]);
    requests[2].resolve({ count: 1 });
    queueMicrotask(() => requests[2].onChunk([[3, 3]]));
    await third;

    requests[0].onChunk([[0, 0]]);
    requests[1].onChunk([[1, 1]]);
    requests[2].onChunk([[3, 3]]);
    requests[0].resolve({ count: 1 });
    requests[1].resolve({ count: 1 });
    await Promise.all([first, second]);
    assert.deepEqual(filter.getHiddenRowRanges(), [[2, 2]]);
    assert.ok(filter.work.size === 0);
  });

  it("cleans worker startup resources when the platform rejects construction", async (t) => {
    const RegexWorker = require("../../lib/regex-worker-client");
    const controller = new AbortController();
    const remove = t.mock.method(controller.signal, "removeEventListener");
    const revoke = t.mock.method(URL, "revokeObjectURL");
    t.mock.method(globalThis, "Worker", function Worker() {
      throw new Error("worker unavailable");
    });
    const worker = new RegexWorker(controller.signal);
    await assert.rejects(
      worker.request({ rows: ["x"] }),
      (error) => error instanceof Error && error.message === "worker unavailable",
    );
    assert.ok(
      remove.mock.calls.some((call) => isDeepStrictEqual(call.arguments, ["abort", worker.abort])),
    );
    assert.ok(revoke.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [worker.url])));
    assert.equal(worker.disposed, true);
  });

  it("finds distant bounded timestamp tokens without whole-row reads", async (t) => {
    editor.setText("x".repeat(1024 * 1024) + " 2026-01-02T03:04:05Z");
    t.mock.method(editor, "lineTextForBufferRow", () => {
      throw new Error("whole row");
    });
    t.mock.method(editor, "getTextInBufferRange", () => {
      throw new Error("scope source read");
    });
    const range = editor.getBuffer().getRange();
    t.mock.method(editor, "bufferRangeForScopeAtPosition", () => range);
    const rows = await require("../../lib/timestamp-candidates")(editor, [0]);
    assert.deepEqual(rows, [["2026-01-02T03:04:05Z"]]);
  });

  it("guards oversized query metadata before reading or saving a draft", async (t) => {
    const View = require("../../lib/view");
    const view = Object.create(View.prototype);
    view.filterBuffer = {
      getLength: () => 600000000,
      getText: t.mock.fn(() => {
        throw new Error("giant query");
      }),
    };
    view.filter = { filterText: t.mock.fn() };
    view.store = { set: t.mock.fn() };
    await view.saveState();
    assert.equal(view.filterBuffer.getText.mock.callCount(), 0);
    assert.equal(view.store.set.mock.callCount(), 0);
    assert.ok(
      view.filter.filterText.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [""])),
    );
  });
});
