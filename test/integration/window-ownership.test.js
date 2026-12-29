const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Log Filter window ownership", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  let main, first, second, extra;
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("log-filter")).mainModule;
    first = await lumine.workspace.open();
    extra = await lumine.workspace.openEditorWindow({ show: false });
    second = lumine.workspace.buildTextEditor();
    extra.getEditorContainer().getActivePane().activateItem(second);
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("log-filter");
    await lumine.workspace.discardEditorWindows();
    first.destroy();
    second.destroy();
  });
  it("opens independent controls in the document that received the command", async () => {
    await lumine.commands.dispatch(first.element, "log-filter:toggle");
    const mainPanel = main.panel;
    await lumine.commands.dispatch(second.element, "log-filter:toggle");
    const record = main.records.get(extra);
    assert.equal(record.view.textEditor, second);
    assert.equal(record.view.getElement().ownerDocument, extra.getDocument());
    assert.equal(record.view.filterEditorElement.ownerDocument, extra.getDocument());
    assert.equal(main.panel, mainPanel);
    assert.equal(main.view.textEditor, first);
    await lumine.commands.dispatch(second.element, "log-filter:toggle");
    assert.equal(record.panel, null);
    assert.equal(main.panel, mainPanel);
  });

  it("returns focus to the filtered editor in the invoking window", async (t) => {
    await lumine.commands.dispatch(second.element, "log-filter:toggle");
    const view = main.records.get(extra).view;
    const focusEditor = t.mock.method(second.element, "focus", () => {});
    const focusWorkspace = t.mock.method(lumine.workspace.getElement(), "focus", () => {});
    view.focusTextEditor();
    assert.equal(focusEditor.mock.callCount(), 1);
    assert.equal(focusWorkspace.mock.callCount(), 0);
  });
});
