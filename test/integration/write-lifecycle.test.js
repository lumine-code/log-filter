const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Log Filter write completion ownership", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  it("does not restore a retired write over a replacement activation's draft", async (t) => {
    lumine.config.set("log-filter.autoShow", true);
    await lumine.packages.activatePackage("language-log");
    let main = (await lumine.packages.activatePackage("log-filter")).mainModule;
    const editor = await lumine.workspace.open("sample.log");
    await editor.languageMode.ready;
    const view = main.view;
    const store = main.workspaceState;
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
      await lumine.packages.deactivatePackage("log-filter");
      main = (await lumine.packages.activatePackage("log-filter")).mainModule;
      const replacement = main.view;
      assert.notEqual(replacement, view);
      replacement.filterBuffer.setText("new activation draft");
      const restore = t.mock.method(replacement, "restoreState");
      release();
      await saving;

      assert.equal(replacement.filterBuffer.getText(), "new activation draft");
      assert.equal(restore.mock.callCount(), 0);
    } finally {
      release();
      await saving;
      await lumine.packages.deactivatePackage("log-filter");
    }
  });
});
