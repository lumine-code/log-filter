const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

describe("Log Filter timestamp refresh after worker edits", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  let execution, editor, main, file;
  beforeEach(async () => {
    execution = lumine.grammars.syntaxExecution;
    lumine.grammars.syntaxExecution = "worker";
    await lumine.packages.activatePackage("language-log");
    main = (await lumine.packages.activatePackage("log-filter")).mainModule;
    file = path.join(lumine.getConfigDirPath(), "owned-timestamp-refresh.log");
    fs.writeFileSync(file, "2026-01-01 10:00:00 INFO first\n2026-01-01 10:00:01 INFO last");
    editor = await lumine.workspace.open(file);
    await editor.whenGrammarSettled();
    main.showPanel(editor);
    await main.view.updateTimestamps();
  });
  afterEach(async () => {
    editor?.destroy();
    await lumine.packages.deactivatePackage("log-filter");
    lumine.grammars.syntaxExecution = execution;
    if (file) fs.rmSync(file, { force: true });
  });

  for (const change of ["append", "external reload"])
    it(`refreshes the last timestamp after ${change} without another initial tokenization`, async (t) => {
      const view = main.view;
      assert.equal(editor.getBuffer().getLanguageMode().asynchronousSyntax, true);
      assert.equal(view.timestampEnd.textContent, "01-01-2026 10:00:01");
      const update = t.mock.method(view, "updateTimestamps");
      let subscription;
      const stopped = new Promise((resolve) => {
        subscription = editor.onDidStopChanging(resolve);
      });
      try {
        if (change === "append") editor.getBuffer().append("\n2026-01-01 10:00:02 ERROR newest");
        else {
          fs.writeFileSync(
            file,
            "2026-01-01 10:00:00 INFO first\n2026-01-01 10:00:02 ERROR regenerated",
          );
          await editor.getBuffer().load({ internal: true });
        }
        await stopped;
        assert.ok(update.mock.callCount() > 0);
        await update.mock.calls.at(-1)?.result;
        assert.equal(view.timestampEnd.textContent, "01-01-2026 10:00:02");
      } finally {
        subscription.dispose();
      }
    });
});
