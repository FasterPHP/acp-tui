// spec tui-paseo "Move this session to Paseo" and "Moves recorded and undone on failure" under a PTY,
// with a temporary XDG_CONFIG_HOME and XDG_STATE_HOME and a `PATH` this test controls: a stub
// paseo-acp-bridge (a shell script running fake-agent `paseo`, which answers `_paseo/import`) beside
// the direct harness, fake-agent `copy-fixtures` with a stored session. The command is run by typing
// `/move-to-paseo` in the prompt box, as choosing it in the palette does.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PtySession } from "../pty/harness.ts";
import { promptText, queueRows, READY, statusRow } from "../pty/regions.ts";
import { createDraftStore, draftFileName } from "../../src/session/drafts.ts";
import { listWorld, type ListWorld } from "./list-world.ts";

let session: PtySession | null = null;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = null;
});

/** Every title the output set with OSC 0, in order. */
const titlesOf = (raw: string): string[] => [...raw.matchAll(/\x1b\]0;([^\x07\x1b]*)\x07/g)].map((m) => m[1]!);
const screen = (s: PtySession) => s.screenText().join("\n");
/** The screen's rows joined with spaces and runs of white space made one, so wrapped text matches. */
const flat = (s: PtySession) => s.screenText().map((row) => row.replace(/[│╭╮╰╯─]/g, " ")).join(" ").replace(/\s+/g, " ");

/** Past the card's guard against a stray key (OPTION_GUARD_MS). */
const afterGuard = () => Bun.sleep(400);

/** A `bin` directory holding only `bun` (so no real paseo-acp-bridge is found), first on the PATH. */
function bunOnly(w: ListWorld): string {
  const bin = join(w.base, "bin");
  mkdirSync(bin, { recursive: true });
  if (!existsSync(join(bin, "bun"))) symlinkSync(process.execPath, join(bin, "bun"));
  w.env["PATH"] = bin;
  return bin;
}

/** A stub `paseo-acp-bridge`: records its arguments and runs fake-agent `paseo` (log `bridge`) with `extra`. */
function stubBridge(w: ListWorld, extra: readonly string[] = []): string {
  const bin = bunOnly(w);
  const argsFile = join(w.base, "bridge-args.txt");
  const fake = w.fake("bridge", ["--scenario", "paseo", ...extra]).map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ");
  writeFileSync(join(bin, "paseo-acp-bridge"), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${argsFile}'\nexec ${fake}\n`);
  chmodSync(join(bin, "paseo-acp-bridge"), 0o755);
  return argsFile;
}

/** `config.jsonc` with one entry `fake` (fake-agent `copy-fixtures` over `fixture`), with `paseo_provider` `fake2` unless `provider` is false. */
function configure(w: ListWorld, fixture: string, provider = true, extra: readonly string[] = []): void {
  const [command, ...args] = w.fake("fake", ["--scenario", "copy-fixtures", "--load", "--sessions", fixture, ...extra]);
  const entry = { command, args, ...(provider ? { paseo_provider: "fake2" } : {}) };
  writeFileSync(join(w.base, "config", "acp-tui", "config.jsonc"), JSON.stringify({ density: "compact", agent_servers: { fake: entry } }));
}

/** A direct session `s-42` of `fake` in `repo`, stored by the harness and recorded in the index as direct. */
function directSession(w: ListWorld, repo: string, provider = true, extra: readonly string[] = []): void {
  const fixture = w.sessions("store", [{ sessionId: "s-42", cwd: repo, title: "Before Paseo", turns: [{ user: "earlier question", agent: "earlier answer" }] }]);
  configure(w, fixture, provider, extra);
  w.record({ agent: "fake", sessionId: "s-42", directory: repo, title: "Before Paseo", transport: "direct" });
}

/** The process IDs acp-tui launched, in order. */
const launched = (w: ListWorld): number[] => w.events("agent_launched").map((e) => e["pid"] as number);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Opens `s-42` directly and runs `/move-to-paseo`, up to the confirmation card. */
async function openAndAsk(w: ListWorld, repo: string): Promise<PtySession> {
  const s = (session = w.start(["--resume", "s-42"], { cwd: repo, cols: 120, rows: 32 }));
  await s.waitFor((p) => screen(p).includes("earlier answer"), 20000);
  await s.waitFor(READY, 10000);
  s.sendKeys({ text: "/move-to-paseo" }, "Enter");
  await s.waitFor((p) => flat(p).includes("and on your phone"), 10000);
  return s;
}

/** Opens `s-42` directly, types `draft` in the prompt box and runs the command from the palette (a
 *  typed `/move-to-paseo` needs an empty box), up to the confirmation card. */
async function askWithDraft(w: ListWorld, repo: string, draft: string): Promise<PtySession> {
  const s = (session = w.start(["--resume", "s-42"], { cwd: repo, cols: 120, rows: 32 }));
  await s.waitFor((p) => screen(p).includes("earlier answer"), 20000);
  await s.waitFor(READY, 10000);
  s.sendKeys({ text: draft });
  await s.waitFor((p) => promptText(p).join("").includes(draft), 5000);
  s.sendKeys("Ctrl+P");
  await s.waitFor((p) => screen(p).includes("Move this session to Paseo"), 5000);
  s.sendKeys({ text: "Move this session" });
  await s.waitFor((p) => !screen(p).includes("Detach and exit"), 5000);
  s.sendKeys("Enter");
  await s.waitFor((p) => flat(p).includes("and on your phone"), 10000);
  return s;
}

/** The kept draft file of `fake`'s session `id`. */
const draftFile = (w: ListWorld, id: string) => join(w.stateHome, "acp-tui", "drafts", draftFileName({ harness: "fake", sessionId: id }));

/** Compared without white space (a long error line wraps inside a path). */
const bare = (text: string) => text.replace(/\s+/g, "");

const CARD_TEXT = "It carries on here, and also shows in Paseo Desktop and on your phone.";

/** A light terminal's colours, so the theme takes its light-background look. */
const LIGHT = { foreground: "#000000", background: "#ffffff" };
/** The warning token's colours (`BRIGHT_RED` on a light background, `YELLOW` on a dark one) and red,
 *  as palette colours: `mode:index`, xterm's palette mode being 0x2000000. */
const WARNING_COLOURS = [`${0x2000000}:9`, `${0x2000000}:1`, `${0x2000000}:3`];

/** The foreground of the first cell of `text` on the screen, as `mode:colour`, or null. */
/** The colour of every row that starts `text` (the border's copy and the conversation's). */
function noticeColours(s: PtySession, text: string): string[] {
  const rows = s.screenText();
  return rows.flatMap((row, y) => {
    const x = row.indexOf(text);
    const c = x < 0 ? undefined : s.cell(s.term.buffer.active.baseY + y, x);
    return c ? [`${c.getFgColorMode()}:${c.getFgColor()}`] : [];
  });
}

function noticeColour(s: PtySession, text: string): string | null {
  const rows = s.screenText();
  const y = rows.findIndex((row) => row.includes(text));
  if (y < 0) return null;
  const c = s.cell(s.term.buffer.active.baseY + y, rows[y]!.indexOf(text));
  return c ? `${c.getFgColorMode()}:${c.getFgColor()}` : null;
}

describe.skipIf(process.platform === "win32")("Move this session to Paseo", () => {
  test("Move typed with the skill advertised: the harness advertises a `move-to-paseo` command, and a typed `/move-to-paseo` opens acp-tui's move card and sends no prompt", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    stubBridge(w);
    directSession(w, repo, true, ["--commands", "move-to-paseo"]);
    const s = (session = w.start(["--resume", "s-42"], { cwd: repo, cols: 120, rows: 32 }));
    await s.waitFor((p) => screen(p).includes("earlier answer"), 20000);
    await s.waitFor(READY, 10000);
    // Wait until the command has arrived: the slash menu no longer says the harness offers none.
    s.sendKeys({ text: "/" });
    await s.waitFor((p) => p.screenText().some((r) => r.includes("Slash commands")) && !flat(p).includes("the harness offers no commands"), 10000);
    s.sendKeys("Esc");
    await s.waitFor((p) => !p.screenText().some((r) => r.includes("Slash commands")) && promptText(p).join("").trim() === "/", 5000);
    s.sendKeys({ text: "move-to-paseo" }, "Enter");
    await s.waitFor((p) => flat(p).includes("and on your phone"), 10000);
    expect(flat(s)).toContain("Move this session to Paseo?");
    expect(w.received("fake").filter((r) => r.method === "session/prompt")).toHaveLength(0);
  }, 60000);

  test("Moved: the confirmation card, the direct process ended, _paseo/import with the provider, the ID and the directory, the imported history loaded through the bridge, and the move recorded", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    const argsFile = stubBridge(w);
    directSession(w, repo);
    const s = await openAndAsk(w, repo);
    expect(flat(s)).toContain("Decision from acp-tui");
    expect(flat(s)).toContain("Move this session to Paseo?");
    expect(flat(s)).toContain(CARD_TEXT);
    expect(flat(s)).toContain("1 move");
    expect(flat(s)).toContain("2 cancel");
    // The session is open and idle: the status row says so, with the card's keys (Tab leaves for the prompt box).
    expect(statusRow(s)).toMatch(/idle .*1-9 select .*enter answer .*tab prompt .*connected\s*$/);
    expect(statusRow(s)).not.toContain("opening");
    // Nothing is started before the answer.
    expect(existsSync(argsFile)).toBe(false);
    const [direct] = launched(w);
    await afterGuard();
    // A digit only selects: `1` moves the selection to `move`, and nothing starts until Enter.
    s.sendKeys({ text: "1" });
    await Bun.sleep(500);
    expect(existsSync(argsFile)).toBe(false);
    expect(flat(s)).toContain("and on your phone");
    s.sendKeys("Enter");
    await s.waitFor((p) => screen(p).includes("Imported answer."), 20000);
    await s.waitFor((p) => screen(p).includes("moved to Paseo: this session also shows"), 10000);
    expect(flat(s)).toContain("moved to Paseo: this session also shows in Paseo Desktop and on your phone");
    expect(screen(s)).not.toContain("earlier answer");
    expect(alive(direct!)).toBe(false);
    expect(readFileSync(argsFile, "utf8").split("\n").filter(Boolean)).toEqual(["--provider", "fake2"]);
    const bridge = w.received("bridge");
    expect(bridge.find((r) => r.method === "_paseo/import")?.params).toEqual({ provider: "fake2", sessionId: "s-42", cwd: repo, newWorkspace: true });
    expect(bridge.find((r) => r.method === "session/load")?.params).toMatchObject({ sessionId: "paseo-imported-1", cwd: repo });
    // One bridge process: the one that imported is the one that loaded.
    expect(bridge.filter((r) => r.method === "initialize")).toHaveLength(1);
    await s.waitFor(() => w.index().listAll().some((r) => r.sessionId === "paseo-imported-1"), 10000);
    const records = w.index().listAll();
    expect(records.find((r) => r.sessionId === "paseo-imported-1")).toMatchObject({ agent: "fake", transport: "paseo", directory: repo, title: "Before Paseo" });
    expect(records.find((r) => r.sessionId === "s-42")).toMatchObject({ agent: "fake", transport: "direct", movedTo: "paseo-imported-1", title: "Before Paseo" });
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
    // The resume line names the Paseo session.
    expect(screen(s)).toContain("paseo-imported-1");
  }, 90000);

  test("Moved notice is not an error: on a light background the confirmation is not drawn in the warning colour (bright red there) a refusal keeps", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    stubBridge(w);
    directSession(w, repo);
    // Narrow enough that the confirmation does not fit the border and is also added to the
    // conversation, which must draw it muted too.
    const s = (session = w.start(["--resume", "s-42"], { cwd: repo, cols: 70, rows: 32, colours: LIGHT }));
    await s.waitFor((p) => screen(p).includes("earlier answer"), 20000);
    await s.waitFor(READY, 10000);
    s.sendKeys({ text: "/move-to-paseo" }, "Enter");
    await s.waitFor((p) => flat(p).includes("and on your phone"), 10000);
    await afterGuard();
    s.sendKeys({ text: "1" });
    await Bun.sleep(300);
    s.sendKeys("Enter");
    const moved = "moved to Paseo: this session also shows";
    await s.waitFor((p) => screen(p).includes(moved), 20000);
    await s.waitFor((p) => p.screenText().filter((row) => row.includes(moved)).length >= 2, 10000);
    const colours = noticeColours(s, moved);
    expect(colours.length).toBeGreaterThanOrEqual(2);
    for (const fg of colours) expect(WARNING_COLOURS).not.toContain(fg);
    // A refusal stays in the warning colour: the session is in Paseo now, so a second move is refused.
    s.sendKeys({ text: "/move-to-paseo" }, "Enter");
    await s.waitFor((p) => screen(p).includes("this session is already in Paseo"), 10000);
    expect(WARNING_COLOURS).toContain(noticeColour(s, "this session is already in Paseo")!);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 90000);

  test("Long notice wraps: at a narrow width the refusal of an entry with paseo_start never, cut in the top border, is in the conversation whole", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    stubBridge(w);
    directSession(w, repo);
    const config = join(w.base, "config", "acp-tui", "config.jsonc");
    const written = JSON.parse(readFileSync(config, "utf8"));
    written.agent_servers.fake.paseo_start = "never";
    // The default density, `focus`, which folds what lies between messages: the notice line stays.
    delete written.density;
    writeFileSync(config, JSON.stringify(written));
    const s = (session = w.start(["--resume", "s-42"], { cwd: repo, cols: 60, rows: 30 }));
    await s.waitFor((p) => screen(p).includes("earlier answer"), 20000);
    await s.waitFor(READY, 10000);
    s.sendKeys({ text: "/move-to-paseo" }, "Enter");
    const never = 'this harness has "paseo_start": "never"; set it to "on_move" to move its sessions to Paseo';
    await s.waitFor((p) => flat(p).includes(never), 10000);
    // Wrapped over several rows: no row holds the whole text.
    expect(s.screenText().some((row) => row.includes(never))).toBe(false);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 60000);

  test("Entry without a provider: the notice explains paseo_provider, and the harness is still running", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    const argsFile = stubBridge(w);
    directSession(w, repo, false);
    const s = (session = w.start(["--resume", "s-42"], { cwd: repo, cols: 120, rows: 32 }));
    await s.waitFor((p) => screen(p).includes("earlier answer"), 20000);
    await s.waitFor(READY, 10000);
    s.sendKeys({ text: "/move-to-paseo" }, "Enter");
    await s.waitFor((p) => flat(p).includes("set paseo_provider on this harness to move its sessions to Paseo"), 10000);
    expect(flat(s)).not.toContain("and also shows in Paseo Desktop");
    const [direct] = launched(w);
    expect(alive(direct!)).toBe(true);
    expect(existsSync(argsFile)).toBe(false);
    // The harness still answers.
    s.sendKeys({ text: "still here" }, "Enter");
    await s.waitFor(() => w.received("fake").some((r) => r.method === "session/prompt"), 10000);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 60000);

  test("Cancelled: cancel on the confirmation card leaves the harness running, no bridge started and nothing imported", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    const argsFile = stubBridge(w);
    directSession(w, repo);
    const s = await openAndAsk(w, repo);
    const [direct] = launched(w);
    await afterGuard();
    s.sendKeys({ text: "2" }, "Enter");
    await s.waitFor((p) => !flat(p).includes("and on your phone"), 5000);
    await s.waitFor(READY, 5000);
    expect(alive(direct!)).toBe(true);
    expect(existsSync(argsFile)).toBe(false);
    expect(w.received("bridge")).toEqual([]);
    expect(w.index().listAll().find((r) => r.sessionId === "s-42")?.movedTo).toBeUndefined();
    expect(screen(s)).toContain("earlier answer");
    // Enter on the card as it opens chooses `cancel` (selected), and Esc cancels too.
    s.sendKeys({ text: "/move-to-paseo" }, "Enter");
    await s.waitFor((p) => flat(p).includes("and on your phone"), 10000);
    await afterGuard();
    s.sendKeys("Enter");
    await s.waitFor((p) => !flat(p).includes("and on your phone"), 5000);
    expect(existsSync(argsFile)).toBe(false);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 60000);

  test("Bridge without import: the direct harness is never stopped, nothing is imported, and the notice says the bridge cannot import", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    stubBridge(w, ["--paseo-extensions", "turn,runtime"]);
    directSession(w, repo);
    const s = await openAndAsk(w, repo);
    const [direct] = launched(w);
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor((p) => flat(p).includes("paseo-acp-bridge cannot import sessions (it lists no import extension); the session was not moved"), 20000);
    expect(alive(direct!)).toBe(true);
    const bridge = w.received("bridge").map((r) => r.method);
    expect(bridge).toContain("initialize");
    expect(bridge).not.toContain("_paseo/import");
    expect(w.received("fake").filter((r) => r.method === "session/load")).toHaveLength(1);
    expect(w.index().listAll().find((r) => r.sessionId === "s-42")?.movedTo).toBeUndefined();
    s.sendKeys({ text: "still here" }, "Enter");
    await s.waitFor(() => w.received("fake").some((r) => r.method === "session/prompt"), 10000);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 60000);

  test("Paseo not running: the card without run directly; a try again still down asks again before the harness is stopped, and once up the move goes on", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    // `initialize` counts as the first failed request, the first try again's check as the second.
    stubBridge(w, ["--paseo-daemon", "down", "--paseo-up-after", "2"]);
    directSession(w, repo);
    const s = await openAndAsk(w, repo);
    const [direct] = launched(w);
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor((p) => flat(p).includes("Paseo is not running"), 20000);
    expect(flat(s)).toContain("The harness 'fake' uses Paseo at 127.0.0.1:6767.");
    expect(flat(s)).not.toContain("run fake directly");
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor((p) => flat(p).includes("Paseo is still not running"), 10000);
    expect(alive(direct!)).toBe(true);
    expect(w.received("bridge").map((r) => r.method)).not.toContain("_paseo/import");
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor((p) => screen(p).includes("Imported answer."), 20000);
    expect(alive(direct!)).toBe(false);
    expect(w.received("bridge").find((r) => r.method === "_paseo/import")?.params).toEqual({ provider: "fake2", sessionId: "s-42", cwd: repo, newWorkspace: true });
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 90000);

  test("Still open elsewhere: _paseo/import refused with session_open shows the bridge's message, the direct harness runs again with the session reopened, and a notice says it was not moved", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    stubBridge(w, ["--paseo-import-fail=session_open"]);
    directSession(w, repo);
    const s = await openAndAsk(w, repo);
    const [direct] = launched(w);
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor((p) => flat(p).includes("the session was not moved to Paseo; it runs directly again"), 20000);
    // The error line wraps inside the path: compared without white space.
    const bare = (text: string) => text.replace(/\s+/g, "");
    const refused = bare(`could not move the session to Paseo: Session s-42 is open in fake2 (pid 4242, cwd ${repo}); stop it there first`);
    await s.waitFor((p) => bare(flat(p)).includes(refused), 10000);
    expect(alive(direct!)).toBe(false);
    // Launched again: the direct harness, a new process, with the session loaded again.
    const pids = launched(w);
    expect(pids).toHaveLength(3);
    expect(alive(pids[2]!)).toBe(true);
    expect(w.received("fake").filter((r) => r.method === "session/load").map((r) => (r.params as { sessionId: string }).sessionId)).toEqual(["s-42", "s-42"]);
    expect(screen(s)).toContain("earlier answer");
    expect(w.index().listAll().find((r) => r.sessionId === "s-42")?.movedTo).toBeUndefined();
    expect(w.index().listAll().some((r) => r.transport === "paseo")).toBe(false);
    s.sendKeys({ text: "still here" }, "Enter");
    await s.waitFor(() => w.received("fake").some((r) => r.method === "session/prompt"), 10000);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 90000);

  test("Old ID after a move: acp-tui --resume <old id> opens the Paseo session through the bridge with a notice that it was moved", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    // The bridge holds the imported session (a new bridge process: fake-agent's own import is per process).
    const paseoStore = w.sessions("paseo-store", [{ sessionId: "paseo-imported-1", cwd: repo, title: "Imported", turns: [{ user: "question in Paseo", agent: "answer in Paseo" }] }]);
    const argsFile = stubBridge(w, ["--sessions", paseoStore]);
    const directStore = w.sessions("store", [{ sessionId: "s-42", cwd: repo, title: "Before Paseo", turns: [{ user: "earlier question", agent: "earlier answer" }] }]);
    configure(w, directStore);
    w.record(
      { agent: "fake", sessionId: "s-42", directory: repo, title: "Before Paseo", transport: "direct", movedTo: "paseo-imported-1" },
      { agent: "fake", sessionId: "paseo-imported-1", directory: repo, title: "Before Paseo", transport: "paseo" },
    );
    const s = (session = w.start(["--resume", "s-42"], { cwd: repo, cols: 120, rows: 32 }));
    await s.waitFor((p) => screen(p).includes("answer in Paseo"), 20000);
    await s.waitFor((p) => flat(p).includes("session s-42 was moved to Paseo: this is its Paseo session paseo-imported-1"), 10000);
    expect(w.received("bridge").find((r) => r.method === "session/load")?.params).toMatchObject({ sessionId: "paseo-imported-1", cwd: repo });
    expect(readFileSync(argsFile, "utf8").split("\n").filter(Boolean)).toEqual(["--provider", "fake2"]);
    expect(w.received("fake")).toEqual([]);
    expect(screen(s)).not.toContain("earlier answer");
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 60000);

  test("Session name carried over by a move: the title keeps the name, the index records it for the Paseo session, and the bridge is sent none", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    stubBridge(w);
    directSession(w, repo);
    w.record({ agent: "fake", sessionId: "s-42", directory: repo, title: "Before Paseo", transport: "direct", name: "auth refactor" });
    const s = await openAndAsk(w, repo);
    expect(titlesOf(s.rawOutput()).at(-1)).toBe("auth refactor");
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor((p) => screen(p).includes("moved to Paseo: this session also shows"), 20000);
    await s.waitFor(() => w.index().listAll().find((r) => r.sessionId === "paseo-imported-1")?.name === "auth refactor", 10000);
    expect(titlesOf(s.rawOutput()).at(-1)).toBe("auth refactor");
    expect(w.index().listAll().find((r) => r.sessionId === "s-42")).toMatchObject({ transport: "direct", movedTo: "paseo-imported-1", name: "auth refactor" });
    expect(JSON.stringify(w.received("bridge"))).not.toContain("auth refactor");
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 90000);

  test("Moved but not opened: the index records the name for the returned session, so -r reopens it named", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    stubBridge(w, ["--paseo-import-load-fail"]);
    directSession(w, repo);
    w.record({ agent: "fake", sessionId: "s-42", directory: repo, title: "Before Paseo", transport: "direct", name: "auth refactor" });
    const s = await openAndAsk(w, repo);
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor((p) => bare(flat(p)).includes(bare("reopen it with acp-tui --resume paseo-imported-1")), 20000);
    expect(w.index().listAll().find((r) => r.sessionId === "paseo-imported-1")).toMatchObject({ transport: "paseo", name: "auth refactor" });
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 90000);

  test("Import done, load failed: the error line says how to reopen it, the direct harness is not relaunched, the move is recorded, nothing is left running, and a later --resume of the old ID opens the Paseo session", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    stubBridge(w, ["--paseo-import-load-fail"]);
    directSession(w, repo);
    const s = await openAndAsk(w, repo);
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor((p) => bare(flat(p)).includes(bare("reopen it with acp-tui --resume paseo-imported-1")), 20000);
    const failure = "cannot open session paseo-imported-1 with harness 'fake': the harness answered Paseo could not open session paseo-imported-1: the provider exited while loading it (-32603)";
    expect(bare(flat(s))).toContain(bare(`the session was moved to Paseo as paseo-imported-1, but it could not be opened: ${failure}; reopen it with acp-tui --resume paseo-imported-1`));
    // The direct harness and the bridge, and nothing else; both ended.
    const pids = launched(w);
    expect(pids).toHaveLength(2);
    await s.waitFor(() => pids.every((pid) => !alive(pid)), 10000);
    expect(w.received("fake").filter((r) => r.method === "session/load")).toHaveLength(1);
    expect(flat(s)).not.toContain("it runs directly again");
    // The border's last notice is the move's, not the direct session's "use move to Paseo".
    expect(flat(s)).toContain("moved to Paseo, but the session could not be opened here");
    expect(flat(s)).not.toContain("use move to Paseo");
    const records = w.index().listAll();
    expect(records.find((r) => r.sessionId === "paseo-imported-1")).toMatchObject({ agent: "fake", transport: "paseo", directory: repo });
    expect(records.find((r) => r.sessionId === "s-42")).toMatchObject({ transport: "direct", movedTo: "paseo-imported-1" });
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
    await s.dispose();

    // A working bridge later: --resume of the old ID opens the Paseo session.
    const paseoStore = w.sessions("paseo-store", [{ sessionId: "paseo-imported-1", cwd: repo, title: "Imported", turns: [{ user: "question in Paseo", agent: "answer in Paseo" }] }]);
    stubBridge(w, ["--sessions", paseoStore]);
    const t = (session = w.start(["--resume", "s-42"], { cwd: repo, cols: 120, rows: 32 }));
    await t.waitFor((p) => screen(p).includes("answer in Paseo"), 20000);
    await t.waitFor((p) => flat(p).includes("session s-42 was moved to Paseo: this is its Paseo session paseo-imported-1"), 10000);
    expect(w.received("fake").filter((r) => r.method === "session/load")).toHaveLength(1);
    t.sendKeys("Ctrl+D");
    expect(await t.wait(10000)).toBe(0);
  }, 90000);

  test("A draft goes with the move: the Paseo session's prompt box opens with it, and the old ID keeps none", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    stubBridge(w);
    directSession(w, repo);
    const s = await askWithDraft(w, repo, "half a thought");
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor((p) => screen(p).includes("Imported answer."), 20000);
    await s.waitFor((p) => promptText(p).join("") === "half a thought", 10000);
    expect(existsSync(draftFile(w, "s-42"))).toBe(false);
    // Kept under the new ID at exit.
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
    expect(existsSync(draftFile(w, "s-42"))).toBe(false);
    expect((JSON.parse(readFileSync(draftFile(w, "paseo-imported-1"), "utf8")) as { text: string }).text).toBe("half a thought");
  }, 90000);

  /** Moves with a draft in the box, `answer` given to the confirmation card; the move goes ahead,
   *  nothing is sent to either harness, and the draft is in the Paseo session's prompt box. */
  async function moveWithDraft(answer: (s: PtySession) => Promise<void>): Promise<void> {
    const w = listWorld();
    const repo = w.dir("repo");
    stubBridge(w);
    directSession(w, repo);
    const s = await askWithDraft(w, repo, "half a thought");
    await afterGuard();
    await answer(s);
    await s.waitFor((p) => screen(p).includes("Imported answer."), 20000);
    await s.waitFor((p) => flat(p).includes("moved to Paseo: this session also shows"), 10000);
    await s.waitFor((p) => promptText(p).join("") === "half a thought", 10000);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
    // Read once both processes have ended, so a prompt on its way is counted.
    expect(w.received("bridge").filter((r) => r.method === "session/prompt")).toEqual([]);
    expect(w.received("fake").filter((r) => r.method === "session/prompt")).toEqual([]);
    expect(screen(s)).not.toContain("Paseo fake: half a thought");
    expect((JSON.parse(readFileSync(draftFile(w, "paseo-imported-1"), "utf8")) as { text: string }).text).toBe("half a thought");
  }

  test("Confirmed with Enter while a draft waits: Up selects move, Enter answers, and the draft is not sent", async () => {
    await moveWithDraft(async (s) => {
      s.sendKeys("Up");
      s.sendKeys("Enter");
    });
  }, 90000);

  test("Confirmed with a digit and Enter: 1 selects move and Enter answers; the draft is not sent", async () => {
    await moveWithDraft(async (s) => {
      s.sendKeys({ text: "1" });
      s.sendKeys("Enter");
    });
  }, 90000);

  test("A second Enter after the one that answered: the card is gone, the Enter lands in the prompt box and sends nothing", async () => {
    await moveWithDraft(async (s) => {
      s.sendKeys({ text: "1" }, "Enter");
      await s.waitFor((p) => !flat(p).includes("and on your phone"), 5000);
      s.sendKeys("Enter");
    });
  }, 90000);

  test("The digit and two Enters in one write: the move goes ahead and the draft is not sent to the session being left", async () => {
    await moveWithDraft(async (s) => {
      s.write("1\r\r");
    });
  }, 90000);

  test("A draft stays where it was when the import fails: the reopened direct session's prompt box holds it", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    stubBridge(w, ["--paseo-import-fail=session_open"]);
    directSession(w, repo);
    const s = await askWithDraft(w, repo, "half a thought");
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor((p) => flat(p).includes("the session was not moved to Paseo; it runs directly again"), 20000);
    await s.waitFor((p) => promptText(p).join("") === "half a thought", 10000);
    expect(w.received("fake").filter((r) => r.method === "session/load")).toHaveLength(2);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
    expect((JSON.parse(readFileSync(draftFile(w, "s-42"), "utf8")) as { text: string }).text).toBe("half a thought");
    expect(existsSync(draftFile(w, "paseo-imported-1"))).toBe(false);
  }, 90000);

  // spec tui-paseo "Queue carried over by a move" (queue-and-steer).
  describe("a paused queue and the move", () => {
    const ROWS = "  paused  first|  queued  second";
    /** `s-42` with two queued prompts kept from an earlier run, so it opens with them paused. */
    function keptQueue(w: ListWorld): void {
      createDraftStore({ dir: join(w.stateHome, "acp-tui", "drafts") }).save({ harness: "fake", sessionId: "s-42" }, { text: "", cursor: 0, mentions: [] }, [
        { text: "first", mentions: [] },
        { text: "second", mentions: [] },
      ]);
    }
    const prompts = (w: ListWorld) => [...w.received("fake"), ...w.received("bridge")].filter((r) => r.method === "session/prompt");

    test("Moved with a paused queue: the Paseo session shows both prompts under paused, nothing is sent, and exit keeps them under the new ID", async () => {
      const w = listWorld();
      const repo = w.dir("repo");
      stubBridge(w);
      directSession(w, repo);
      keptQueue(w);
      const s = await openAndAsk(w, repo);
      await afterGuard();
      s.sendKeys({ text: "1" }, "Enter");
      await s.waitFor((p) => screen(p).includes("Imported answer."), 20000);
      await s.waitFor((p) => flat(p).includes("moved to Paseo: this session also shows"), 10000);
      await s.waitFor((p) => queueRows(p).join("|") === ROWS, 10000);
      s.sendKeys("Ctrl+D");
      expect(await s.wait(10000)).toBe(0);
      expect(prompts(w)).toEqual([]);
      expect(existsSync(draftFile(w, "s-42"))).toBe(false);
      const kept = JSON.parse(readFileSync(draftFile(w, "paseo-imported-1"), "utf8")) as { queue: { text: string }[] };
      expect(kept.queue.map((q) => q.text)).toEqual(["first", "second"]);
    }, 90000);

    test("A failed import leaves the queue as it was: the reopened direct session shows both prompts under paused, nothing sent", async () => {
      const w = listWorld();
      const repo = w.dir("repo");
      stubBridge(w, ["--paseo-import-fail=session_open"]);
      directSession(w, repo);
      keptQueue(w);
      const s = await openAndAsk(w, repo);
      await afterGuard();
      s.sendKeys({ text: "1" }, "Enter");
      await s.waitFor((p) => flat(p).includes("the session was not moved to Paseo; it runs directly again"), 20000);
      await s.waitFor((p) => queueRows(p).join("|") === ROWS, 10000);
      await s.waitFor(READY, 10000);
      s.sendKeys("Ctrl+D");
      expect(await s.wait(10000)).toBe(0);
      expect(prompts(w)).toEqual([]);
      const kept = JSON.parse(readFileSync(draftFile(w, "s-42"), "utf8")) as { queue: { text: string }[] };
      expect(kept.queue.map((q) => q.text)).toEqual(["first", "second"]);
    }, 90000);

    test("Import done, load failed: the queue stays as it was, paused, and nothing is sent", async () => {
      const w = listWorld();
      const repo = w.dir("repo");
      stubBridge(w, ["--paseo-import-load-fail"]);
      directSession(w, repo);
      keptQueue(w);
      const s = await openAndAsk(w, repo);
      await afterGuard();
      s.sendKeys({ text: "1" }, "Enter");
      await s.waitFor((p) => bare(flat(p)).includes(bare("reopen it with acp-tui --resume paseo-imported-1")), 20000);
      await s.waitFor((p) => queueRows(p).join("|") === ROWS, 10000);
      s.sendKeys("Ctrl+D");
      expect(await s.wait(10000)).toBe(0);
      expect(prompts(w)).toEqual([]);
    }, 90000);
  });
});
