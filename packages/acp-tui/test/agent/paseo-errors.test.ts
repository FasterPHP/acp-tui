// phase-2c-acp-tui-paseo task 9.4 (spec tui-paseo, design D9): the bridge's `data.paseo.error` is
// read for three kinds: `session_not_found` from `--resume <id>` keeps the `--resume` hint,
// `turn_running` shows the foreign-turn notice and `daemon_unreachable` after start-up the message
// in the prompt box's border. Any other kind is an ordinary agent error.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FOREIGN_TURN_NOTICE, paseoErrorKind } from "../../src/agent/paseo-error.ts";
import { connectAgent, type ConnectedController } from "../../src/session/controller.ts";
import { openFailure, RESUME_HINT } from "../../src/session/start.ts";
import { waitFor } from "./wait-for.ts";

const STUB = join(import.meta.dir, "paseo-error-agent.ts");
const controllers: ConnectedController[] = [];
afterEach(async () => {
  while (controllers.length > 0) await controllers.pop()?.detach();
});

async function promptRefused(kind: string, message: string): Promise<{ lines: string[]; notices: string[]; state: string }> {
  const cwd = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-paseo-errors-"));
  const notices: string[] = [];
  const controller = await connectAgent({ command: [process.execPath, STUB, kind, message], cwd, harness: "claude", onNotice: (text) => void notices.push(text) });
  controllers.push(controller);
  await controller.newSession(cwd);
  expect(controller.prompt("hello")).toEqual({ accepted: true });
  const session = await waitFor(controller, (s) => s.state === "idle" && s.order.some((id) => s.items.get(id)?.kind === "marker"), 10000);
  const lines = session.order.flatMap((id) => {
    const item = session.items.get(id);
    return item?.kind === "marker" && item.markerKind === "error" ? [item.text] : [];
  });
  return { lines, notices, state: session.state };
}

describe("data.paseo.error (task 9.4)", () => {
  test("the kinds are read from the slim data and nothing else", () => {
    const error = (kind: unknown) => ({ code: -32603, message: "x", data: { paseo: { error: kind } } });
    expect(paseoErrorKind(error("session_not_found"))).toBe("session_not_found");
    expect(paseoErrorKind(error("turn_running"))).toBe("turn_running");
    expect(paseoErrorKind(error("daemon_unreachable"))).toBe("daemon_unreachable");
    expect(paseoErrorKind(error("session_open"))).toBeNull();
    expect(paseoErrorKind({ code: -32603, message: "x", data: "turn_running" })).toBeNull();
    expect(paseoErrorKind(new Error("turn_running"))).toBeNull();
  });

  test("session_not_found from --resume <id>: the bridge's message, then the --resume hint", () => {
    const error = Object.assign(new Error("No session abc in Paseo"), { code: -32603, data: { paseo: { error: "session_not_found", target: "127.0.0.1:6767" } } });
    const failure = openFailure(error, "abc", { agentName: "claude", command: "paseo-acp-bridge", args: [] }, RESUME_HINT);
    expect(failure.message).toBe(`cannot open session abc with harness 'claude': No session abc in Paseo; ${RESUME_HINT}`);
  });

  test("another kind keeps the ordinary wording, with its code", () => {
    const error = Object.assign(new Error("Session abc is open in claude"), { code: -32603, data: { paseo: { error: "session_open", target: "127.0.0.1:6767" } } });
    const failure = openFailure(error, "abc", { agentName: "claude", command: "paseo-acp-bridge", args: [] }, RESUME_HINT);
    expect(failure.message).toBe(`cannot open session abc with harness 'claude': the harness answered Session abc is open in claude (-32603); ${RESUME_HINT}`);
  });

  test("turn_running refuses the prompt with the foreign-turn notice, in place of the bridge's message", async () => {
    const result = await promptRefused("turn_running", "A turn started on another Paseo client is running; wait for it to end");
    expect(result.lines).toEqual([FOREIGN_TURN_NOTICE]);
    expect(result.notices).toEqual([]);
    expect(result.state).toBe("idle");
  }, 20000);

  test("daemon_unreachable after start-up: the message in the prompt box's border and in the conversation", async () => {
    const message = "Paseo is not running (127.0.0.1:6767); start it with: `systemctl --user start paseo.service`";
    const result = await promptRefused("daemon_unreachable", message);
    expect(result.notices).toEqual([message]);
    expect(result.lines.join("\n")).toContain("Paseo is not running (127.0.0.1:6767)");
  }, 20000);

  test("any other kind is an ordinary agent error: its message in the conversation, no notice", async () => {
    const result = await promptRefused("provider_failed", "The provider failed");
    expect(result.notices).toEqual([]);
    expect(result.lines.join("\n")).toContain("The provider failed");
    expect(result.lines.join("\n")).not.toMatch(/another (Paseo )?client/);
  }, 20000);
});
