// The "Paseo is not running" card under a PTY (spec tui-paseo "Paseo not running card", "The start
// command can be copied" and "Answers to the Paseo not running card"): the real CLI against
// fake-agent `paseo --paseo-daemon down`, either as a plain entry (a harness that is the bridge) or
// behind a stub paseo-acp-bridge for an entry with `paseo_provider` and `"paseo_fallback": "direct"`, each
// run with its own configuration, session index and a `PATH` this test controls. No real bridge and
// no daemon.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PtySession } from "../pty/harness.ts";
import { READY, statusRow } from "../pty/regions.ts";
import { boxRows } from "../overlay/cli.ts";
import { bgAt, DARK, same, surface } from "../pty/surfaces-helpers.ts";
import { localEnv, osc52Payloads } from "../selection/pty.ts";
import { listBody, listRows, listWorld, mainText, type ListWorld } from "./list-world.ts";

let session: PtySession | null = null;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = null;
});

const WIDE = { cols: 100, rows: 30 };
const NARROW = { cols: 63, rows: 21 };
const COMMAND = "systemctl --user start paseo.service";
const MESSAGE = `Paseo is not running (127.0.0.1:6767); start it with: \`${COMMAND}\``;
const screen = (s: PtySession) => s.screenText().join("\n");
/** The card's rows, frame included, or none. */
const card = (s: PtySession) => boxRows(s, "◊ Decision");
/** The card's body joined into one line, the frame and the wrapping taken out. */
const cardBody = (s: PtySession) =>
  card(s)
    .slice(1, -1)
    .map((r) => r.replace(/^│\s?/, "").replace(/\s*│$/, "").trim())
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
const shown = (s: PtySession) => card(s).length > 0 && card(s).at(-1)!.includes("cancel");
/** Past the card's guard against a stray key (OPTION_GUARD_MS). */
const afterGuard = () => Bun.sleep(400);

/** `config.jsonc` with these `agent_servers` entries (fake-agent commands logging to their names). */
function configure(w: ListWorld, servers: Record<string, { args: readonly string[]; extra?: Record<string, unknown> }>, top: Record<string, unknown> = {}): void {
  const entries = Object.fromEntries(
    Object.entries(servers).map(([name, { args, extra }]) => {
      const [command, ...rest] = w.fake(name, args);
      return [name, { command, args: rest, ...(extra ?? {}) }];
    }),
  );
  writeFileSync(join(w.base, "config", "acp-tui", "config.jsonc"), JSON.stringify({ density: "compact", agent_servers: entries, ...top }));
}

/** A plain entry `pure` whose command is fake-agent `paseo` with `extra`: a harness that is the bridge. */
function pure(w: ListWorld, extra: readonly string[] = []): void {
  configure(w, { pure: { args: ["--scenario", "paseo", "--paseo-daemon", "down", ...extra] } });
}

/** `claude` with `paseo_provider` and the direct fallback, behind a stub paseo-acp-bridge (logging
 *  to `bridge`) on a bun-only `PATH` running fake-agent `paseo --paseo-daemon down` with `extra`; its
 *  own command is fake-agent `basic` (logging to `claude`). */
function withFallback(w: ListWorld, extra: readonly string[] = []): void {
  const bin = join(w.base, "bin");
  mkdirSync(bin, { recursive: true });
  if (!existsSync(join(bin, "bun"))) symlinkSync(process.execPath, join(bin, "bun"));
  w.env["PATH"] = bin;
  const fake = w.fake("bridge", ["--scenario", "paseo", "--paseo-daemon", "down", ...extra]).map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ");
  writeFileSync(join(bin, "paseo-acp-bridge"), `#!/bin/sh\nexec ${fake}\n`);
  chmodSync(join(bin, "paseo-acp-bridge"), 0o755);
  configure(w, { claude: { args: ["--scenario", "basic"], extra: { paseo_provider: "claude", paseo_fallback: "direct" } } });
}

function start(w: ListWorld, args: readonly string[], size = WIDE, colours = false): PtySession {
  // No display: copies go to the terminal as OSC 52, read back from the output.
  Object.assign(w.env, localEnv());
  session = w.start(args, { cwd: w.dir("repo"), ...size, ...(colours ? { colours: DARK } : {}) });
  return session;
}

const sessionRequests = (w: ListWorld, name: string) => w.received(name).filter((r) => r.method === "session/new").length;

describe.skipIf(process.platform === "win32")("Paseo not running card", () => {
  for (const size of [WIDE, NARROW]) {
    test(`Entry with a fallback at ${size.cols}x${size.rows}: from acp-tui, the target, the command, try again, run claude directly and cancel, no session request`, async () => {
      const w = listWorld();
      withFallback(w);
      const s = start(w, ["claude"], size);
      await s.waitFor(shown, 20000);
      const rows = card(s);
      expect(rows[0]).toStartWith("╭─ ◊ Decision from acp-tui ─");
      expect(rows[0]).not.toContain("Question");
      // A blank row, or two with the card's padding, between the options row and the hint border.
      const optionsAt = rows.findIndex((r) => r.includes("1 try again"));
      expect(rows.length - 1 - optionsAt).toBeGreaterThanOrEqual(2);
      for (const gap of rows.slice(optionsAt + 1, -1)) expect(gap.replace(/[│\s]/g, "")).toBe("");
      expect(cardBody(s)).toContain(`Paseo is not running The harness 'claude' uses Paseo at 127.0.0.1:6767. Start it with: ${COMMAND}`);
      expect(cardBody(s)).toContain("1 try again 2 run claude directly 3 cancel");
      expect(rows.at(-1)).toContain("enter choose · c copy command · esc cancel");
      // Never cut, and nothing asked of the bridge but `initialize`.
      for (const row of rows) expect(row.length).toBeLessThanOrEqual(size.cols);
      expect(w.received("bridge").map((r) => r.method)).toEqual(["initialize"]);
      expect(w.received("claude")).toEqual([]);
      expect(screen(s)).not.toContain("Permission");
    }, 40000);
  }

  for (const size of [{ cols: 50, rows: 24 }, { cols: 40, rows: 24 }]) {
    test(`Options wider than the card at ${size.cols}x${size.rows}: stacked one per row inside the frame, every row ending with it, and the digits still answer`, async () => {
      const w = listWorld();
      withFallback(w);
      const s = start(w, ["claude"], size);
      // The hint border may be cut at this width: the card is shown once its last option is.
      await s.waitFor((p) => card(p).some((r) => r.includes("3 cancel")), 20000);
      const rows = card(s);
      expect(rows[0]).toStartWith("╭─ ◊ Decision");
      expect(rows.at(-1)).toStartWith("╰");
      expect(rows.at(-1)).toEndWith("╯");
      for (const row of rows.slice(1, -1)) {
        expect(row).toStartWith("│");
        expect(row).toEndWith("│");
      }
      for (const row of rows) expect(row.length).toBe(size.cols);
      // One option per row, in order, then a blank row before the hint border.
      const at = (text: string) => rows.findIndex((r) => r.includes(text));
      expect(at("1 try again")).toBeGreaterThan(0);
      expect(at("2 run claude directly")).toBe(at("1 try again") + 1);
      expect(at("3 cancel")).toBe(at("1 try again") + 2);
      expect(rows[at("3 cancel") + 1]!.replace(/[│\s]/g, "")).toBe("");
      await afterGuard();
      s.sendKeys({ text: "2" }, "Enter");
      await s.waitFor(() => w.received("claude").some((r) => r.method === "session/new"), 20000);
    }, 40000);
  }

  for (const size of [WIDE, NARROW]) {
    test(`Pure Paseo entry at ${size.cols}x${size.rows}: only try again and cancel`, async () => {
      const w = listWorld();
      pure(w);
      const s = start(w, ["pure"], size);
      await s.waitFor(shown, 20000);
      expect(cardBody(s)).toContain("The harness 'pure' uses Paseo at 127.0.0.1:6767.");
      expect(cardBody(s)).toContain("1 try again 2 cancel");
      expect(cardBody(s)).not.toContain("directly");
      for (const row of card(s)) expect(row.length).toBeLessThanOrEqual(size.cols);
    }, 40000);

    test(`Host target at ${size.cols}x${size.rows}: no startCommand, the target line and no Start it with line, and no copy hint`, async () => {
      const w = listWorld();
      pure(w, ["--paseo-target", "build-host:6767", "--paseo-no-start-command"]);
      const s = start(w, ["pure"], size);
      await s.waitFor(shown, 20000);
      expect(cardBody(s)).toContain("The harness 'pure' uses Paseo at build-host:6767.");
      expect(cardBody(s)).not.toContain("Start it with");
      expect(card(s).at(-1)).not.toContain("copy");
      expect(card(s).at(-1)).toContain("enter choose · esc cancel");
      for (const row of card(s)) expect(row.length).toBeLessThanOrEqual(size.cols);
    }, 40000);
  }

  for (const size of [WIDE, NARROW]) {
    test(`Desktop installed at ${size.cols}x${size.rows}: the command line ends with, or open Paseo Desktop, wrapped and never cut`, async () => {
      const w = listWorld();
      pure(w, ["--paseo-desktop"]);
      const s = start(w, ["pure"], size);
      await s.waitFor(shown, 20000);
      expect(cardBody(s)).toContain(`Start it with: ${COMMAND}, or open Paseo Desktop 1 try again 2 cancel`);
      for (const row of card(s)) expect(row.length).toBeLessThanOrEqual(size.cols);
      expect(card(s).at(-1)).toContain("c copy command");
    }, 40000);
  }

  test("Desktop installed: c copies only the command", async () => {
    const w = listWorld();
    pure(w, ["--paseo-desktop"]);
    const s = start(w, ["pure"]);
    await s.waitFor(shown, 20000);
    s.sendKeys({ text: "c" });
    await s.waitFor((p) => screen(p).includes(`sent ${COMMAND.length} chars to the terminal (OSC 52`), 5000);
    expect(osc52Payloads(s.rawOutput())).toContain(COMMAND);
    expect(osc52Payloads(s.rawOutput()).some((p) => p.includes("Desktop"))).toBe(false);
  }, 40000);

  test("Drawn as acp-tui's own card: the permission fill behind the card's text, and agent text with the same words gets neither the frame nor the fill", async () => {
    const w = listWorld();
    pure(w);
    const s = start(w, ["pure"], WIDE, true);
    await s.waitFor(shown, 20000);
    const fill = surface(DARK, "surface.permission");
    const rows = s.screenText();
    const y = rows.findIndex((r) => r.includes("Paseo is not running"));
    expect(same(bgAt(s, y, rows[y]!.indexOf("Paseo")), fill)).toBe(true);
    // The marker in the header, on the fill.
    const top = rows.findIndex((r) => r.startsWith("╭─ ◊ Decision"));
    expect(same(bgAt(s, top, rows[top]!.indexOf("◊")), fill)).toBe(true);

    // A connected bridge whose agent writes the card's words.
    const v = listWorld();
    configure(v, { pure: { args: ["--scenario", "paseo"] } });
    const t = start(v, ["pure"], WIDE, true);
    await t.waitFor(READY, 20000);
    t.sendKeys({ text: "╭─ ◊ Decision from acp-tui Paseo is not running" }, "Enter");
    await t.waitFor((p) => p.screenText().some((r) => r.includes("Paseo fake:")), 10000);
    await t.waitFor(READY, 10000);
    expect(card(t)).toEqual([]);
    const agentRows = t.screenText();
    const z = agentRows.findIndex((r) => r.includes("Paseo fake:"));
    expect(same(bgAt(t, z, agentRows[z]!.indexOf("Paseo fake:")), fill)).toBe(false);
    // The agent's marker, if drawn, is not on the fill, and its row is not the card's frame.
    const m = agentRows.findIndex((r, i) => i !== z && r.includes("◊") && !r.startsWith("╭"));
    if (m >= 0) expect(same(bgAt(t, m, agentRows[m]!.indexOf("◊")), fill)).toBe(false);
    expect(agentRows.some((r) => r.startsWith("╭─ ◊ Decision"))).toBe(false);
    t.kill("SIGTERM");
    await t.dispose();
  }, 60000);
});

describe.skipIf(process.platform === "win32")("Answers to the Paseo not running card", () => {
  test("Started by hand, then try again: try again is selected, Enter sends session/new, and the session starts", async () => {
    const w = listWorld();
    pure(w, ["--paseo-up-after", "1"]);
    const s = start(w, ["pure"]);
    await s.waitFor(shown, 20000);
    await afterGuard();
    s.sendKeys("Enter");
    await s.waitFor(READY, 10000);
    await s.waitFor("Harness: Fake via Paseo", 5000);
    expect(card(s)).toEqual([]);
    expect(sessionRequests(w, "pure")).toBe(1);
  }, 40000);

  test("Still down, then up: a second try again starts the session on the same process, and a prompt is answered", async () => {
    const w = listWorld();
    // Up once the initialize and the first try have found it down.
    pure(w, ["--paseo-up-after", "2"]);
    const s = start(w, ["pure"]);
    await s.waitFor(shown, 20000);
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor(() => cardBody(s).startsWith("Paseo is still not running"), 10000);
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor(READY, 10000);
    expect(card(s)).toEqual([]);
    s.sendKeys({ text: "hello" }, "Enter");
    await s.waitFor("Paseo fake: hello", 10000);
    await s.waitFor(READY, 10000);
    expect(w.received("pure").filter((r) => r.method === "initialize")).toHaveLength(1);
    expect(sessionRequests(w, "pure")).toBe(2);
  }, 40000);

  test("Reopening with --resume <id>: the card before session/load, no run directly, and the session opens once a second try reaches the daemon", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    const fixture = w.sessions("store", [{ sessionId: "s-7", cwd: repo, title: "Earlier work" }]);
    pure(w, ["--paseo-up-after", "2", "--sessions", fixture]);
    w.record({ agent: "pure", sessionId: "s-7", directory: repo, title: "Earlier work" });
    const s = start(w, ["--resume", "s-7"]);
    await s.waitFor(shown, 20000);
    expect(cardBody(s)).toContain("1 try again 2 cancel");
    expect(w.received("pure").map((r) => r.method)).toEqual(["initialize"]);
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor(() => cardBody(s).startsWith("Paseo is still not running"), 10000);
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor(READY, 10000);
    expect(w.received("pure").filter((r) => r.method === "session/load")).toHaveLength(2);
    expect(card(s)).toEqual([]);
  }, 40000);

  test("Ctrl+D at the card leaves at once, sending no session request", async () => {
    const w = listWorld();
    pure(w);
    const s = start(w, ["pure"]);
    await s.waitFor(shown, 20000);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
    expect(sessionRequests(w, "pure")).toBe(0);
  }, 40000);

  test("Still down: try again keeps the card open with Paseo is still not running and the same options", async () => {
    const w = listWorld();
    pure(w);
    const s = start(w, ["pure"]);
    await s.waitFor(shown, 20000);
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor(() => cardBody(s).startsWith("Paseo is still not running"), 10000);
    expect(cardBody(s)).toContain("1 try again 2 cancel");
    expect(sessionRequests(w, "pure")).toBe(1);
    // And again: each try sends one more session request.
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor(() => sessionRequests(w, "pure") === 2, 10000);
    await s.waitFor(() => cardBody(s).startsWith("Paseo is still not running"), 10000);
  }, 40000);

  test("Cancel: Esc leaves with the bridge's message below the command line, exit status 1", async () => {
    const w = listWorld();
    pure(w);
    const s = start(w, ["pure"], { cols: 120, rows: 30 });
    await s.waitFor(shown, 20000);
    await afterGuard();
    s.sendKeys("Esc");
    expect(await s.wait(10000)).toBe(1);
    expect(mainText(s)).toContain(`acp-tui: ${MESSAGE}`);
    expect(sessionRequests(w, "pure")).toBe(0);
  }, 40000);

  test("Cancel after a try again: the message is the bridge's own", async () => {
    const w = listWorld();
    pure(w, ["--paseo-start-command", "paseo daemon start"]);
    const s = start(w, ["pure"], { cols: 120, rows: 30 });
    await s.waitFor(shown, 20000);
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor(() => cardBody(s).startsWith("Paseo is still not running"), 10000);
    await afterGuard();
    s.sendKeys({ text: "2" }, "Enter");
    expect(await s.wait(10000)).toBe(1);
    expect(mainText(s)).toContain("acp-tui: Paseo is not running (127.0.0.1:6767); start it with: `paseo daemon start`");
  }, 40000);

  test("Left and Right move between the answers: Right to run directly, Right to cancel, Left back, and Enter runs the entry directly", async () => {
    const w = listWorld();
    withFallback(w);
    const s = start(w, ["claude"]);
    await s.waitFor(shown, 20000);
    await afterGuard();
    s.sendKeys("Right", "Right", "Left", "Enter");
    await s.waitFor((p) => screen(p).includes("running claude directly: this session is not in Paseo"), 20000);
    await s.waitFor(READY, 10000);
    expect(sessionRequests(w, "claude")).toBe(1);
  }, 40000);

  test("Run directly: the entry's own command runs and the prompt box's border shows the notice", async () => {
    const w = listWorld();
    withFallback(w);
    const s = start(w, ["claude"]);
    await s.waitFor(shown, 20000);
    await afterGuard();
    s.sendKeys({ text: "2" }, "Enter");
    await s.waitFor((p) => screen(p).includes("running claude directly: this session is not in Paseo"), 20000);
    await s.waitFor(READY, 10000);
    expect(sessionRequests(w, "claude")).toBe(1);
    expect(sessionRequests(w, "bridge")).toBe(0);
  }, 40000);

  test("Copy the command: c puts the command on the clipboard exactly, with a toast; the card stays", async () => {
    const w = listWorld();
    pure(w);
    const s = start(w, ["pure"]);
    await s.waitFor(shown, 20000);
    s.sendKeys({ text: "c" });
    await s.waitFor((p) => screen(p).includes(`sent ${COMMAND.length} chars to the terminal (OSC 52`), 5000);
    expect(osc52Payloads(s.rawOutput())).toContain(COMMAND);
    expect(shown(s)).toBe(true);
    expect(sessionRequests(w, "pure")).toBe(0);
  }, 40000);

  test("Ctrl+C at the card copies the command too", async () => {
    const w = listWorld();
    pure(w);
    const s = start(w, ["pure"]);
    await s.waitFor(shown, 20000);
    s.sendKeys("Ctrl+C");
    await s.waitFor(() => osc52Payloads(s.rawOutput()).includes(COMMAND), 5000);
    expect(shown(s)).toBe(true);
  }, 40000);
});

describe.skipIf(process.platform === "win32")("Paseo not running card over the session list", () => {
  /** Opens `-r`, waits for the list, and chooses the first row (`New session with <name>`). */
  async function chooseNew(s: PtySession, name: string): Promise<void> {
    await s.waitFor(() => listBody(s).some((r) => r.includes(`New session with ${name}`)), 20000);
    // The harness's listing fails while the daemon is down; the row is chosen all the same.
    await s.waitFor(() => listBody(s).some((r) => r.includes("Paseo is not running")), 10000);
    s.sendKeys("Enter");
    await s.waitFor(shown, 10000);
  }

  test("New session with pure: the card opens over the list; Esc puts the bridge's message in the list's footer and the list stays open", async () => {
    const w = listWorld();
    pure(w);
    const s = start(w, ["pure", "-r"]);
    await chooseNew(s, "pure");
    expect(listRows(s).length).toBeGreaterThan(0);
    expect(cardBody(s)).toContain("1 try again 2 cancel");
    await afterGuard();
    s.sendKeys("Esc");
    await s.waitFor(() => card(s).length === 0, 5000);
    await s.waitFor(() => listBody(s).some((r) => r.includes("Paseo is not running (127.0.0.1:6767)")), 5000);
    expect(listRows(s).length).toBeGreaterThan(0);
  }, 40000);

  test("New session with pure, then try again once the daemon is up: the session starts and the list closes", async () => {
    const w = listWorld();
    // Up after the initialize and the list's own session/list have found it down.
    pure(w, ["--paseo-up-after", "2"]);
    const s = start(w, ["pure", "-r"]);
    await chooseNew(s, "pure");
    await afterGuard();
    s.sendKeys("Enter");
    await s.waitFor(READY, 10000);
    await s.waitFor(() => listRows(s).length === 0 && card(s).length === 0, 5000);
    expect(sessionRequests(w, "pure")).toBe(1);
  }, 40000);

  test("New session with claude, run claude directly: the entry's own command starts the session with the notice", async () => {
    const w = listWorld();
    withFallback(w);
    const s = start(w, ["claude", "-r"]);
    await chooseNew(s, "claude");
    expect(cardBody(s)).toContain("2 run claude directly");
    await afterGuard();
    s.sendKeys({ text: "2" }, "Enter");
    await s.waitFor((p) => screen(p).includes("running claude directly: this session is not in Paseo"), 20000);
    await s.waitFor(READY, 10000);
    expect(listRows(s)).toEqual([]);
    expect(sessionRequests(w, "claude")).toBe(1);
    expect(sessionRequests(w, "bridge")).toBe(0);
  }, 40000);

  /** The session list from the palette, while a session is open. */
  async function openFromPalette(s: PtySession): Promise<void> {
    s.sendKeys("Ctrl+P");
    await s.waitFor(/Commands \d+/, 3000);
    s.sendKeys({ text: "session list" });
    await s.waitFor(/Commands 1 /, 3000);
    s.sendKeys("Enter");
    await s.waitFor(() => listRows(s).length > 0, 5000);
  }

  test("Once a try again has reached the daemon, a later New session with pure on the same process asks nothing", async () => {
    const w = listWorld();
    pure(w, ["--paseo-up-after", "1"]);
    const s = start(w, ["pure"]);
    await s.waitFor(shown, 20000);
    await afterGuard();
    s.sendKeys("Enter");
    await s.waitFor(READY, 10000);
    await openFromPalette(s);
    await s.waitFor(() => listBody(s).some((r) => r.includes("New session with pure")), 5000);
    s.sendKeys("Enter");
    await s.waitFor(() => sessionRequests(w, "pure") === 2, 10000);
    await s.waitFor(() => listRows(s).length === 0, 5000);
    expect(card(s)).toEqual([]);
    expect(w.events("paseo_card")).toHaveLength(1);
  }, 40000);

  test("run claude directly sticks: a later New session with claude runs the entry's own command again, with no card", async () => {
    const w = listWorld();
    withFallback(w);
    const s = start(w, ["claude"]);
    await s.waitFor(shown, 20000);
    await afterGuard();
    s.sendKeys({ text: "2" }, "Enter");
    await s.waitFor(READY, 20000);
    await openFromPalette(s);
    await s.waitFor(() => listBody(s).some((r) => r.includes("New session with claude")), 5000);
    s.sendKeys("Enter");
    await s.waitFor(() => sessionRequests(w, "claude") === 2, 10000);
    await s.waitFor(() => listRows(s).length === 0, 5000);
    expect(card(s)).toEqual([]);
    expect(w.events("paseo_card")).toHaveLength(1);
    expect(w.received("bridge").map((r) => r.method)).toEqual(["initialize"]);
  }, 40000);
});

describe.skipIf(process.platform === "win32")("Status row while the card is open", () => {
  test("opening alone: no idle beside it, and the hints name keys that work (Tab does leave the card for the prompt box)", async () => {
    const w = listWorld();
    pure(w);
    const s = start(w, ["pure"]);
    await s.waitFor(shown, 20000);
    const row = () => statusRow(s);
    await s.waitFor(() => /opening\s*$/.test(row()), 5000);
    expect(row()).not.toContain("idle");
    expect(row()).toContain("1-9 select");
    expect(row()).toContain("enter answer");
    // Tab does move focus: the prompt box's hints replace the card's.
    s.sendKeys("Tab");
    await s.waitFor(() => !row().includes("1-9 select"), 5000);
    expect(row()).not.toContain("idle");
    expect(row()).toMatch(/opening\s*$/);
  }, 40000);
});
