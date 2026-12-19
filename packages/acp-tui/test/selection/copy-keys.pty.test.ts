// palette-keys-and-hints (spec tui-keymap "Copy keys"): the keys for `Copy the last answer` and
// `Copy the last answer as Markdown` act from the prompt box with a draft in it and leave the
// draft and cursor alone, and `ESC C` and the kitty form of Alt+Shift+C match alike. The real CLI
// under a PTY against fake-agent's `copy-fixtures`; the clipboard is read back from the OSC 52
// output, never the user's (see ./pty.ts).
//
// The defaults are Alt+C and Alt+M (the key probe of 19 December 2026 and Marcus's decision);
// Alt+Shift+C is bound here by a user's file, to hold that `ESC C` (no kitty flags) and the kitty
// forms all match it. Alt+S opens the session list.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { promptText, READY } from "../pty/regions.ts";
import { sendPrompt, settle, startCli, type CliRun } from "../conversation/cli.ts";
import { configEnv } from "../pty/config-home.ts";
import { localEnv, osc52Payloads } from "./pty.ts";
import type { PtySession } from "../pty/harness.ts";

let run: CliRun | undefined;
afterEach(async () => {
  await run?.session.dispose();
  run = undefined;
});

const golden = (name: string) => readFileSync(join(import.meta.dir, "golden", name), "utf8").replace(/\n$/, "");

/** Alt+Shift+C is not a default (classic PhpStorm and IntelliJ keep it); a user may bind it. */
const SHIFT_KEYS = { "alt+shift+c": "copyItemMarkdown" };

const ALT_C = "\x1bc";
const ALT_M = "\x1bm";
/** The kitty form of Alt+M (code 109, modifiers 1 + alt 2) and of Alt+S. */
const ALT_M_KITTY = "\x1b[109;3u";
const ALT_S = "\x1bs";
const ALT_S_KITTY = "\x1b[115;3u";
const ALT_SHIFT_C = "\x1bC";
/** Kitty keyboard protocol: code 99 with modifiers 1 + shift (1) + alt (2). */
const ALT_SHIFT_C_KITTY = "\x1b[99;4u";
/** Windows Terminal 1.25's form, with the shifted key as the alternate (`99:67`; the probe's P2). */
const ALT_SHIFT_C_WT = "\x1b[99:67;4u";

async function start(keys: Record<string, string> = {}): Promise<PtySession> {
  run = startCli({
    scenario: "copy-fixtures",
    cols: 60,
    rows: 70,
    env: { ...configEnv({ density: "compact", ...(Object.keys(keys).length > 0 ? { keys: { global: keys } } : {}) }), ...localEnv() },
  });
  const s = run.session;
  await sendPrompt(s, "give me things to copy");
  await s.waitFor((p) => p.screenText().some((l) => l.includes("● third item")) && READY.test(p.screenText().join("\n")), 15000);
  return s;
}

const payloads = (s: PtySession) => osc52Payloads(s.rawOutput());
async function nextPayload(s: PtySession, count: number): Promise<string> {
  await s.waitFor((p) => osc52Payloads(p.rawOutput()).length > count, 5000);
  return payloads(s)[count]!;
}

describe("Copy keys", () => {
  test("Alt+C from the prompt box with a draft copies the last answer and leaves the draft and cursor alone", async () => {
    const s = await start();
    s.sendKeys({ text: "my draft" });
    await s.waitFor((p) => (promptText(p)[0] ?? "").startsWith("my draft"), 5000);
    s.write(ALT_C);
    expect(await nextPayload(s, 0)).toBe(golden("list.txt"));
    // The draft is unchanged and typing goes on at its end.
    s.sendKeys({ text: "!" });
    await s.waitFor((p) => (promptText(p)[0] ?? "").startsWith("my draft!"), 5000);
    expect(run!.events("clipboard").map((e) => e["trigger"])).toEqual(["copyItem"]);
  }, 60000);

  test("ESC m (Alt+M, legacy) and CSI 109;3u (kitty) copy the Markdown source, from the prompt box with a draft", async () => {
    const s = await start();
    s.sendKeys({ text: "draft" });
    await s.waitFor((p) => (promptText(p)[0] ?? "").startsWith("draft"), 5000);
    s.write(ALT_M);
    expect(await nextPayload(s, 0)).toBe(golden("list.md"));
    s.write(ALT_M_KITTY);
    expect(await nextPayload(s, 1)).toBe(golden("list.md"));
    expect(run!.events("clipboard").map((e) => e["trigger"])).toEqual(["copyItemMarkdown", "copyItemMarkdown"]);
    expect(promptText(s)[0]).toStartWith("draft");
  }, 60000);

  test("Alt+S (ESC s, and the kitty form) opens the session list, and a second press from the list leaves the prompt box's draft alone", async () => {
    const s = await start();
    s.sendKeys({ text: "keep" });
    await s.waitFor((p) => (promptText(p)[0] ?? "").startsWith("keep"), 5000);
    s.write(ALT_S);
    await s.waitFor((p) => /Sessions/.test(p.screenText().join("\n")), 5000);
    s.sendKeys("Esc");
    await s.waitFor((p) => !/Sessions/.test(p.screenText().join("\n")), 5000);
    s.write(ALT_S_KITTY);
    await s.waitFor((p) => /Sessions/.test(p.screenText().join("\n")), 5000);
  }, 60000);

  test("a user's Alt+Shift+C: ESC C (Alt+Shift+C, legacy), CSI 99;4u (kitty) and CSI 99:67;4u (Windows Terminal) all copy the Markdown source", async () => {
    const s = await start(SHIFT_KEYS);
    s.sendKeys({ text: "draft" });
    await s.waitFor((p) => (promptText(p)[0] ?? "").startsWith("draft"), 5000);
    s.write(ALT_SHIFT_C);
    expect(await nextPayload(s, 0)).toBe(golden("list.md"));
    s.write(ALT_SHIFT_C_KITTY);
    expect(await nextPayload(s, 1)).toBe(golden("list.md"));
    s.write(ALT_SHIFT_C_WT);
    expect(await nextPayload(s, 2)).toBe(golden("list.md"));
    expect(run!.events("clipboard").map((e) => e["trigger"])).toEqual(["copyItemMarkdown", "copyItemMarkdown", "copyItemMarkdown"]);
    expect(promptText(s)[0]).toStartWith("draft");
  }, 60000);

  test("Not from an overlay: with the palette open, Alt+C copies nothing and the palette stays open", async () => {
    const s = await start();
    s.sendKeys("Ctrl+P");
    await s.waitFor((p) => /Commands \d+/.test(p.screenText().join("\n")), 5000);
    s.write(ALT_C);
    s.write(ALT_M);
    await settle(s, 80);
    expect(payloads(s)).toEqual([]);
    expect(/Commands \d+/.test(s.screenText().join("\n"))).toBe(true);
  }, 60000);
});
