const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
describe("log-filter recovery bootstrap", () => {
  it("unloads after external initialization before activation", async () => {
    if (lumine.packages.isPackageLoaded("log-filter"))
      await lumine.packages.unloadPackage("log-filter", { serialize: false });
    const pack = lumine.packages.loadPackage("log-filter");
    pack.requireMainModule();
    pack.initializeForExternalUse("workspace restoration");
    assert.equal(pack.mainInitialized, true);
    assert.equal(pack.mainActivated, false);
    await assert.doesNotReject(lumine.packages.unloadPackage("log-filter", { serialize: false }));
  });
});
