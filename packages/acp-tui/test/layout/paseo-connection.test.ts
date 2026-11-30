// phase-2c-acp-tui-paseo tasks 9.1 and 9.3 (spec tui-paseo "Paseo connection state", "Detach hint
// through Paseo"): the `connection` module and the armed detach hint from the session view.
import { describe, expect, test } from "bun:test";
import { createSession, reduce, type ModelEvent, type Session } from "acp-model";
import { armedText, MODULES } from "../../src/layout/modules.ts";
import { deriveSessionView, type SessionView } from "../../src/layout/view.ts";

function opened(extensions: string[] | null): Session {
  return reduce(createSession(), {
    type: "session_created",
    response: { sessionId: "s1" },
    cwd: "/srv/repo",
    agentInfo: { name: "paseo-acp-bridge", version: "0.18.1" },
    ...(extensions === null ? {} : { agentCapabilitiesMeta: { paseo: { version: "0.2.0", extensions } } }),
    at: 0,
  } as never);
}

const link = (state: string): ModelEvent => ({ type: "paseo_notification", method: "_paseo/connection", params: { state, target: "127.0.0.1:6767" }, at: 1 });

function connection(view: SessionView) {
  const def = MODULES.connection;
  return { segments: def.render(view, { ...def.defaults }), neverDrop: def.neverDrop?.(view) ?? false };
}

describe("the connection module with Paseo's link (task 9.1)", () => {
  test("connected until a notification says otherwise", () => {
    const view = deriveSessionView(opened(["connection"]));
    expect(view.connection).toBe("connected");
    expect(connection(view).neverDrop).toBe(false);
  });

  test("reconnecting: `reconnecting to Paseo` in the warning token, then `connected` again", () => {
    const down = reduce(opened(["connection"]), link("reconnecting"));
    const view = deriveSessionView(down);
    expect(connection(view).segments).toEqual([{ text: "reconnecting to Paseo", token: "warning" }]);
    expect(view.connection).not.toBe("connected");
    expect(deriveSessionView(reduce(down, link("connected"))).connection).toBe("connected");
  });

  test("disconnected: `disconnected from Paseo` in the danger token, never dropped from a narrow bar", () => {
    const view = deriveSessionView(reduce(opened(["connection"]), link("disconnected")));
    expect(connection(view).segments).toEqual([{ text: "disconnected from Paseo", token: "danger" }]);
    expect(connection(view).neverDrop).toBe(true);
  });

  test("the process link wins: an exited bridge reads `disconnected` whatever Paseo's link says", () => {
    const exited = reduce(reduce(opened(["connection"]), link("reconnecting")), { type: "agent_exited", code: 3, at: 2 } as never);
    expect(exited.connection).toBe("disconnected");
    expect(deriveSessionView(exited).connection).toBe("disconnected");
  });

  test("without the extension a `_paseo/connection` is ignored, and a plain session reads `connected`", () => {
    expect(deriveSessionView(reduce(opened(["turn"]), link("reconnecting"))).connection).toBe("connected");
    expect(deriveSessionView(reduce(opened(null), link("reconnecting"))).connection).toBe("connected");
  });
});

describe("the detach hint (task 9.3)", () => {
  const armed = { kind: "detach" as const, key: "ctrl+d" };
  test("through Paseo: `ctrl+d again to detach; the turn goes on in Paseo`", () => {
    expect(deriveSessionView(opened(["turn"])).paseoLink).not.toBeNull();
    expect(armedText(armed, true)).toBe("ctrl+d again to detach; the turn goes on in Paseo");
  });
  test("a plain session keeps `ctrl+d again to detach and stop the turn`", () => {
    expect(deriveSessionView(opened(null)).paseoLink).toBeNull();
    expect(armedText(armed)).toBe("ctrl+d again to detach and stop the turn");
    expect(armedText({ kind: "interrupt", key: "esc" }, true)).toBe("esc again to interrupt");
  });
});
