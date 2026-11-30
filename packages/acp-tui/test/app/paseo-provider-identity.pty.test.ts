// The harness named behind a Paseo bridge follows the bridge's `Provider` config option (spec tui-paseo
// "Harness and model through Paseo"): the real CLI against fake-agent's `paseo` scenario with
// `--paseo-provider-option`, under a PTY. A provider chosen after `session/new` (no `runtime` was ever
// sent) and a switch away from the `runtime`'s provider both rename the splash's first identity row
// and the `agent` module.
import { afterEach, describe, expect, test } from "bun:test";
import type { PtySession } from "../pty/harness.ts";
import { READY } from "../pty/regions.ts";
import { listWorld } from "../session/list-world.ts";

let session: PtySession | null = null;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = null;
});

const SIZE = { cols: 100, rows: 30 };
const screen = (s: PtySession) => s.screenText().join("\n");
const identityRow = (s: PtySession) => s.screenText().find((r) => r.includes("Harness:"))?.trim() ?? "";

function startPaseo(args: readonly string[]): PtySession {
  const w = listWorld();
  w.configure({ paseo: ["--scenario", "paseo", "--paseo-provider-option", ...args] });
  session = w.start(["paseo"], { cwd: w.dir("repo"), ...SIZE });
  return session;
}

/** Opens the Provider picker from acp-tui's commands and chooses the entry `downs` rows below the current one
 *  (the keys reach the picker in order, so no wait is needed between them); `check` sees the open picker. */
async function chooseProvider(s: PtySession, downs: number, check: (picker: string) => void = () => {}): Promise<void> {
  s.sendKeys("Ctrl+P");
  await s.waitFor((p) => screen(p).includes("Choose Provider"), 5000);
  s.sendKeys({ text: "provider" });
  await s.waitFor((p) => /Choose Provider/.test(screen(p)) && !/Choose Mode/.test(screen(p)), 5000);
  s.sendKeys("Enter");
  await s.waitFor((p) => /╭─ Provider/.test(screen(p)) && /Fake two/.test(screen(p)), 5000);
  check(screen(s));
  for (let i = 0; i < downs; i++) s.sendKeys("Down");
  s.sendKeys("Enter");
  await s.waitFor((p) => !/╭─ Provider/.test(screen(p)), 5000);
}

describe("Harness label from the Provider option", () => {
  test("no runtime: `Harness: Paseo` until fake2 is chosen, then `Harness: Fake two via Paseo · Model: Fake2 fast`", async () => {
    const s = startPaseo(["--paseo-no-runtime"]);
    await s.waitFor(READY, 15000);
    await s.waitFor((p) => identityRow(p).startsWith("Harness: Paseo"), 5000);
    expect(identityRow(s)).not.toContain("via Paseo");
    // Rows: No provider chosen (current), Fake, Fake two.
    await chooseProvider(s, 2, (picker) => {
      // The current entry has no description and is longer than the others: drawn whole.
      expect(picker).toContain("● No provider chosen");
    });
    await s.waitFor((p) => identityRow(p) === "Harness: Fake two via Paseo · Model: Fake2 fast", 5000);
  }, 40000);

  test("runtime fake:Fake, then a switch to fake2: the stale `Fake` gives way to `Fake two`", async () => {
    const s = startPaseo(["--paseo-runtime", "fake:Fake"]);
    await s.waitFor(READY, 15000);
    await s.waitFor((p) => identityRow(p) === "Harness: Fake via Paseo · Model: Fake fast", 5000);
    // Rows: Fake (current), Fake two.
    await chooseProvider(s, 1);
    await s.waitFor((p) => identityRow(p) === "Harness: Fake two via Paseo · Model: Fake2 fast", 5000);
  }, 40000);
});
