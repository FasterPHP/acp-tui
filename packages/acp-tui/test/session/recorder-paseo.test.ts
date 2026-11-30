// spec tui-paseo "Transport recorded with the session" (and, for 7a, the workspace): the recorder
// writes the session's transport, and a Paseo session's workspace from `_meta.paseo` of the
// response that created it (as the model holds it), with the session.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSession, reduce, type ModelEvent, type Session } from "acp-model";
import { createSessionRecorder } from "../../src/session/recorder.ts";
import { openSessionIndex } from "../../src/session/session-index.ts";

test("a Paseo session is recorded with transport paseo and its workspace; a direct one with transport direct and none", () => {
  const index = openSessionIndex({ stateHome: mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-recorder-paseo-")) });
  const run = (id: string, transport: "direct" | "paseo", created: Record<string, unknown>) => {
    const recorder = createSessionRecorder(index, { agent: "claude", transport });
    let session: Session = createSession();
    let at = 1;
    const step = (event: Record<string, unknown>) => {
      session = reduce(session, { ...event, at: at++ } as unknown as ModelEvent);
      recorder.observe(session);
    };
    step({ type: "session_created", cwd: "/work/a", ...created, response: { sessionId: id, ...(created["response"] as object | undefined) } });
    step({ type: "prompt_sent", text: "hello" });
    step({ type: "prompt_response", stopReason: "end_turn" });
  };
  run("p-1", "paseo", {
    agentCapabilitiesMeta: { paseo: { version: "0.2.0", extensions: ["workspaces", "runtime"] } },
    response: { _meta: { paseo: { agentId: "p-1", workspace: { id: "ws-1", name: "app" } } } },
  });
  run("d-1", "direct", {});
  expect(index.find("p-1").record).toMatchObject({ transport: "paseo", workspace: { id: "ws-1", name: "app" } });
  expect(index.find("d-1").record).toMatchObject({ transport: "direct" });
  expect(index.find("d-1").record).not.toHaveProperty("workspace");
});
