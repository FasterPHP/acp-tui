// The start-up silence timer and the "Paseo is not running" card (spec tui-agent-session "Start-up
// timeout", scenario "Waiting at the Paseo card"): the card waits for the user with no bound, so a
// harness with a 5 s timeout whose card stays open for 10 s still starts once the user tries again.
// Serial (a wall-clock wait longer than the timeout), against fake-agent `paseo --paseo-daemon down
// --paseo-up-after 1` as a plain entry. No real bridge and no daemon.
import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PtySession } from "../pty/harness.ts";
import { READY } from "../pty/regions.ts";
import { boxRows } from "../overlay/cli.ts";
import { listWorld } from "./list-world.ts";

let session: PtySession | null = null;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = null;
});

describe.skipIf(process.platform === "win32")("Start-up timeout", () => {
  test("Waiting at the Paseo card: a 5 s timeout, the card open for 10 s, then try again: the start does not fail and the session starts", async () => {
    const w = listWorld();
    const [command, ...args] = w.fake("pure", ["--scenario", "paseo", "--paseo-daemon", "down", "--paseo-up-after", "1"]);
    writeFileSync(join(w.base, "config", "acp-tui", "config.jsonc"), JSON.stringify({ density: "compact", agent_servers: { pure: { command, args, startup_timeout_seconds: 5 } } }));
    const s = (session = w.start(["pure"], { cwd: w.dir("repo"), cols: 100, rows: 30 }));
    await s.waitFor(() => boxRows(s, "◊ Question").some((r) => r.includes("1 try again")), 20000);
    await Bun.sleep(10000);
    expect(boxRows(s, "◊ Question").length).toBeGreaterThan(0);
    expect(w.events("startup_timeout")).toEqual([]);
    s.sendKeys("Enter");
    await s.waitFor(READY, 10000);
    await s.waitFor("Harness: Fake via Paseo", 5000);
    expect(w.events("startup_timeout")).toEqual([]);
  }, 60000);
});
