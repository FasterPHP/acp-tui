// spec tui-paseo "Sessions that start direct", "Latest session with a direct-start entry", "Sessions
// of a Paseo harness" (scenario "Direct-start list") and "Move this session to Paseo" (scenarios
// "Moved from a direct-start entry", "Bridge missing at the move"), without a renderer: the switcher
// and the start against fake-agent `basic` as the entry's own command and fake-agent `paseo` as the
// bridge (`paseo.command`, so no real paseo-acp-bridge on the PATH is ever started). Each process's
// `--log` records what it received, so the requests are read from there; a bridge that was never
// started has no log at all.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildAgentCatalogue } from "../../src/agent/catalogue.ts";
import type { PaseoCardQuestion } from "../../src/agent/paseo-daemon.ts";
import { resolveLaunch } from "../../src/agent/resolve.ts";
import { mergeSessions } from "../../src/overlay/sessions.ts";
import { openSessionIndex, type SessionIndex } from "../../src/session/session-index.ts";
import { SessionOpenFailure } from "../../src/session/start.ts";
import { createSessionSwitcher, MOVE_NEVER, type SessionSwitcher } from "../../src/session/switch.ts";
import { FAKE_AGENT_MAIN, rejectionOf } from "../agent/fake-agent-command.ts";

let switcher: SessionSwitcher | null = null;
afterEach(async () => {
  await switcher?.detach();
  switcher = null;
});

interface Received {
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

const read = (path: string): Received[] =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as Received)
    : [];

interface WorldOptions {
  /** The session the command line asks for (default a new one). */
  readonly session?: { kind: "new" } | { kind: "continue" } | { kind: "list" };
  /** Arguments for fake-agent `paseo` as the bridge; `missing`: no bridge on the entry's `PATH`. */
  readonly bridge?: readonly string[] | "missing";
  readonly fallback?: boolean;
  /** The entry's `paseo_start` (default `on_move`). */
  readonly start?: "always" | "on_move" | "never";
  /** The direct harness's stored sessions and the bridge's. */
  readonly directSessions?: readonly unknown[];
  readonly bridgeSessions?: readonly unknown[];
  /** Index records written before the start (`at` in epoch milliseconds). */
  readonly records?: (index: SessionIndex, repo: string) => void;
}

function world(options: WorldOptions = {}) {
  const dir = realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-direct-start-")));
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const directLog = join(dir, "direct.log");
  const bridgeLog = join(dir, "bridge.log");
  const directStore = join(dir, "direct-store.json");
  const bridgeStore = join(dir, "bridge-store.json");
  writeFileSync(directStore, JSON.stringify({ sessions: options.directSessions ?? [] }));
  writeFileSync(bridgeStore, JSON.stringify({ sessions: options.bridgeSessions ?? [] }));
  const env: Record<string, string> = {};
  let paseo: Record<string, unknown> = {};
  if (options.bridge === "missing") {
    // The entry's PATH holds only `bun`, so the default paseo-acp-bridge is not found (and the
    // direct harness, `bun`, still is).
    const bin = join(dir, "bin");
    mkdirSync(bin);
    symlinkSync(process.execPath, join(bin, "bun"));
    env["PATH"] = bin;
  } else {
    // A stub bridge as in the PTY tests: a shell running fake-agent `paseo`; the `--provider <p>`
    // acp-tui adds become the shell's ignored positional arguments.
    const fake = ["bun", FAKE_AGENT_MAIN, "--scenario", "paseo", "--delay-scale", "0", "--log", bridgeLog, "--sessions", bridgeStore, ...(options.bridge ?? [])];
    paseo = { paseo: { command: ["sh", "-c", `exec ${fake.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ")}`, "paseo-acp-bridge"] } };
  }
  const entry = {
    command: "bun",
    args: [FAKE_AGENT_MAIN, "--scenario", "basic", "--delay-scale", "0", "--log", directLog, "--list", "--load", "--sessions", directStore],
    env,
    paseo_provider: "fake2",
    paseo_start: options.start ?? "on_move",
    ...(options.fallback ? { paseo_fallback: "direct" } : {}),
  };
  const catalogue = buildAgentCatalogue(JSON.stringify({ agent_servers: { fake: entry }, ...paseo }), join(dir, "config.jsonc"));
  expect(catalogue.problems).toEqual([]);
  const index = openSessionIndex({ stateHome: join(dir, "state") });
  options.records?.(index, repo);
  const noDirs = () => ({ directories: [], projectDirectories: [], projectFile: null });
  const launch = resolveLaunch(
    { agentName: "fake", agentCommand: null, directory: null, session: options.session ?? { kind: "new" } },
    { cwd: repo, catalogue: () => catalogue, configDirectories: noDirs, index: () => index },
  );
  const notices: string[] = [];
  const cards: PaseoCardQuestion[] = [];
  const using = createSessionSwitcher({
    launch,
    index,
    store: { attach: () => {}, replace: () => {} },
    catalogue: () => catalogue,
    configDirectories: () => [],
    notify: (text) => void notices.push(text),
    // The "Paseo is not running" card: recorded, and answered `cancel`.
    paseoCard: async (question) => {
      cards.push(question);
      return "cancel";
    },
  });
  switcher = using;
  return { dir, repo, launch, index, switcher: using, notices, cards, direct: () => read(directLog), bridge: () => read(bridgeLog), bridgeStarted: () => existsSync(bridgeLog) };
}

type World = ReturnType<typeof world>;

/** Sends a prompt and waits until the harness has answered it, so the session is recorded and may be moved. */
async function answerOnePrompt(w: World): Promise<void> {
  const using = w.switcher.current()!;
  using.controller.prompt("hello");
  for (let i = 0; i < 400 && !(using.recorder?.answered && using.controller.getSession().state === "idle"); i++) {
    // `basic`'s turn asks one permission: allowed once.
    if (using.controller.getSession().turn?.openPermissionToolCallId) using.controller.answerPermission("allow-once");
    await Bun.sleep(25);
  }
  expect(using.recorder?.answered).toBe(true);
}

const HOUR = 3_600_000;

/** A direct session `s-direct` (two hours ago), the session `s-old` moved to `paseo-p` (three hours
 *  ago), and `paseo-p` recorded through Paseo (an hour ago, the latest), all of `fake` in `repo`. */
const movedRecords = (index: SessionIndex, repo: string): void => {
  const now = Date.now();
  index.record({ agent: "fake", sessionId: "s-direct", directory: repo, title: "Direct work", transport: "direct", at: now - 2 * HOUR });
  index.record({ agent: "fake", sessionId: "s-old", directory: repo, title: "Before the move", transport: "direct", movedTo: "paseo-p", at: now - 3 * HOUR });
  index.record({ agent: "fake", sessionId: "paseo-p", directory: repo, title: "In Paseo", transport: "paseo", at: now - HOUR });
};

const directStored = (repo: string) => [
  { sessionId: "s-direct", cwd: repo, title: "Direct work", turns: [{ user: "direct question", agent: "direct answer" }] },
  { sessionId: "s-old", cwd: repo, title: "Before the move", turns: [{ user: "old question", agent: "old answer" }] },
];
const bridgeStored = (repo: string) => [{ sessionId: "paseo-p", cwd: repo, title: "In Paseo", turns: [{ user: "moved question", agent: "moved answer" }] }];

/** Every stored session's `cwd` is `repo`, which only `world` knows: written once it exists. */
function movedWorld(options: Omit<WorldOptions, "directSessions" | "bridgeSessions" | "records">) {
  const probe = world({ ...options, records: movedRecords });
  // Rewrite the stores now that `repo` is known (the harnesses read them when they start).
  writeFileSync(join(probe.dir, "direct-store.json"), JSON.stringify({ sessions: directStored(probe.repo) }));
  writeFileSync(join(probe.dir, "bridge-store.json"), JSON.stringify({ sessions: bridgeStored(probe.repo) }));
  return probe;
}

describe.skipIf(process.platform === "win32")("Sessions that start direct", () => {
  test("New session, bridge not installed: acp-tui fake starts fake-agent with no error and no notice, and the index records the session as direct", async () => {
    const w = world({ bridge: "missing" });
    expect(w.launch.transport).toBe("direct");
    await w.switcher.start();
    await answerOnePrompt(w);
    const id = w.switcher.current()!.controller.getSession().id!;
    expect(w.notices).toEqual([]);
    expect(w.switcher.current()!.launch.transportNotices).toBeUndefined();
    expect(w.index.list({ agent: "fake" }).find((r) => r.sessionId === id)?.transport).toBe("direct");
    expect(w.direct().some((r) => r.method === "session/new")).toBe(true);
  }, 30000);

  test("Daemon down: acp-tui fake opens a direct session, no Paseo is not running card is shown and no bridge is started; a new session from the list or /new is direct too", async () => {
    const w = world({ bridge: ["--paseo-daemon", "down"] });
    await w.switcher.start();
    await answerOnePrompt(w);
    expect(w.cards).toEqual([]);
    expect(w.bridgeStarted()).toBe(false);
    expect(w.switcher.current()!.launch.transport).toBe("direct");
    expect(w.index.list({ agent: "fake" })[0]?.transport).toBe("direct");
    // `New session with fake` in the list, and `/new`, which opens the same row.
    expect(await w.switcher.choose({ kind: "new", agent: "fake", current: true })).toBeNull();
    expect(w.switcher.current()!.launch.transport).toBe("direct");
    expect(w.direct().filter((r) => r.method === "session/new")).toHaveLength(2);
    expect(w.cards).toEqual([]);
    expect(w.bridgeStarted()).toBe(false);
    expect(w.notices).toEqual([]);
  }, 30000);
});

describe.skipIf(process.platform === "win32")("Sessions of a Paseo harness with a direct start", () => {
  test("Direct-start list: no bridge for the list, session/list without _meta.paseo, the direct and the moved session listed; the moved one opens through Paseo", async () => {
    const w = movedWorld({ session: { kind: "list" } });
    await w.switcher.connect();
    expect(w.bridgeStarted()).toBe(false);
    const page = await w.switcher.listPage({ cwd: w.repo });
    const lists = w.direct().filter((r) => r.method === "session/list");
    expect(lists).toHaveLength(1);
    expect(lists[0]!.params?.["_meta"]).toBeUndefined();
    expect(lists[0]!.params?.["cwd"]).toBe(w.repo);
    const rows = mergeSessions(page.sessions, w.switcher.records(), w.switcher.currentAgent(), w.repo);
    // The direct session and the Paseo session; the direct one it was moved from is never offered.
    expect(rows.map((r) => r.sessionId)).toEqual(["paseo-p", "s-direct"]);
    expect(w.bridgeStarted()).toBe(false);
    expect(await w.switcher.choose(rows[0]!)).toBeNull();
    expect(w.switcher.current()!.launch.transport).toBe("paseo");
    expect(w.switcher.current()!.controller.getSession().id).toBe("paseo-p");
    expect(w.bridge().find((r) => r.method === "session/load")?.params?.["sessionId"]).toBe("paseo-p");
  }, 30000);
});

describe.skipIf(process.platform === "win32")("Latest session with a direct-start entry", () => {
  test("Moved session is the latest: acp-tui fake -c starts the bridge and opens the moved session through Paseo", async () => {
    const w = movedWorld({ session: { kind: "continue" } });
    await w.switcher.prepare();
    await w.switcher.start();
    // The direct harness was asked for its list, without the provider filter.
    const lists = w.direct().filter((r) => r.method === "session/list");
    expect(lists.length).toBeGreaterThan(0);
    expect(lists[0]!.params?.["_meta"]).toBeUndefined();
    expect(w.switcher.current()!.launch.transport).toBe("paseo");
    expect(w.switcher.current()!.controller.getSession().id).toBe("paseo-p");
    expect(w.bridge().find((r) => r.method === "session/load")?.params?.["sessionId"]).toBe("paseo-p");
    expect(w.direct().some((r) => r.method === "session/load")).toBe(false);
  }, 30000);

  test("Moved session with Paseo stopped: the Paseo is not running card offers try again and cancel only, even with a fallback", async () => {
    const w = movedWorld({ session: { kind: "continue" }, bridge: ["--paseo-daemon", "down"], fallback: true });
    await w.switcher.prepare();
    const failure = await rejectionOf(w.switcher.start());
    expect(failure).toBeInstanceOf(SessionOpenFailure);
    expect(w.cards).toHaveLength(1);
    // `direct` false: no `run fake directly`, so the card's options are `try again` and `cancel`.
    expect(w.cards[0]).toMatchObject({ harness: "fake", direct: false });
    expect(w.direct().some((r) => r.method === "session/load" || r.method === "session/new")).toBe(false);
  }, 30000);
});

describe.skipIf(process.platform === "win32")("Move this session to Paseo from a direct-start entry", () => {
  test("Moved from a direct-start entry: the new session is imported and reopened through the bridge, and the index records it with transport paseo", async () => {
    const w = world();
    await w.switcher.start();
    await answerOnePrompt(w);
    const direct = w.switcher.current()!.controller;
    const id = direct.getSession().id!;
    expect(w.bridgeStarted()).toBe(false);
    expect(await w.switcher.moveToPaseo(async () => "move")).toBe("moved");
    expect(w.bridge().find((r) => r.method === "_paseo/import")?.params).toEqual({ provider: "fake2", sessionId: id, cwd: w.repo, newWorkspace: true });
    const now = w.switcher.current()!;
    expect(now.launch.transport).toBe("paseo");
    const moved = now.controller.getSession().id!;
    expect(moved).toStartWith("paseo-imported-");
    expect(now.controller).not.toBe(direct);
    const records = w.index.list({ agent: "fake" });
    expect(records.find((r) => r.sessionId === moved)?.transport).toBe("paseo");
    expect(records.find((r) => r.sessionId === id)?.movedTo).toBe(moved);
  }, 30000);

  test("Bridge missing at the move: the notice names paseo-acp-bridge as not found on the PATH, and the harness is still running with its session", async () => {
    const w = world({ bridge: "missing" });
    await w.switcher.start();
    await answerOnePrompt(w);
    const before = w.switcher.current()!;
    const id = before.controller.getSession().id!;
    expect(await w.switcher.moveToPaseo(async () => "move")).toBe("refused");
    expect(w.notices.join("\n")).toContain("paseo-acp-bridge was not found on the PATH");
    expect(w.notices.join("\n")).toContain("the session was not moved");
    const after = w.switcher.current()!;
    expect(after).toBe(before);
    expect(after.controller.getSession().id).toBe(id);
    expect(after.controller.getSession().connection).not.toBe("disconnected");
    expect(w.direct().some((r) => r.method === "session/close" || r.method === "session/cancel")).toBe(false);
    expect(w.index.list({ agent: "fake" }).find((r) => r.sessionId === id)?.movedTo).toBeUndefined();
  }, 30000);
});

describe.skipIf(process.platform === "win32")("An entry with paseo_start never", () => {
  test("Start never behaves as no provider: with Paseo down and a fallback, a new session starts direct with no card, no bridge and no notice, and the move is refused", async () => {
    const w = world({ start: "never", fallback: true, bridge: ["--paseo-daemon", "down"] });
    expect(w.launch.transport).toBe("direct");
    expect(w.launch.paseoProvider).toBeUndefined();
    expect(w.launch.paseoRun).toBeUndefined();
    expect(w.launch.fallback).toBeUndefined();
    await w.switcher.start();
    await answerOnePrompt(w);
    const id = w.switcher.current()!.controller.getSession().id!;
    expect(w.cards).toEqual([]);
    expect(w.notices).toEqual([]);
    expect(w.switcher.current()!.launch.transportNotices).toBeUndefined();
    expect(w.index.list({ agent: "fake" }).find((r) => r.sessionId === id)?.transport).toBe("direct");
    // `/new` is direct too.
    expect(await w.switcher.choose({ kind: "new", agent: "fake", current: true })).toBeNull();
    expect(w.switcher.current()!.launch.transport).toBe("direct");
    await answerOnePrompt(w);
    // No move offered: the move is refused before anything is asked or started.
    let asked = false;
    expect(
      await w.switcher.moveToPaseo(async () => {
        asked = true;
        return "move";
      }),
    ).toBe("refused");
    expect(asked).toBe(false);
    expect(w.notices).toEqual([MOVE_NEVER]);
    expect(w.bridgeStarted()).toBe(false);
  }, 30000);

  test("Start never: a session recorded through Paseo still reopens through the bridge with -c", async () => {
    const w = world({ start: "never", session: { kind: "continue" }, bridgeSessions: [], records: movedRecords });
    writeFileSync(join(w.dir, "direct-store.json"), JSON.stringify({ sessions: directStored(w.repo) }));
    writeFileSync(join(w.dir, "bridge-store.json"), JSON.stringify({ sessions: bridgeStored(w.repo) }));
    await w.switcher.prepare();
    await w.switcher.start();
    expect(w.switcher.current()!.launch.transport).toBe("paseo");
    expect(w.switcher.current()!.controller.getSession().id).toBe("paseo-p");
  }, 30000);
});
