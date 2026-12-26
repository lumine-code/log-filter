const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Log Filter short timestamp ranges", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  let main, editor;
  beforeEach(async (t) => {
    for (const method of ["openPath", "openExternal", "openApplication", "showItemInFolder"])
      t.mock.method(lumine.shell, method, async () => {});
    t.mock.method(lumine.application, "openWindow", async () => {});
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    await lumine.packages.activatePackage("language-log");
    main = (await lumine.packages.activatePackage("log-filter")).mainModule;
    editor = await lumine.workspace.open("owned-short.log");
  });
  afterEach(async () => {
    editor?.destroy();
    await lumine.packages.deactivatePackage("log-filter");
  });
  for (const trailing of ["", "\n"]) {
    it(`shows both ends of a single log entry with ${trailing ? "a trailing newline" : "no newline"}`, async () => {
      editor.setText("2026-01-01 10:00:00 INFO single entry" + trailing);
      await editor.languageMode.ready;
      await editor.getBuffer().getLanguageMode().atTransactionEnd();
      main.showPanel(editor);
      await main.view.updateTimestamps();
      assert.equal(main.view.timestamps.style.display, "");
      assert.equal(main.view.timestampStart.textContent, "01-01-2026 10:00:00");
      assert.equal(main.view.timestampEnd.textContent, "01-01-2026 10:00:00");
    });
  }
  it("keeps an explicit local year 2001 in the displayed range", async () => {
    editor.setText("2001-03-04 05:06:07 INFO first\n2001-03-04 05:06:08 INFO last");
    await editor.languageMode.ready;
    await editor.getBuffer().getLanguageMode().atTransactionEnd();
    main.showPanel(editor);
    await main.view.updateTimestamps();
    assert.equal(main.view.timestampStart.textContent, "04-03-2001 05:06:07");
    assert.equal(main.view.timestampEnd.textContent, "04-03-2001 05:06:08");
  });
});
