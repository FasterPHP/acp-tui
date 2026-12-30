// spec tui-paseo, sessions archived in Paseo: the card and its choices, a prompt that asks first, the
// restore from the palette and its notices, `continue without Paseo` and the move back, and the
// archived rows of the session list. Under a PTY with a temporary configuration and state, a stub
// paseo-acp-bridge (fake-agent `paseo`) and a direct harness (fake-agent `config-options-models`).
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createDraftStore, draftFileName } from "../../src/session/drafts.ts";
import type { PtySession } from "../pty/harness.ts";
import { promptText, queueRows, READY } from "../pty/regions.ts";
import { listBody, listWorld, type ListWorld } from "./list-world.ts";

let session: PtySession | null = null;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = null;
});

const AT = "2026-12-20T10:00:00.000Z";
const TITLE = "This session is archived in Paseo";
const PROMPT_LINE = "Your prompt is sent once you have chosen where to continue";
const PLACEHOLDER = "archived in Paseo: sending asks where to continue";
const WARNING = "Turns made outside Paseo may not show in Paseo's history. Fake still remembers them.";
const RESTORED = "the session shows in Paseo Desktop and the phone again";

const screen = (s: PtySession) => s.screenText().join("\n");
const flat = (s: PtySession) => s.screenText().map((row) => row.replace(/[│╭╮╰╯─]/g, " ")).join(" ").replace(/\s+/g, " ");
/** Past the card's guard against a stray key (OPTION_GUARD_MS). */
const afterGuard = () => Bun.sleep(400);

/** Past the prompt box's hold on Enter after a card closes (src/app/prompt-hold.ts). */
const afterHold = () => Bun.sleep(400);

type Archived = { agent: string | null; workspace: string | null; others?: number; restorable?: boolean; providerSession?: string };
const WHOLE: Archived = { agent: AT, workspace: AT, others: 2, restorable: true, providerSession: "s-direct" };
const ALONE: Archived = { agent: AT, workspace: null, others: 0, restorable: false, providerSession: "s-direct" };

interface Setup {
  readonly archived?: Archived | null;
  readonly bridge?: readonly string[];
  readonly direct?: readonly string[];
  readonly entry?: Record<string, unknown>;
  /** Whether the direct harness holds `s-direct`. */
  readonly held?: boolean;
}

/** A Paseo session `p-1` of entry `fake` in `repo`, archived as given, that the harness holds as `s-direct`. */
function world(setup: Setup = {}): { w: ListWorld; repo: string } {
  const w = listWorld();
  const repo = w.dir("repo");
  const bin = join(w.base, "bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(process.execPath, join(bin, "bun"));
  w.env["PATH"] = bin;
  const archived = setup.archived === undefined ? WHOLE : setup.archived;
  const store = w.sessions("paseo-store", [
    { sessionId: "p-1", cwd: repo, title: "In Paseo", ...(archived ? { archived } : {}), turns: [{ user: "question in Paseo", agent: "answer in Paseo" }] },
    { sessionId: "p-2", cwd: repo, title: "Still shown", turns: [{ user: "second question", agent: "second answer" }] },
    { sessionId: "p-3", cwd: repo, title: "Unknown here", archived: WHOLE, turns: [{ user: "third question", agent: "third answer" }] },
  ]);
  const quote = (words: readonly string[]) => words.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ");
  // `--persist` keeps a restore for the next bridge process, as Paseo does.
  writeFileSync(join(bin, "paseo-acp-bridge"), `#!/bin/sh\nexec ${quote(w.fake("bridge", ["--scenario", "paseo", "--list", "--sessions", store, "--persist", ...(setup.bridge ?? [])]))}\n`);
  chmodSync(join(bin, "paseo-acp-bridge"), 0o755);
  const directStore = w.sessions("store", setup.held === false ? [] : [{ sessionId: "s-direct", cwd: repo, title: "In Paseo", turns: [{ user: "question in Paseo", agent: "answer from the harness" }] }]);
  const [command, ...args] = w.fake("fake", ["--scenario", "config-options-models", "--load", "--sessions", directStore, "--persist", ...(setup.direct ?? [])]);
  writeFileSync(join(w.base, "config", "acp-tui", "config.jsonc"), JSON.stringify({ density: "compact", agent_servers: { fake: { command, args, paseo_provider: "fake", ...setup.entry } } }));
  w.record({ agent: "fake", sessionId: "p-1", directory: repo, title: "In Paseo", transport: "paseo" });
  return { w, repo };
}

/** Two prompts kept from an earlier run, and `text` in the prompt box, for `p-1`. */
function kept(w: ListWorld, text = ""): void {
  createDraftStore({ dir: join(w.stateHome, "acp-tui", "drafts") }).save({ harness: "fake", sessionId: "p-1" }, { text, cursor: text.length, mentions: [] }, [
    { text: "first", mentions: [] },
    { text: "second", mentions: [] },
  ]);
}
const KEPT_ROWS = "  paused  first|  queued  second";

const start = (w: ListWorld, repo: string, args: readonly string[]) => (session = w.start(args, { cwd: repo, cols: 130, rows: 36 }));
const methods = (w: ListWorld, name: string) => w.received(name).map((r) => r.method);
const restores = (w: ListWorld) => w.received("bridge").filter((r) => r.method === "_paseo/restore").map((r) => r.params);
const prompts = (w: ListWorld) => [...w.received("bridge"), ...w.received("fake")].filter((r) => r.method === "session/prompt");
const draftFile = (w: ListWorld, id: string) => join(w.stateHome, "acp-tui", "drafts", draftFileName({ harness: "fake", sessionId: id }));

/** Opens `p-1`, up to the archived card. */
async function opened(w: ListWorld, repo: string, id = "p-1"): Promise<PtySession> {
  const s = start(w, repo, ["--resume", id]);
  await s.waitFor((p) => flat(p).includes(TITLE) && screen(p).includes("answer in Paseo"), 20000);
  return s;
}

/** Chooses the option reading `label` on the card shown, by its digit and Enter. */
async function choose(s: PtySession, label: string): Promise<void> {
  await afterGuard();
  const text = screen(s);
  const digit = text[text.search(new RegExp(`\\d +${label}`))];
  if (digit === undefined) throw new Error(`no option reads ${label}:\n${screen(s)}`);
  s.sendKeys({ text: digit }, "Enter");
}

async function leave(s: PtySession): Promise<void> {
  await choose(s, "leave archived");
  await s.waitFor((p) => !flat(p).includes(TITLE), 5000);
}

/** Types `text` and sends it, up to the card that asks first. */
async function promptAsks(s: PtySession, text: string): Promise<void> {
  s.sendKeys({ text });
  await s.waitFor((p) => promptText(p).join("").includes(text), 5000);
  s.sendKeys("Enter");
  await s.waitFor((p) => flat(p).includes(PROMPT_LINE), 10000);
}

async function exit(s: PtySession): Promise<void> {
  s.sendKeys("Ctrl+D");
  expect(await s.wait(10000)).toBe(0);
}

/** Leaves the session archived, then continues without Paseo from the palette's command. */
async function continueDirectly(s: PtySession): Promise<void> {
  await choose(s, "continue without Paseo");
  await s.waitFor((p) => flat(p).includes("continuing without Paseo: the copy in Paseo stays archived"), 20000);
  await s.waitFor((p) => screen(p).includes("answer from the harness"), 10000);
}

async function askMove(s: PtySession): Promise<void> {
  await s.waitFor(READY, 10000);
  s.sendKeys({ text: "/move-to-paseo" }, "Enter");
  await s.waitFor((p) => flat(p).includes("and on your phone."), 10000);
}

describe.skipIf(process.platform === "win32")("Archived session card", () => {
  test("Archived session opened, Workspace with others: the card after the history with leave archived selected, and nothing restored", async () => {
    const { w, repo } = world();
    const s = await opened(w, repo);
    expect(flat(s)).toContain("Paseo Desktop and the phone do not show it until it is restored");
    expect(flat(s)).toContain("1 leave archived");
    expect(flat(s)).toContain("2 restore its workspace (and 2 other sessions)");
    expect(flat(s)).toContain("3 restore to a new workspace");
    expect(flat(s)).toContain("4 continue without Paseo");
    expect(flat(s)).not.toContain("restore in Paseo");
    expect(flat(s)).not.toContain(PROMPT_LINE);
    await afterGuard();
    // Enter on the card as it opens answers with the first option, which changes nothing.
    s.sendKeys("Enter");
    await s.waitFor((p) => !flat(p).includes(TITLE), 5000);
    await s.waitFor((p) => flat(p).includes(PLACEHOLDER), 5000);
    await exit(s);
    expect(restores(w)).toEqual([]);
  }, 60000);

  test("Not archived: no card, and move-to-paseo only says the session is already in Paseo", async () => {
    const { w, repo } = world({ archived: null });
    const s = start(w, repo, ["--resume", "p-1"]);
    await s.waitFor((p) => screen(p).includes("answer in Paseo"), 20000);
    await s.waitFor(READY, 10000);
    s.sendKeys({ text: "/move-to-paseo" }, "Enter");
    await s.waitFor((p) => flat(p).includes("this session is already in Paseo"), 10000);
    expect(flat(s)).not.toContain(TITLE);
    expect(flat(s)).not.toContain(PLACEHOLDER);
    await exit(s);
    expect(methods(w, "bridge").filter((m) => m.startsWith("_paseo/"))).toEqual([]);
  }, 60000);

  test("Older bridge without restore: no card, the notice as before, and no _paseo/restore", async () => {
    const { w, repo } = world({ bridge: ["--paseo-extensions", "turn,permission_resolved,connection,timeline_reset,runtime,providers,workspaces,import"] });
    const s = start(w, repo, ["--resume", "p-1"]);
    await s.waitFor((p) => screen(p).includes("answer in Paseo"), 20000);
    await s.waitFor(READY, 10000);
    s.sendKeys({ text: "/move-to-paseo" }, "Enter");
    await s.waitFor((p) => flat(p).includes("this session is already in Paseo"), 10000);
    expect(flat(s)).not.toContain(TITLE);
    await exit(s);
    expect(restores(w)).toEqual([]);
  }, 60000);

  test("Only the session archived, and Remote Paseo: restore in Paseo is the only choice, called without a placement", async () => {
    const { w, repo } = world({ archived: { agent: AT, workspace: null, others: 0, restorable: false } });
    const s = await opened(w, repo);
    expect(flat(s)).toContain("2 restore in Paseo");
    expect(flat(s)).not.toContain("restore its workspace");
    expect(flat(s)).not.toContain("restore to a new workspace");
    expect(flat(s)).not.toContain("continue without Paseo");
    await choose(s, "restore in Paseo");
    await s.waitFor((p) => flat(p).includes(`restored in Paseo: ${RESTORED}`), 10000);
    await s.waitFor((p) => !flat(p).includes(PLACEHOLDER), 5000);
    expect(restores(w)).toEqual([{ sessionId: "p-1" }]);
    await exit(s);
  }, 60000);

  test("Workspace that cannot be restored: only a new workspace is offered", async () => {
    const { w, repo } = world({ archived: { ...WHOLE, restorable: false } });
    const s = await opened(w, repo);
    expect(flat(s)).not.toContain("restore its workspace");
    expect(flat(s)).toContain("2 restore to a new workspace");
    await exit(s);
  }, 60000);

  test("Alone in its workspace: no count; and Others restored with it: the notice counts them", async () => {
    const alone = world({ archived: { ...WHOLE, others: 0 } });
    let s = await opened(alone.w, alone.repo);
    expect(flat(s)).toContain("restore its workspace");
    expect(flat(s)).not.toContain("other session");
    await exit(s);
    await s.dispose();
    const { w, repo } = world();
    s = await opened(w, repo);
    await choose(s, "restore its workspace");
    await s.waitFor((p) => flat(p).includes(`restored in Paseo: ${RESTORED}; 2 other sessions of its workspace were restored with it`), 10000);
    expect(restores(w)).toEqual([{ sessionId: "p-1", placement: "workspace" }]);
    await exit(s);
  }, 90000);
});

describe.skipIf(process.platform === "win32")("Prompt to an archived session asks first", () => {
  test("Left archived, then Prompt after leaving it archived: the restore comes before the prompt, which is then sent", async () => {
    const { w, repo } = world();
    const s = await opened(w, repo);
    await leave(s);
    await s.waitFor((p) => flat(p).includes(PLACEHOLDER), 5000);
    await promptAsks(s, "hello");
    expect(flat(s)).toContain("1 cancel");
    expect(flat(s)).not.toContain("leave archived");
    expect(prompts(w)).toEqual([]);
    await choose(s, "restore to a new workspace");
    await s.waitFor(() => prompts(w).length === 1, 10000);
    await s.waitFor((p) => promptText(p).join("").trim() === "", 5000);
    expect(screen(s)).toContain("hello");
    const order = methods(w, "bridge").filter((m) => m === "_paseo/restore" || m === "session/prompt");
    expect(order).toEqual(["_paseo/restore", "session/prompt"]);
    expect(restores(w)).toEqual([{ sessionId: "p-1", placement: "new" }]);
    await s.waitFor(READY, 10000);
    // Restored: the next prompt is sent at once.
    s.sendKeys({ text: "again" }, "Enter");
    await s.waitFor(() => prompts(w).length === 2, 10000);
    await exit(s);
  }, 60000);

  test("Cancelled: with cancel, and with Esc, nothing is sent and the draft stays", async () => {
    const { w, repo } = world();
    const s = await opened(w, repo);
    await leave(s);
    await promptAsks(s, "half a thought");
    await choose(s, "cancel");
    await s.waitFor((p) => !flat(p).includes(TITLE), 5000);
    expect(promptText(s).join("")).toBe("half a thought");
    await afterHold();
    s.sendKeys("Enter");
    await s.waitFor((p) => flat(p).includes(PROMPT_LINE), 10000);
    await afterGuard();
    s.sendKeys("Esc");
    await s.waitFor((p) => !flat(p).includes(TITLE), 5000);
    expect(promptText(s).join("")).toBe("half a thought");
    await exit(s);
    expect(prompts(w)).toEqual([]);
    expect(restores(w)).toEqual([]);
  }, 60000);

  test("Paused queue: Enter on an empty prompt box asks first; cancel keeps both items, a restore sends them", async () => {
    const { w, repo } = world();
    kept(w);
    const s = await opened(w, repo);
    await leave(s);
    await s.waitFor((p) => queueRows(p).join("|") === "  paused  first|  queued  second", 10000);
    // Past the pause a restored queue keeps before Enter resumes it.
    await Bun.sleep(1200);
    s.sendKeys("Enter");
    await s.waitFor((p) => flat(p).includes(PROMPT_LINE), 10000);
    await choose(s, "cancel");
    await s.waitFor((p) => !flat(p).includes(TITLE), 5000);
    expect(queueRows(s).join("|")).toBe("  paused  first|  queued  second");
    expect(prompts(w)).toEqual([]);
    await afterHold();
    s.sendKeys("Enter");
    await s.waitFor((p) => flat(p).includes(PROMPT_LINE), 10000);
    await choose(s, "restore to a new workspace");
    // Until the second answer is drawn: Ctrl+D leaves at once only while no turn runs.
    await s.waitFor((p) => screen(p).includes("Paseo fake: second"), 20000);
    await s.waitFor(READY, 10000);
    expect(prompts(w)).toHaveLength(2);
    expect(restores(w)).toHaveLength(1);
    await exit(s);
  }, 60000);

  test("An agent slash command asks first; acp-tui's own commands run at once", async () => {
    const { w, repo } = world({ bridge: ["--commands", "compact"] });
    const s = await opened(w, repo);
    await leave(s);
    s.sendKeys({ text: "/name auth refactor" }, "Enter");
    await s.waitFor(() => w.index().listAll().find((r) => r.sessionId === "p-1")?.name === "auth refactor", 10000);
    expect(flat(s)).not.toContain(TITLE);
    // Enter in the slash menu completes the command, and Enter again sends it.
    s.sendKeys({ text: "/compact" });
    await s.waitFor((p) => flat(p).includes("enter complete"), 10000);
    s.sendKeys("Enter");
    await s.waitFor((p) => !flat(p).includes("enter complete") && promptText(p).join("").includes("/compact"), 5000);
    await afterHold();
    s.sendKeys("Enter");
    await s.waitFor((p) => flat(p).includes(PROMPT_LINE), 10000);
    expect(prompts(w)).toEqual([]);
    await exit(s);
  }, 60000);

  test("Restore refused: the bridge's message, the draft kept, nothing sent and the session still archived", async () => {
    const { w, repo } = world({ bridge: ["--paseo-restore-fail"] });
    const s = await opened(w, repo);
    await leave(s);
    await promptAsks(s, "hello");
    await choose(s, "restore to a new workspace");
    await s.waitFor((p) => flat(p).includes("could not restore the session in Paseo: Paseo could not restore the session: its folder no longer exists"), 10000);
    expect(promptText(s).join("")).toBe("hello");
    await afterHold();
    s.sendKeys("Enter");
    await s.waitFor((p) => flat(p).includes(PROMPT_LINE), 10000);
    await exit(s);
    expect(prompts(w)).toEqual([]);
  }, 60000);
});

describe.skipIf(process.platform === "win32")("Restore this session in Paseo", () => {
  test("Restored from the palette, New workspace named: the entry's title, one restore, the notice, and the title as before afterwards", async () => {
    const { w, repo } = world();
    const s = await opened(w, repo);
    await leave(s);
    s.sendKeys("Ctrl+P");
    await s.waitFor((p) => screen(p).includes("Detach and exit"), 5000);
    s.sendKeys({ text: "Restore this session" });
    await s.waitFor((p) => screen(p).includes("Restore this session in Paseo") && !screen(p).includes("Detach and exit"), 5000);
    s.sendKeys("Enter");
    await s.waitFor((p) => flat(p).includes(TITLE), 10000);
    expect(flat(s)).toContain("1 cancel");
    expect(flat(s)).not.toContain(PROMPT_LINE);
    await choose(s, "restore to a new workspace");
    await s.waitFor((p) => flat(p).includes(`restored in Paseo, in a new workspace: ${RESTORED}`), 10000);
    expect(restores(w)).toEqual([{ sessionId: "p-1", placement: "new" }]);
    s.sendKeys("Ctrl+P");
    await s.waitFor((p) => screen(p).includes("Detach and exit"), 5000);
    s.sendKeys({ text: "this session in" });
    await s.waitFor((p) => !screen(p).includes("Detach and exit"), 5000);
    expect(screen(s)).not.toContain("Restore this session in Paseo");
    s.sendKeys("Esc");
    await s.waitFor(READY, 5000);
    await Bun.sleep(300);
    await exit(s);
  }, 60000);
});

describe.skipIf(process.platform === "win32")("Continue without Paseo", () => {
  test("Continued directly, Another default model, Resumed by its Paseo ID: the entry's command loads the harness's own session with the model it had, draft and name go with it, and either ID opens it", async () => {
    const { w, repo } = world({ bridge: ["--paseo-runtime", "fake:Fake:fake-large"] });
    w.record({ agent: "fake", sessionId: "p-1", directory: repo, title: "In Paseo", transport: "paseo", name: "auth refactor" });
    kept(w, "half a thought");
    let s = await opened(w, repo);
    await continueDirectly(s);
    expect(w.received("fake").find((r) => r.method === "session/load")?.params).toMatchObject({ sessionId: "s-direct", cwd: repo });
    await s.waitFor(() => methods(w, "fake").includes("session/set_model"), 10000);
    expect(w.received("fake").find((r) => r.method === "session/set_model")?.params).toMatchObject({ modelId: "fake-large" });
    await s.waitFor((p) => flat(p).includes("Model Fake Large"), 10000);
    await s.waitFor((p) => promptText(p).join("") === "half a thought", 10000);
    await s.waitFor((p) => queueRows(p).join("|") === KEPT_ROWS, 10000);
    expect(flat(s)).not.toContain(PLACEHOLDER);
    expect(restores(w)).toEqual([]);
    await exit(s);
    await s.dispose();
    expect(existsSync(draftFile(w, "p-1"))).toBe(false);
    const records = w.index().listAll();
    expect(records.find((r) => r.sessionId === "s-direct")).toMatchObject({ transport: "direct", name: "auth refactor" });
    expect(records.find((r) => r.sessionId === "p-1")).toMatchObject({ transport: "paseo", continuedAs: "s-direct" });

    const bridges = methods(w, "bridge").filter((m) => m === "initialize").length;
    s = start(w, repo, ["--resume", "p-1"]);
    await s.waitFor((p) => screen(p).includes("answer from the harness"), 20000);
    expect(methods(w, "bridge").filter((m) => m === "initialize")).toHaveLength(bridges);
    await exit(s);
  }, 90000);

  test("Continued from another folder: the harness loads the session in the session's own directory", async () => {
    const { w, repo } = world();
    const s = await opened(w, w.dir("elsewhere"));
    await continueDirectly(s);
    expect(w.received("fake").find((r) => r.method === "session/load")?.params).toMatchObject({ sessionId: "s-direct", cwd: repo });
    await exit(s);
    expect(w.index().listAll().find((r) => r.sessionId === "s-direct")?.directory).toBe(repo);
  }, 60000);

  test("Model not offered: none is set", async () => {
    const { w, repo } = world({ bridge: ["--paseo-runtime", "fake:Fake:another-model"] });
    const s = await opened(w, repo);
    await continueDirectly(s);
    await exit(s);
    expect(methods(w, "fake")).not.toContain("session/set_model");
  }, 60000);

  test("Another default model, offered as a config option: set by the option", async () => {
    const { w, repo } = world({ bridge: ["--paseo-runtime", "fake:Fake:model-02"], direct: ["--scenario", "config-options"] });
    const s = await opened(w, repo);
    await continueDirectly(s);
    await s.waitFor(() => methods(w, "fake").includes("session/set_config_option"), 10000);
    expect(w.received("fake").find((r) => r.method === "session/set_config_option")?.params).toMatchObject({ configId: "model", value: "model-02" });
    await exit(s);
  }, 60000);

  test("A prompt continued without Paseo: sent to the harness itself, never to the bridge", async () => {
    const { w, repo } = world();
    const s = await opened(w, repo);
    await leave(s);
    await promptAsks(s, "hello");
    await choose(s, "continue without Paseo");
    await s.waitFor(() => methods(w, "fake").includes("session/prompt"), 20000);
    await s.waitFor((p) => promptText(p).join("").trim() === "", 5000);
    await exit(s);
    expect(methods(w, "bridge")).not.toContain("session/prompt");
  }, 60000);

  test("Direct load refused: the harness's reason, its process ended, and the Paseo session still open, archived, with its draft", async () => {
    const { w, repo } = world({ held: false });
    kept(w);
    const s = await opened(w, repo);
    await leave(s);
    await promptAsks(s, "hello");
    await choose(s, "continue without Paseo");
    await s.waitFor((p) => flat(p).includes("could not continue without Paseo: "), 20000);
    expect(flat(s)).toContain("could not continue without Paseo: the harness answered Resource not found");
    expect(screen(s)).toContain("answer in Paseo");
    await s.waitFor((p) => promptText(p).join("") === "hello", 5000);
    expect(queueRows(s).join("|")).toBe(KEPT_ROWS);
    const direct = w.events("agent_launched").at(-1)?.["pid"] as number;
    await s.waitFor(() => {
      try {
        process.kill(direct, 0);
        return false;
      } catch {
        return true;
      }
    }, 10000);
    await afterHold();
    s.sendKeys("Enter");
    await s.waitFor((p) => flat(p).includes(PROMPT_LINE), 10000);
    await exit(s);
    expect(prompts(w)).toEqual([]);
    expect(w.index().listAll().find((r) => r.sessionId === "p-1")?.continuedAs).toBeUndefined();
  }, 60000);

  test("Prompt answered outside, Nothing to lose, Also after a restart, Moved back: the warning, also in a new acp-tui, and the move brings back the earlier Paseo session", async () => {
    const { w, repo } = world();
    let s = await opened(w, repo);
    await continueDirectly(s);
    // No prompt answered since: nothing to lose yet.
    await askMove(s);
    expect(flat(s)).not.toContain("Turns made outside Paseo");
    await choose(s, "cancel");
    await s.waitFor((p) => !flat(p).includes("and on your phone."), 5000);
    s.sendKeys({ text: "outside" }, "Enter");
    await s.waitFor(() => w.index().listAll().find((r) => r.sessionId === "s-direct")?.outsideTurns === true, 20000);
    await askMove(s);
    expect(flat(s)).toContain(WARNING);
    await choose(s, "cancel");
    await s.waitFor((p) => !flat(p).includes("and on your phone."), 5000);
    await exit(s);
    await s.dispose();

    s = start(w, repo, ["--resume", "s-direct"]);
    await s.waitFor((p) => screen(p).includes("answer from the harness"), 20000);
    await askMove(s);
    expect(flat(s)).toContain(WARNING);
    await choose(s, "move");
    await s.waitFor((p) => screen(p).includes("moved to Paseo: this session also shows"), 20000);
    expect(w.received("bridge").filter((r) => r.method === "session/load").at(-1)?.params).toMatchObject({ sessionId: "p-1" });
    await exit(s);
    const records = w.index().listAll();
    expect(records.find((r) => r.sessionId === "p-1")?.continuedAs).toBeUndefined();
    expect(records.find((r) => r.sessionId === "s-direct")).toMatchObject({ movedTo: "p-1" });
    expect(records.find((r) => r.sessionId === "s-direct")?.outsideTurns).toBeUndefined();
  }, 120000);

  test("Replay with message IDs: the warning is shown all the same, since Paseo may still not match them", async () => {
    const { w, repo } = world({ direct: ["--replay-message-ids"] });
    const s = await opened(w, repo);
    await continueDirectly(s);
    s.sendKeys({ text: "outside" }, "Enter");
    await s.waitFor(() => w.index().listAll().find((r) => r.sessionId === "s-direct")?.outsideTurns === true, 20000);
    await askMove(s);
    expect(flat(s)).toContain(WARNING);
    await exit(s);
  }, 60000);
});

describe.skipIf(process.platform === "win32")("Archived sessions in the session list", () => {
  test("Archived row marked, Archived elsewhere and unknown here: the bridge is asked for the archived ones, only those the index holds are listed, and opening one from the list shows the card", async () => {
    const { w, repo } = world();
    w.record({ agent: "fake", sessionId: "p-2", directory: repo, title: "Still shown", transport: "paseo" });
    const s = start(w, repo, ["fake", "-r"]);
    await s.waitFor((p) => listBody(p).some((r) => r.includes("In Paseo") && r.includes("archived")), 20000);
    const rows = listBody(s);
    expect(rows.find((r) => r.includes("In Paseo"))).toContain("· archived");
    expect(rows.find((r) => r.includes("Still shown"))).not.toContain("archived");
    expect(rows.some((r) => r.includes("Unknown here"))).toBe(false);
    expect(w.received("bridge").find((r) => r.method === "session/list")?.params).toMatchObject({ _meta: { paseo: { provider: "fake", includeArchived: true } } });
    s.sendKeys({ text: "In Paseo" });
    await s.waitFor((p) => !listBody(p).some((r) => r.includes("Still shown")), 5000);
    s.sendKeys("Enter");
    await s.waitFor((p) => flat(p).includes(TITLE) && screen(p).includes("answer in Paseo"), 20000);
    expect(listBody(s)).toEqual([]);
    await exit(s);
  }, 60000);

  test("On-move entry: no bridge is asked, the row has no mark, and opening it shows the card", async () => {
    const { w, repo } = world({ entry: { paseo_start: "on_move" } });
    const s = start(w, repo, ["fake", "-r"]);
    await s.waitFor((p) => listBody(p).some((r) => r.includes("In Paseo")), 20000);
    await s.waitFor((p) => !listBody(p).some((r) => /loading/i.test(r)), 10000);
    expect(listBody(s).find((r) => r.includes("In Paseo"))).not.toContain("archived");
    expect(w.received("bridge")).toEqual([]);
    s.sendKeys({ text: "In Paseo" });
    await s.waitFor((p) => listBody(p).filter((r) => r.includes("New session")).length === 0, 5000);
    s.sendKeys("Enter");
    await s.waitFor((p) => flat(p).includes(TITLE) && screen(p).includes("answer in Paseo"), 20000);
    await exit(s);
  }, 60000);
});
