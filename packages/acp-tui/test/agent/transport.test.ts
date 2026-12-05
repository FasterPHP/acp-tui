// spec tui-paseo "Paseo transport for a configured harness", "Bridge not installed", "Explicit
// direct fallback" and "Transport recorded with the session", without a process: what
// `entryRun` and `resolveLaunch` choose to run for an entry with `paseo_provider`, and the direct
// fallback as a function (the "Paseo is not running" card's `run <name> directly` uses it too).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildAgentCatalogue } from "../../src/agent/catalogue.ts";
import { launchArgv, movedSessionNotice, resolveLaunch } from "../../src/agent/resolve.ts";
import { directFallback, directFallbackNotice, entryRun, listMetaFor, MOVE_TO_PASEO_NOTICE, transportNoticeToken, PaseoBridgeMissingError, PaseoProviderGoneError } from "../../src/agent/transport.ts";
import { openSessionIndex } from "../../src/session/session-index.ts";

const present = () => true;
const absent = () => false;

function catalogue(servers: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return buildAgentCatalogue(JSON.stringify({ agent_servers: servers, ...extra }), "/config/acp-tui/config.jsonc");
}

const CLAUDE = { command: "claude-agent-acp", args: ["--x"], env: { A: "1" }, startup_timeout_seconds: 120, additional_directory_args: ["--dir", "{dir}"], paseo_provider: "claude" };

describe("entryRun", () => {
  test("an entry without paseo_provider runs its own command, directly", () => {
    const c = catalogue({ fake: { command: "fake", args: ["a"] } });
    const run = entryRun(c.agents.get("fake")!, c, { exists: absent });
    expect([run.command, ...run.args]).toEqual(["fake", "a"]);
    expect(run.transport).toBe("direct");
    expect(run.paseoProvider).toBeUndefined();
  });

  test("Claude through Paseo: the bridge with paseo.args and --provider, the entry's env and timeout kept, no directory template, no install hint", () => {
    const c = catalogue({ claude: CLAUDE }, { paseo: { command: ["paseo-acp-bridge", "--lead"], args: ["--home", "/h"] } });
    const run = entryRun(c.agents.get("claude")!, c, { exists: present });
    expect([run.command, ...run.args]).toEqual(["paseo-acp-bridge", "--lead", "--home", "/h", "--provider", "claude"]);
    expect(run.transport).toBe("paseo");
    expect(run.env).toEqual({ A: "1" });
    expect(run.startupTimeoutSeconds).toBe(120);
    expect(run.additionalDirectoryArgs).toBeUndefined();
    expect(run.installHint).toBeUndefined();
    expect(run.directRun).toMatchObject({ command: "claude-agent-acp", args: ["--x"], additionalDirectoryArgs: ["--dir", "{dir}"] });
  });

  test("the default paseo.command is paseo-acp-bridge with no arguments", () => {
    const c = catalogue({ claude: CLAUDE });
    const run = entryRun(c.agents.get("claude")!, c, { exists: present });
    expect([run.command, ...run.args]).toEqual(["paseo-acp-bridge", "--provider", "claude"]);
  });

  test("the bridge is looked up with the entry's env over acp-tui's own", () => {
    const c = catalogue({ claude: { ...CLAUDE, env: { PATH: "/only/here" } } });
    const seen: (string | undefined)[] = [];
    entryRun(c.agents.get("claude")!, c, { env: { PATH: "/usr/bin" }, exists: (_p, env) => (seen.push(env["PATH"]), true) });
    expect(seen).toEqual(["/only/here"]);
  });

  test("Missing bridge: an error naming the harness, the provider and the program", () => {
    const c = catalogue({ claude: CLAUDE });
    expect(() => entryRun(c.agents.get("claude")!, c, { exists: absent })).toThrow(new PaseoBridgeMissingError("claude", "claude", "paseo-acp-bridge"));
    expect(new PaseoBridgeMissingError("claude", "claude", "paseo-acp-bridge").message).toBe("harness 'claude' runs through Paseo (paseo_provider 'claude'), but paseo-acp-bridge was not found on the PATH");
  });

  test("Fallback when the bridge is missing: the entry's own command, with the notice", () => {
    const c = catalogue({ fake: { command: "fake", args: ["a"], paseo_provider: "fake2", paseo_fallback: "direct" } });
    const run = entryRun(c.agents.get("fake")!, c, { exists: absent });
    expect([run.command, ...run.args]).toEqual(["fake", "a"]);
    expect(run.transport).toBe("direct");
    expect(run.transportNotices).toEqual(["running fake directly: this session is not in Paseo"]);
  });

  test("Older direct session: recorded as direct, it runs directly with a notice naming move to Paseo, even with the bridge present", () => {
    const c = catalogue({ fake: { command: "fake", args: [], paseo_provider: "fake2" } });
    const run = entryRun(c.agents.get("fake")!, c, { recorded: "direct", exists: present });
    expect(run.command).toBe("fake");
    expect(run.transport).toBe("direct");
    expect(run.transportNotices).toEqual([MOVE_TO_PASEO_NOTICE]);
    expect(MOVE_TO_PASEO_NOTICE).toContain("move to Paseo");
  });

  test("a session recorded through Paseo is never opened directly: the missing bridge is the error even with a fallback", () => {
    const c = catalogue({ fake: { command: "fake", args: [], paseo_provider: "fake2", paseo_fallback: "direct" } });
    expect(() => entryRun(c.agents.get("fake")!, c, { recorded: "paseo", exists: absent })).toThrow(PaseoBridgeMissingError);
  });

  test("a session recorded through Paseo whose entry has lost paseo_provider says so", () => {
    const c = catalogue({ fake: { command: "fake", args: [] } });
    expect(() => entryRun(c.agents.get("fake")!, c, { recorded: "paseo", sessionId: "s-1", exists: present })).toThrow(new PaseoProviderGoneError("s-1", "fake"));
  });

  test("directFallback switches a Paseo launch to the entry's own command with the notice; null without a direct run", () => {
    const c = catalogue({ claude: { ...CLAUDE, paseo_fallback: "direct" } });
    const run = { agentName: "claude", ...entryRun(c.agents.get("claude")!, c, { exists: present }) };
    const direct = directFallback(run)!;
    expect([direct.command, ...direct.args]).toEqual(["claude-agent-acp", "--x"]);
    expect(direct.transport).toBe("direct");
    expect(direct.additionalDirectoryArgs).toEqual(["--dir", "{dir}"]);
    expect(direct.env).toEqual({ A: "1" });
    expect(direct.transportNotices).toEqual(["running claude directly: this session is not in Paseo"]);
    expect(directFallback({ agentName: "x", command: "x", args: [] })).toBeNull();
  });

  test("listMetaFor: the provider for a Paseo run only", () => {
    expect(listMetaFor({ transport: "paseo", paseoProvider: "fake2" })).toEqual({ paseo: { provider: "fake2" } });
    expect(listMetaFor({ transport: "direct", paseoProvider: "fake2" })).toBeUndefined();
    expect(listMetaFor({})).toBeUndefined();
  });
});

describe("entryRun with paseo_start", () => {
  /** An `exists` that fails the test if the bridge is looked up at all. */
  const neverLooked = () => {
    throw new Error("the bridge was looked up");
  };
  const DIRECT_START = { command: "fake", args: ["a"], paseo_provider: "fake2", paseo_start: "on_move" };

  test("Start always: the bridge is started exactly as without paseo_start", () => {
    const c = catalogue({ claude: { ...CLAUDE, paseo_start: "always" } });
    const without = catalogue({ claude: CLAUDE });
    const run = entryRun(c.agents.get("claude")!, c, { exists: present });
    expect(run).toEqual(entryRun(without.agents.get("claude")!, without, { exists: present }));
    expect([run.command, ...run.args]).toEqual(["paseo-acp-bridge", "--provider", "claude"]);
    expect(run.transport).toBe("paseo");
  });

  test("Absent start means always: an entry with paseo_provider and no paseo_start starts through the bridge", () => {
    const c = catalogue({ claude: CLAUDE });
    expect(c.agents.get("claude")!.paseoStart).toBeUndefined();
    const run = entryRun(c.agents.get("claude")!, c, { exists: present });
    expect(run.transport).toBe("paseo");
    expect(() => entryRun(c.agents.get("claude")!, c, { exists: absent })).toThrow(PaseoBridgeMissingError);
  });

  test("Start on move, new session, bridge not installed: the entry's own command, no notice, no bridge lookup, and the bridge's run kept for the move", () => {
    const c = catalogue({ fake: DIRECT_START });
    const run = entryRun(c.agents.get("fake")!, c, { exists: neverLooked });
    expect([run.command, ...run.args]).toEqual(["fake", "a"]);
    expect(run.transport).toBe("direct");
    expect(run.transportNotices).toBeUndefined();
    expect(run.paseoProvider).toBe("fake2");
    expect(run.paseoRun).toEqual({ command: "paseo-acp-bridge", args: ["--provider", "fake2"] });
    expect(listMetaFor(run)).toBeUndefined();
    // With a fallback too: still no lookup and no notice.
    const withFallback = catalogue({ fake: { ...DIRECT_START, paseo_fallback: "direct" } });
    const again = entryRun(withFallback.agents.get("fake")!, withFallback, { exists: neverLooked });
    expect(again.transport).toBe("direct");
    expect(again.transportNotices).toBeUndefined();
  });

  test("Direct session of a direct-start entry: recorded as direct, it runs directly with no notice naming move to Paseo", () => {
    const c = catalogue({ fake: DIRECT_START });
    const run = entryRun(c.agents.get("fake")!, c, { recorded: "direct", exists: neverLooked });
    expect(run.command).toBe("fake");
    expect(run.transport).toBe("direct");
    expect(run.transportNotices).toBeUndefined();
    // A record without a transport (indexed) is direct too.
    expect(entryRun(c.agents.get("fake")!, c, { indexed: true, exists: neverLooked }).transportNotices).toBeUndefined();
  });

  test("a session of a direct-start entry recorded through Paseo opens through the bridge, and a missing bridge is the error even with a fallback", () => {
    const c = catalogue({ fake: { ...DIRECT_START, paseo_fallback: "direct" } });
    const run = entryRun(c.agents.get("fake")!, c, { recorded: "paseo", exists: present });
    expect([run.command, ...run.args]).toEqual(["paseo-acp-bridge", "--provider", "fake2"]);
    expect(run.transport).toBe("paseo");
    expect(() => entryRun(c.agents.get("fake")!, c, { recorded: "paseo", exists: absent })).toThrow(PaseoBridgeMissingError);
  });

  test("the move asks for the Paseo run whatever paseo_start says: the bridge when found, the missing-bridge error when not", () => {
    const c = catalogue({ fake: DIRECT_START });
    const run = entryRun(c.agents.get("fake")!, c, { start: "paseo", exists: present });
    expect(run.transport).toBe("paseo");
    expect(() => entryRun(c.agents.get("fake")!, c, { start: "paseo", exists: absent })).toThrow(new PaseoBridgeMissingError("fake", "fake2", "paseo-acp-bridge"));
  });
});

describe("entryRun with paseo_start never", () => {
  const neverLooked = () => {
    throw new Error("the bridge was looked up");
  };
  const NEVER = { command: "fake", args: ["a"], paseo_provider: "fake2", paseo_start: "never", paseo_fallback: "direct" };

  test("Start never behaves as no provider: a new or direct session runs the entry's own command with nothing of Paseo", () => {
    const c = catalogue({ fake: NEVER });
    const plain = catalogue({ fake: { command: "fake", args: ["a"] } });
    const expected = entryRun(plain.agents.get("fake")!, plain, { exists: absent });
    for (const options of [{}, { recorded: "direct" as const }, { indexed: true }]) {
      const run = entryRun(c.agents.get("fake")!, c, { ...options, exists: neverLooked });
      expect(run).toEqual(expected);
      expect(run.transport).toBe("direct");
      expect(run.paseoProvider).toBeUndefined();
      expect(run.paseoRun).toBeUndefined();
      expect(run.directRun).toBeUndefined();
      expect(run.fallback).toBeUndefined();
      expect(run.transportNotices).toBeUndefined();
      expect(listMetaFor(run)).toBeUndefined();
      // Nothing to fall back to either: the card's `run <name> directly` has no direct run.
      expect(directFallback({ ...run, agentName: "fake" })).toBeNull();
    }
  });

  test("Start never: a session recorded through Paseo still reopens through the bridge", () => {
    const c = catalogue({ fake: NEVER });
    const run = entryRun(c.agents.get("fake")!, c, { recorded: "paseo", exists: present });
    expect([run.command, ...run.args]).toEqual(["paseo-acp-bridge", "--provider", "fake2"]);
    expect(run.transport).toBe("paseo");
    expect(() => entryRun(c.agents.get("fake")!, c, { recorded: "paseo", exists: absent })).toThrow(PaseoBridgeMissingError);
  });
});

describe("resolveLaunch with paseo_provider", () => {
  const cwd = realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-transport-")));
  const noDirs = () => ({ directories: [], projectDirectories: [], projectFile: null });
  const options = (agentName: string | null, session: { kind: "new" } | { kind: "resume"; id: string } = { kind: "new" }) => ({ agentName, agentCommand: null, directory: null, session } as never);

  test("the harness name stays the entry's and the command is the bridge", () => {
    const c = catalogue({ claude: CLAUDE });
    const launch = resolveLaunch(options("claude"), { cwd, catalogue: () => c, configDirectories: noDirs, programExists: present, index: () => openSessionIndex({ stateHome: cwd }) });
    expect(launch.agentName).toBe("claude");
    expect(launchArgv(launch)).toEqual(["paseo-acp-bridge", "--provider", "claude"]);
    expect(launch.transport).toBe("paseo");
  });

  test("--resume <id> of a direct record opens directly; of a paseo record through the bridge", () => {
    const home = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-transport-state-"));
    const index = openSessionIndex({ stateHome: home });
    index.record({ agent: "fake", sessionId: "old", directory: cwd });
    index.record({ agent: "fake", sessionId: "new", directory: cwd, transport: "paseo" });
    const c = catalogue({ fake: { command: "fake", args: [], paseo_provider: "fake2" } });
    const context = { cwd, catalogue: () => c, configDirectories: noDirs, programExists: present, index: () => openSessionIndex({ stateHome: home }) };
    const old = resolveLaunch(options(null, { kind: "resume", id: "old" }), context);
    expect(launchArgv(old)).toEqual(["fake"]);
    expect(old.transportNotices).toEqual([MOVE_TO_PASEO_NOTICE]);
    const named = resolveLaunch(options("fake", { kind: "resume", id: "old" }), context);
    expect(launchArgv(named)).toEqual(["fake"]);
    const viaPaseo = resolveLaunch(options(null, { kind: "resume", id: "new" }), context);
    expect(launchArgv(viaPaseo)).toEqual(["paseo-acp-bridge", "--provider", "fake2"]);
  });

  test("New session, bridge not installed: acp-tui fake with paseo_start on_move resolves the entry's own command with no notice and no bridge lookup", () => {
    const home = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-transport-state-"));
    const c = catalogue({ fake: { command: "fake", args: [], paseo_provider: "fake2", paseo_start: "on_move" } });
    const looked: string[] = [];
    const context = { cwd, catalogue: () => c, configDirectories: noDirs, programExists: (program: string) => (looked.push(program), false), index: () => openSessionIndex({ stateHome: home }) };
    const launch = resolveLaunch(options("fake"), context);
    expect(launchArgv(launch)).toEqual(["fake"]);
    expect(launch.transport).toBe("direct");
    expect(launch.transportNotices).toBeUndefined();
    expect(looked).toEqual([]);
  });

  test("Unindexed ID: acp-tui fake --resume <id> of an ID the index does not hold asks the entry's own command", () => {
    const home = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-transport-state-"));
    const c = catalogue({ fake: { command: "fake", args: [], paseo_provider: "fake2", paseo_start: "on_move" } });
    const looked: string[] = [];
    const context = { cwd, catalogue: () => c, configDirectories: noDirs, programExists: (program: string) => (looked.push(program), true), index: () => openSessionIndex({ stateHome: home }) };
    const launch = resolveLaunch(options("fake", { kind: "resume", id: "nowhere" }), context);
    expect(launchArgv(launch)).toEqual(["fake"]);
    expect(launch.transport).toBe("direct");
    expect(launch.indexed).toBeNull();
    expect(looked).toEqual([]);
  });

  test("Direct session of a direct-start entry: --resume <id> of a direct record reopens it with the entry's own command and no notice; a paseo record through the bridge", () => {
    const home = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-transport-state-"));
    const index = openSessionIndex({ stateHome: home });
    index.record({ agent: "fake", sessionId: "old", directory: cwd, transport: "direct" });
    index.record({ agent: "fake", sessionId: "moved", directory: cwd, transport: "paseo" });
    const c = catalogue({ fake: { command: "fake", args: [], paseo_provider: "fake2", paseo_start: "on_move" } });
    const context = { cwd, catalogue: () => c, configDirectories: noDirs, programExists: present, index: () => openSessionIndex({ stateHome: home }) };
    const old = resolveLaunch(options(null, { kind: "resume", id: "old" }), context);
    expect(launchArgv(old)).toEqual(["fake"]);
    expect(old.transportNotices).toBeUndefined();
    expect(resolveLaunch(options("fake", { kind: "resume", id: "old" }), context).transportNotices).toBeUndefined();
    const moved = resolveLaunch(options(null, { kind: "resume", id: "moved" }), context);
    expect(launchArgv(moved)).toEqual(["paseo-acp-bridge", "--provider", "fake2"]);
    expect(moved.transport).toBe("paseo");
  });
});

describe("Transport notice colours", () => {
  test("the move hint and a moved session's notice are muted; running directly in place of Paseo is a warning", () => {
    expect(transportNoticeToken(MOVE_TO_PASEO_NOTICE)).toBe("muted");
    expect(transportNoticeToken(movedSessionNotice("s-42", "paseo-imported-1"))).toBe("muted");
    expect(transportNoticeToken(directFallbackNotice("claude"))).toBe("warning");
  });
});
