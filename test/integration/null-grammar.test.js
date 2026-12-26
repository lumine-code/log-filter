const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("log-filter with no grammar", () => {
  let editor, main, execution;
  beforeEach(async () => {
    execution = lumine.grammars.syntaxExecution;
    lumine.grammars.syntaxExecution = "worker";
    const language = await lumine.packages.activatePackage("language-log");
    await language.resourceLoadPromise;
    lumine.config.set("log-filter.autoShow", false);
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage(path.join(__dirname, "../.."))).mainModule;
    editor = await lumine.workspace.open("null-grammar.log");
    editor.setText("INFO first\nERROR second\nINFO third");
  });
  afterEach(async () => {
    editor?.destroy();
    await lumine.packages.deactivatePackage("log-filter");
    lumine.grammars.syntaxExecution = execution;
  });

  it("removes folds and the view, then permits the log grammar to resume", () => {
    const grammar = editor.getGrammar();
    main.showPanel(editor);
    const view = main.view;
    view.filter.filterText("second");
    assert.ok(view.filter.getHiddenCount() > 0);
    editor.setGrammar(lumine.grammars.nullGrammar);
    assert.equal(main.view, null);
    assert.equal(view.filter.destroyed, true);
    assert.ok((view.filter.foldIds?.length ?? 0) === 0);
    main.showPanel(editor);
    assert.equal(main.view, null);
    editor.setGrammar(grammar);
    assert.notEqual(main.view, view);
    assert.equal(main.view.textEditor, editor);
  });

  it("restores the manual query while obsolete severity work remains unresolved", async (t) => {
    const grammar = editor.getGrammar();
    await editor.whenGrammarSettled();
    main.showPanel(editor);
    const view = main.view;
    view.filterBuffer.setText("second");
    view.confirm();
    const analyze = editor.analyzeSyntax.bind(editor);
    let release, oldOptions;
    t.mock.method(editor, "analyzeSyntax", (processor, method, args, options) => {
      if (method !== "levels" || release) return analyze(processor, method, args, options);
      oldOptions = options;
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    const pending = view.toggleLevel("info");
    editor.setGrammar(lumine.grammars.nullGrammar);
    assert.equal(oldOptions.signal.aborted, true);
    assert.equal(view.filter.destroyed, true);
    assert.equal(main.view, null);
    assert.equal(editor.getScreenLineCount(), 3);
    editor.getBuffer().append("\nINFO late");
    assert.doesNotThrow(() => main.toggleFocus({ target: editor.element }));
    editor.setGrammar(grammar);
    const resumed = main.view;
    assert.ok(resumed);
    assert.notEqual(resumed, view);
    assert.equal(resumed.filterBuffer.getText(), "second");
    await conditionPromise(() => resumed.filter.hiddenRows.levels.length === 3);
    assert.deepEqual(resumed.filter.hiddenRows.text.toArray(), [0, 2, 3]);
    oldOptions.onChunk([[1, 1]]);
    release({ count: 1 });
    await pending;
    assert.equal(main.view, resumed);
    assert.deepEqual(resumed.filter.hiddenRows.levels.toArray(), [0, 2, 3]);
    main.closePanel();
    editor.setGrammar(lumine.grammars.nullGrammar);
    editor.setGrammar(grammar);
    assert.equal(main.view, null);
  });

  it("releases paused-editor intent when that editor closes", () => {
    main.showPanel(editor);
    const record = main.recordFor();
    editor.setGrammar(lumine.grammars.nullGrammar);
    assert.equal(record.resumeEditor, editor);
    const subscription = record.resumeSubscription;
    editor.destroy();
    assert.equal(record.resumeEditor, null);
    assert.equal(record.resumeSubscription, null);
    assert.equal(subscription.disposed, true);
  });
});
