// fake-agent's steering options (`--steering`, `--steer-outcome`, `--steer-delay`): `_session/steering`
// answered as claude-agent-acp 0.94.0 and codex-acp 2.13.0 answer it, for acp-tui's queue and steer tests.
// Each test waits on an outcome (an update seen, an answer); none waits on a quiet pipe.
import { afterEach, describe, expect, test } from "bun:test";
import type { RequestError, SessionUpdate } from "@agentclientprotocol/sdk";
import { parseArgs } from "../src/cli.ts";
import { makeTempDir, readLog, recordingClient, rejectionOf, spawnFakeAgent, type FakeAgentHandle } from "./helpers.ts";

const handles: FakeAgentHandle[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.stop();
});

const OPT_IN = { steering: { idleBehavior: "promptRequired" } };

async function start(args: readonly string[], scenario = "slow-turn", delayScale = 1) {
  const logPath = `${makeTempDir()}/log.jsonl`;
  const { client, updates } = recordingClient();
  const handle = spawnFakeAgent({ scenario, delayScale, logPath, args, client });
  handles.push(handle);
  const init = await handle.conn.initialize({ protocolVersion: 1, clientCapabilities: {} });
  const { sessionId } = await handle.conn.newSession({ cwd: process.cwd(), mcpServers: [] });
  const steer = (text: string, meta: unknown = OPT_IN) =>
    handle.conn.extMethod("_session/steering", { sessionId, prompt: [{ type: "text", text }], ...(meta === null ? {} : { _meta: meta }) });
  const waitFor = async (predicate: () => boolean, what: string) => {
    const until = Date.now() + 10_000;
    while (!predicate()) {
      if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  return { handle, init, sessionId, updates, logPath, steer, waitFor };
}

const texts = (updates: SessionUpdate[]) =>
  updates.flatMap((update) => (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text" ? [update.content.text] : []));

describe("fake-agent steering options", () => {
  test("parsed: --steering, --steer-outcome and --steer-delay; the latter two need --steering; outcomes checked", () => {
    expect(parseArgs([], {})).toMatchObject({ steering: false, steerOutcome: "injected", steerDelayMs: 0 });
    expect(parseArgs(["--steering", "--steer-outcome", "failed", "--steer-delay", "250"], {})).toMatchObject({ steering: true, steerOutcome: "failed", steerDelayMs: 250 });
    expect(() => parseArgs(["--steer-outcome", "failed"], {})).toThrow("--steer-outcome needs --steering");
    expect(() => parseArgs(["--steering", "--steer-outcome", "maybe"], {})).toThrow("--steer-outcome must be one of");
    expect(() => parseArgs(["--paseo-refuse-prompts", "1"], {})).toThrow("--paseo-refuse-prompts needs --scenario paseo");
    expect(parseArgs(["--scenario", "paseo", "--paseo-refuse-prompts", "2"], {}).paseo.refusePrompts).toBe(2);
  });

  test("without --steering: no _meta.steering in initialize, and _session/steering answers -32601", async () => {
    const run = await start([]);
    expect((run.init as { _meta?: unknown })._meta).toBeUndefined();
    const error = (await rejectionOf(run.steer("x"))) as RequestError;
    expect(error.code).toBe(-32601);
  });

  test("--steering advertises top-level _meta.steering.supported true", async () => {
    const run = await start(["--steering"]);
    expect((run.init as { _meta?: unknown })._meta).toEqual({ steering: { supported: true } });
    expect((run.init.agentCapabilities as { _meta?: unknown } | undefined)?._meta).toBeUndefined();
  });

  test("injected: the turn's next agent message quotes the steer, and the turn ends end_turn after it", async () => {
    const run = await start(["--steering"]);
    const turn = run.handle.conn.prompt({ sessionId: run.sessionId, prompt: [{ type: "text", text: "go" }] });
    await run.waitFor(() => run.updates.some((update) => update.sessionUpdate === "tool_call"), "the first tool call");
    expect(await run.steer("use the pool")).toEqual({ outcome: "injected" });
    expect((await turn).stopReason).toBe("end_turn");
    const said = texts(run.updates);
    expect(said.at(-1)).toBe("steered: use the pool\n");
    // The scenario's own end never went out.
    expect(said).not.toContain("Both files read.\n");
    const logged = readLog(run.logPath).filter((entry) => entry.method === "_session/steering").map(({ method, params }) => ({ method, params }));
    expect(logged).toEqual([{ method: "_session/steering", params: { sessionId: run.sessionId, promptBlockCount: 1, idleBehavior: "promptRequired" } }]);
  });

  test("message IDs are unique across a session's turns, for slow-turn and for a steered turn", async () => {
    const run = await start(["--steering"], "slow-turn", 0.01);
    const ids = () =>
      run.updates.flatMap((update) => (update.sessionUpdate === "agent_message_chunk" && update.messageId ? [update.messageId] : []));
    const prompt = () => run.handle.conn.prompt({ sessionId: run.sessionId, prompt: [{ type: "text", text: "go" }] });
    await prompt();
    await prompt();
    const plain = ids();
    expect(plain.length).toBe(4);
    expect(new Set(plain).size).toBe(4);
    // Two steered turns after them.
    for (let round = 0; round < 2; round += 1) {
      const turn = prompt();
      await run.waitFor(() => run.updates.some((update) => update.sessionUpdate === "tool_call_update") && ids().length > 4 + round * 2, "a message");
      await run.steer("now");
      await turn;
    }
    const all = ids();
    expect(new Set(all).size).toBe(all.length);
    expect(all.filter((id) => id.startsWith("steered-")).length).toBe(2);
  });

  test("with no turn running: promptRequired with the opt-in whatever the option, startedNewTurn without it", async () => {
    const run = await start(["--steering", "--steer-outcome", "failed"]);
    expect(await run.steer("late")).toEqual({ outcome: "promptRequired", reason: "noRunningTurn" });
    expect(await run.steer("late", null)).toEqual({ outcome: "startedNewTurn" });
  });

  test("an idleBehavior other than promptRequired is invalid params", async () => {
    const run = await start(["--steering"]);
    const error = (await rejectionOf(run.steer("x", { steering: { idleBehavior: "startTurn" } }))) as RequestError;
    expect(error.code).toBe(-32602);
  });

  for (const [outcome, expected] of [
    ["promptRequired", { outcome: "promptRequired", reason: "noRunningTurn" }],
    ["failed", { outcome: "failed", reason: "fake-agent could not steer this turn" }],
    ["startedNewTurn", { outcome: "startedNewTurn" }],
  ] as const) {
    test(`--steer-outcome ${outcome} during a turn`, async () => {
      const run = await start(["--steering", "--steer-outcome", outcome]);
      const turn = run.handle.conn.prompt({ sessionId: run.sessionId, prompt: [{ type: "text", text: "go" }] });
      await run.waitFor(() => run.updates.some((update) => update.sessionUpdate === "tool_call"), "the first tool call");
      expect(await run.steer("x")).toEqual(expected);
      // The turn is not touched: it runs to its own end.
      expect((await turn).stopReason).toBe("end_turn");
      expect(texts(run.updates)).toContain("Both files read.\n");
    });
  }

  test("--steer-outcome error answers a JSON-RPC error; unserved answers -32601 though advertised", async () => {
    for (const [outcome, code] of [["error", -32603], ["unserved", -32601]] as const) {
      const run = await start(["--steering", "--steer-outcome", outcome]);
      expect((run.init as { _meta?: unknown })._meta).toEqual({ steering: { supported: true } });
      const turn = run.handle.conn.prompt({ sessionId: run.sessionId, prompt: [{ type: "text", text: "go" }] });
      await run.waitFor(() => run.updates.some((update) => update.sessionUpdate === "tool_call"), "the first tool call");
      const error = (await rejectionOf(run.steer("x"))) as RequestError;
      expect(error.code).toBe(code);
      run.handle.conn.cancel({ sessionId: run.sessionId });
      await turn;
    }
  });

  test("--steer-delay decides after the delay: a turn that ended meanwhile answers promptRequired", async () => {
    // slow-turn at scale 0 ends at once; the steer is held 1.5 s and finds no turn.
    const run = await start(["--steering", "--steer-delay", "1500"], "slow-turn", 0);
    const turn = run.handle.conn.prompt({ sessionId: run.sessionId, prompt: [{ type: "text", text: "go" }] });
    const answer = run.steer("too late");
    expect((await turn).stopReason).toBe("end_turn");
    expect(await answer).toEqual({ outcome: "promptRequired", reason: "noRunningTurn" });
  });

  test("--paseo-refuse-prompts 1: the next prompt is refused with turn_running, the one after is answered", async () => {
    const run = await start(["--paseo-refuse-prompts", "1"], "paseo", 0);
    const error = (await rejectionOf(run.handle.conn.prompt({ sessionId: run.sessionId, prompt: [{ type: "text", text: "hello" }] }))) as RequestError;
    expect(error.message).toBe("A turn is already running; wait for it to end or cancel it");
    expect((error.data as { paseo?: { error?: unknown } }).paseo?.error).toBe("turn_running");
    expect((await run.handle.conn.prompt({ sessionId: run.sessionId, prompt: [{ type: "text", text: "hello" }] })).stopReason).toBe("end_turn");
  });

  test("--paseo-refuse-from 2: the first prompt is answered, the second refused with turn_running, the third answered", async () => {
    expect(parseArgs(["--scenario", "paseo", "--paseo-refuse-prompts", "1", "--paseo-refuse-from", "2", "--paseo-foreign-gap", "500"], {}).paseo).toMatchObject({ refusePrompts: 1, refuseFrom: 2, foreignGapMs: 500 });
    const run = await start(["--paseo-refuse-prompts", "1", "--paseo-refuse-from", "2"], "paseo", 0);
    const prompt = () => run.handle.conn.prompt({ sessionId: run.sessionId, prompt: [{ type: "text", text: "hello" }] });
    expect((await prompt()).stopReason).toBe("end_turn");
    const error = (await rejectionOf(prompt())) as RequestError;
    expect((error.data as { paseo?: { error?: unknown } }).paseo?.error).toBe("turn_running");
    expect((await prompt()).stopReason).toBe("end_turn");
  });

  test("--paseo-foreign-gap: the foreign turn's tool call stays in progress for the gap before the turn completes", async () => {
    const run = await start(["--paseo-foreign-gap", "1500"], "paseo", 0);
    await run.handle.conn.prompt({ sessionId: run.sessionId, prompt: [{ type: "text", text: "foreign" }] });
    await run.waitFor(() => run.updates.some((u) => u.sessionUpdate === "tool_call"), "the foreign tool call");
    const started = Date.now();
    await run.waitFor(() => run.updates.some((u) => u.sessionUpdate === "tool_call_update"), "the tool call's end");
    expect(Date.now() - started).toBeGreaterThan(1000);
  });
});
