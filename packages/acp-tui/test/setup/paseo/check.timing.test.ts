// The daemon check's real bound (setup-paseo-and-npm, task 4.2; spec tui-paseo-setup "Daemon checked
// through the bridge", scenario "Bridge hangs"): a bridge that never answers `initialize` is given up
// after 10 seconds, reported so, and ended before the check returns.
import { expect, test } from "bun:test";
import { checkBlock, checkPaseo, DAEMON_CHECK_MS } from "../../../src/setup/paseo/check.ts";
import { WINDOWS } from "../../windows.ts";
import { paseoWorld } from "./world.ts";

// Skipped on Windows: a #!/bin/sh stub bridge.
test.skipIf(WINDOWS)(
  "Bridge hangs: after 10 seconds the block says the bridge did not answer, and the bridge has been ended",
  async () => {
    const w = paseoWorld();
    w.bridge([], { hang: true });
    const started = performance.now();
    const check = await checkPaseo({ env: w.env, platform: "linux" });
    const elapsed = performance.now() - started;
    expect(DAEMON_CHECK_MS).toBe(10_000);
    expect(check.daemon).toEqual({ state: "no-answer", seconds: 10 });
    expect(checkBlock(check)).toContain("  daemon    not checked: the bridge did not answer in 10 s");
    expect(w.bridgeAlive()).toBe(false);
    expect(elapsed).toBeGreaterThanOrEqual(10_000);
    expect(elapsed).toBeLessThan(13_000);
  },
  20_000,
);
