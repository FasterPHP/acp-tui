// The "auggie-1-3" scenario: Auggie 1.3.1 on the wire, built from transcripts of the real one. It is
// `auggie-1` (1.2.2) with what 1.3 changed:
//
//   - `agentInfo` version 1.3.1, and a `thought_level` option (`Reasoning effort`) beside `model`.
//   - Auggie asks about indexing itself (`harness.indexingAsks`, `../indexing.ts`): after `session/new`
//     and `session/load`, for workspaces without a rule, a form with one question and four choices
//     (a permission request for a client without elicitation). A workspace that is then not indexed, by
//     an answer or a stored rule, still gets 1.2's line `Indexing disabled for current workspace ...`.
//   - Tool calls titled `Read README.md`, `Run seq 1 3` or `Edit notes.txt`, file calls with `locations`.
//   - A `usage_update` with the context used and the cost at the end of each turn.
//
// Unchanged from 1.2: `Yes` and `No` both `allow_once`, `end_turn` after a cancel, no `messageId`.
// Logged out, 1.3 answers `session/new` with -32000 (`--auth-required`).
import { RequestError } from "@agentclientprotocol/sdk";
import type { PromptResponse, SessionConfigOption, SessionUpdate, SetSessionConfigOptionRequest, SetSessionConfigOptionResponse } from "@agentclientprotocol/sdk";
import type { Scenario, ScenarioContext } from "../scenario.ts";
import { AUGGIE_1_DEFAULT_MODEL, AUGGIE_1_INFO, AUGGIE_1_MODELS, auggie1Scenario, auggieModelOption } from "./auggie-1.ts";

export const AUGGIE_1_3_INFO = { ...AUGGIE_1_INFO, version: "1.3.1" } as const;

const LEVELS = ["low", "default", "high"] as const;
const chosen = new Map<string, { model: string; level: string }>();
const choicesOf = (sessionId: string) => chosen.get(sessionId) ?? { model: AUGGIE_1_DEFAULT_MODEL, level: "default" };

function options(sessionId: string): SessionConfigOption[] {
  const { model, level } = choicesOf(sessionId);
  return [
    auggieModelOption(model),
    {
      type: "select",
      id: "thought_level",
      name: "Reasoning effort",
      category: "thought_level",
      currentValue: level,
      options: LEVELS.map((value) => ({ value, name: value === "default" ? "medium (default)" : value })),
    } as SessionConfigOption,
  ];
}

/** A tool call as 1.3 titles it, with `locations` for a file's. */
function titled(update: SessionUpdate): SessionUpdate {
  if (update.sessionUpdate !== "tool_call") return update;
  const input = (update.rawInput ?? {}) as { command?: string; path?: string };
  if (input.command !== undefined) return { ...update, title: `Run ${input.command}` };
  if (input.path !== undefined) return { ...update, title: `${update.kind === "read" ? "Read" : "Edit"} ${input.path}`, locations: [{ path: input.path }] };
  return update;
}

export const auggie13Scenario: Scenario = {
  ...auggie1Scenario,
  name: "auggie-1-3",
  harness: { sessions: true, indexing: true, indexingAsks: true },

  initialize(request) {
    return { ...auggie1Scenario.initialize!(request), agentInfo: { ...AUGGIE_1_3_INFO } };
  },

  newSession(_request, sessionId) {
    return { configOptions: options(sessionId) };
  },

  setConfigOption(request: SetSessionConfigOptionRequest): SetSessionConfigOptionResponse {
    const value = String((request as { value?: unknown }).value);
    const now = choicesOf(request.sessionId);
    if (request.configId === "model" && AUGGIE_1_MODELS.some((model) => model.value === value)) chosen.set(request.sessionId, { ...now, model: value });
    else if (request.configId === "thought_level" && (LEVELS as readonly string[]).includes(value)) chosen.set(request.sessionId, { ...now, level: value });
    else throw new RequestError(-32603, "Internal error", { details: `Unknown config option ${request.configId}` });
    return { configOptions: options(request.sessionId) };
  },

  async prompt(ctx: ScenarioContext): Promise<PromptResponse> {
    const response = await auggie1Scenario.prompt(Object.assign(Object.create(ctx) as ScenarioContext, { send: (update: SessionUpdate) => ctx.send(titled(update)) }));
    await ctx.send({ sessionUpdate: "usage_update", used: 36_000 + 100 * ctx.turnNumber, size: 1_000_000, cost: { amount: 0.01 * ctx.turnNumber, currency: "USD" } } as SessionUpdate);
    return response;
  },
};
