// Steering on the controller and the connection (spec tui-agent-session "Steering capability read
// from initialize", "Steering request", "Steering outcomes" and "Steering decisions logged"), against
// fake-agent's --steering options; and what a sent prompt reports when it ends (`onSettled`), which
// the queue paces and pauses by. Waits end on outcomes (an item, an answer, a log entry).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Item, Session } from "acp-model";
import { OrderedQueue, steeringSupported } from "../../src/agent/connection.ts";
import type { DebugLogger } from "../../src/log.ts";
import { startSession, type PromptSettlement, type ResourceLinkBlock, type SessionController, type SteerOutcome } from "../../src/session/controller.ts";
import { fakeAgentCommand } from "./fake-agent-command.ts";
import { waitFor } from "./wait-for.ts";

const controllers: SessionController[] = [];
afterEach(async () => {
  for (const controller of controllers.splice(0)) await controller.detach();
});

function tmpDir(): string {
  return mkdtempSync(join(tmpdir(), "acp-tui-steering-"));
}

interface Run {
  readonly controller: SessionController;
  readonly events: Record<string, unknown>[];
  readonly agentLog: () => { method: string; params: Record<string, unknown> }[];
}

async function start(scenario: string, args: readonly string[], options: { readonly delayScale?: number; readonly steerTimeoutMs?: number } = {}): Promise<Run> {
  const dir = tmpDir();
  const logPath = join(dir, "agent.jsonl");
  const events: Record<string, unknown>[] = [];
  const logger = { enabled: true, log: (entry) => void events.push(entry as Record<string, unknown>) } satisfies DebugLogger;
  const command = [...fakeAgentCommand({ scenario, logPath, delayScale: options.delayScale ?? 1 }), ...args];
  const controller = await startSession({ command, cwd: dir, logger, ...(options.steerTimeoutMs !== undefined ? { steerTimeoutMs: options.steerTimeoutMs } : {}) });
  controllers.push(controller);
  const agentLog = () =>
    readFileSync(logPath, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> });
  return { controller, events, agentLog };
}

const items = (session: Session): Item[] => session.order.map((id) => session.items.get(id)!);
const hasTool = (session: Session) => items(session).some((item) => item.kind === "tool_call");
const link: ResourceLinkBlock = { type: "resource_link", uri: "file:///src/Pool.php", name: "Pool.php" };

async function steerDuringTurn(run: Run, text = "use the pool", links: readonly ResourceLinkBlock[] = []): Promise<SteerOutcome> {
  expect(run.controller.prompt("go")).toEqual({ accepted: true });
  await waitFor(run.controller, hasTool);
  return run.controller.steer(text, links);
}

describe("steering capability read from initialize", () => {
  test("only a top-level _meta.steering.supported of exactly true", () => {
    expect(steeringSupported({ _meta: { steering: { supported: true } } })).toBe(true);
    expect(steeringSupported({})).toBe(false);
    expect(steeringSupported({ _meta: null })).toBe(false);
    expect(steeringSupported({ _meta: { steering: "yes" } })).toBe(false);
    expect(steeringSupported({ _meta: { steering: { supported: "true" } } })).toBe(false);
    expect(steeringSupported({ _meta: { other: 1 }, agentCapabilities: { _meta: { steering: { supported: true } } } } as never)).toBe(false);
  });

  test("the controller reads it, and initialize_response logs the _meta keys and the decision", async () => {
    const steering = await start("slow-turn", ["--steering"]);
    expect(steering.controller.steering).toBe(true);
    expect(steering.events.find((entry) => entry.event === "initialize_response")).toMatchObject({ metaKeys: ["steering"], steering: true });
    const plain = await start("slow-turn", []);
    expect(plain.controller.steering).toBe(false);
    expect(plain.events.find((entry) => entry.event === "initialize_response")).toMatchObject({ metaKeys: [], steering: false });
  });
});

describe("a steer's answer in wire order", () => {
  test("an expected response takes a slot: work with it runs after the update before it and before the update after it", async () => {
    const queue = new OrderedQueue(() => true);
    const ran: string[] = [];
    queue.expectResponse(7, "response:_session/steering");
    queue.stamp({ method: "session/update", params: {} });
    queue.stamp({ id: 7, result: { outcome: "injected" } });
    queue.stamp({ method: "session/update", params: {} });
    // An unexpected response takes no slot.
    queue.stamp({ id: 8, result: {} });
    const after = queue.push(queue.claim("session/update"), () => void ran.push("update before"));
    // The later update's handler is entered before the answer's work is queued, as the SDK may do.
    const later = queue.push(queue.claim("session/update"), () => void ran.push("update after"));
    const answer = queue.push(queue.claim("response:_session/steering"), () => void ran.push("steer answer"));
    await Promise.all([after, later, answer]);
    expect(ran).toEqual(["update before", "steer answer", "update after"]);
  });
});

describe("steering request and outcomes", () => {
  test("injected: the steered message joins the running turn, before the steered work; one turn-end; params and opt-in", async () => {
    const run = await start("slow-turn", ["--steering"]);
    expect(await steerDuringTurn(run, "use the pool", [link])).toEqual({ outcome: "injected" });
    const ended = await waitFor(run.controller, (session) => session.state === "idle");
    const shown = items(ended).map((item) => [item.kind, (item as { text?: string }).text ?? null, (item as { steered?: boolean }).steered ?? false]);
    const steeredAt = shown.findIndex(([kind, , steered]) => kind === "user_message" && steered === true);
    expect(shown[steeredAt]?.[1]).toBe("use the pool");
    expect(shown.findIndex(([kind, text]) => kind === "agent_message" && text === "steered: use the pool\n")).toBe(steeredAt + 1);
    expect(items(ended).filter((item) => item.kind === "marker" && item.markerKind === "turn_end")).toHaveLength(1);
    const sent = run.agentLog().filter((entry) => entry.method === "_session/steering");
    expect(sent.map((entry) => entry.params)).toEqual([{ sessionId: ended.id, promptBlockCount: 2, idleBehavior: "promptRequired" }]);
    expect(run.agentLog().filter((entry) => entry.method === "session/prompt")).toHaveLength(1);
  });

  test("promptRequired comes back to the caller; the controller sends no session/prompt", async () => {
    const run = await start("slow-turn", ["--steering", "--steer-outcome", "promptRequired"]);
    expect(await steerDuringTurn(run)).toEqual({ outcome: "promptRequired" });
    await waitFor(run.controller, (session) => session.state === "idle");
    expect(run.agentLog().filter((entry) => entry.method === "session/prompt")).toHaveLength(1);
    expect(items(run.controller.getSession()).some((item) => item.kind === "user_message" && item.steered === true)).toBe(false);
  });

  for (const [outcome, reason] of [
    ["failed", "fake-agent could not steer this turn"],
    ["startedNewTurn", "the harness started a turn of its own"],
    ["unserved", "the harness does not serve steering"],
  ] as const) {
    test(`${outcome}: not steered, with the reason, and nothing in the conversation`, async () => {
      const run = await start("slow-turn", ["--steering", "--steer-outcome", outcome]);
      expect(await steerDuringTurn(run)).toEqual({ outcome: "not_steered", reason });
      expect(items(run.controller.getSession()).filter((item) => item.kind === "user_message")).toHaveLength(1);
    });
  }

  test("a JSON-RPC error: not steered, the error's text as the reason, logged as steer_failed", async () => {
    const run = await start("slow-turn", ["--steering", "--steer-outcome", "error"]);
    const outcome = await steerDuringTurn(run);
    expect(outcome.outcome).toBe("not_steered");
    expect((outcome as { reason: string }).reason).toContain("Internal error");
    expect(run.events.find((entry) => entry.event === "steer_failed")).toMatchObject({ code: -32603 });
  });

  test("never sent without the capability", async () => {
    const run = await start("slow-turn", []);
    expect(await steerDuringTurn(run)).toEqual({ outcome: "refused", reason: "no_steering" });
    expect(run.agentLog().some((entry) => entry.method === "_session/steering")).toBe(false);
  });

  test("two steers in quick succession: the second is sent only after the first is answered", async () => {
    const run = await start("slow-turn", ["--steering", "--steer-outcome", "failed", "--steer-delay", "300"], { delayScale: 3 });
    run.controller.prompt("go");
    await waitFor(run.controller, hasTool);
    const first = run.controller.steer("one");
    const second = run.controller.steer("two");
    expect(run.controller.steersOutstanding()).toBe(2);
    await Promise.all([first, second]);
    expect(run.controller.steersOutstanding()).toBe(0);
    const order = run.agentLog()
      .map((entry) => entry.method)
      .filter((method) => method.startsWith("_session/steering"));
    expect(order).toEqual(["_session/steering", "_session/steering/response", "_session/steering", "_session/steering/response"]);
  });

  test("no answer within the bound: unanswered, and the late answer is only logged", async () => {
    const run = await start("slow-turn", ["--steering", "--steer-delay", "1500"], { delayScale: 5, steerTimeoutMs: 200 });
    expect(await steerDuringTurn(run)).toEqual({ outcome: "unanswered" });
    expect(run.events.some((entry) => entry.event === "steer_unanswered")).toBe(true);
    const deadline = Date.now() + 10_000;
    while (!run.events.some((entry) => entry.event === "steer_answered") && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(run.events.find((entry) => entry.event === "steer_answered")).toMatchObject({ outcome: "injected", late: true });
    // The harness took it, but acp-tui gave up on it: nothing is drawn.
    expect(items(run.controller.getSession()).some((item) => item.kind === "user_message" && item.steered === true)).toBe(false);
  });

  test("the debug log holds steer_sent and steer_answered, and no prompt text", async () => {
    const run = await start("slow-turn", ["--steering"]);
    await steerDuringTurn(run, "secret steer words");
    expect(run.events.find((entry) => entry.event === "steer_sent")).toMatchObject({ blocks: 1 });
    expect(run.events.find((entry) => entry.event === "steer_answered")).toMatchObject({ outcome: "injected" });
    expect(JSON.stringify(run.events)).not.toContain("secret steer words");
  });
});

describe("prompts while a turn runs, and how a prompt ends", () => {
  test("a second prompt while a turn runs is refused by the controller: one session/prompt only", async () => {
    const run = await start("slow-turn", ["--steering"]);
    expect(run.controller.prompt("go")).toEqual({ accepted: true });
    expect(run.controller.prompt("again")).toEqual({ accepted: false, reason: "turn_running" });
    await waitFor(run.controller, (session) => session.state === "idle", 10_000);
    expect(run.agentLog().filter((entry) => entry.method === "session/prompt")).toHaveLength(1);
  });

  test("onSettled: answered with its stop reason", async () => {
    const run = await start("slow-turn", [], { delayScale: 0 });
    const settled = await new Promise<PromptSettlement>((resolve) => run.controller.prompt("go", [], { onSettled: resolve }));
    expect(settled).toEqual({ kind: "answered", stopReason: "end_turn" });
  });

  test("onSettled: the bridge's turn_running refusal names its kind", async () => {
    const run = await start("paseo", ["--paseo-refuse-prompts", "1"], { delayScale: 0 });
    const settled = await new Promise<PromptSettlement>((resolve) => run.controller.prompt("hello", [], { onSettled: resolve }));
    expect(settled).toMatchObject({ kind: "error", paseo: "turn_running" });
  });
});
