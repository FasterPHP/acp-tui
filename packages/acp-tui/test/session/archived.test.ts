// The archived session's card and gate without a screen (spec tui-paseo "Choices for an archived
// session", "Other sessions counted on the card", "Restored notice", "Prompt to an archived session
// asks first").
import { describe, expect, test } from "bun:test";
import { createSession, reduce, type PaseoArchived, type Session } from "acp-model";
import type { ArchivedCardAnswer, ArchivedCardQuestion } from "../../src/agent/paseo-daemon.ts";
import { archivedOptions, archivedParagraphs, moveParagraphs, outsideTurnsWarning } from "../../src/card/paseo.tsx";
import { archivedChoices, createArchivedGate } from "../../src/session/archived.ts";
import { createSessionStore } from "../../src/session/store.ts";
import { restoredNotice } from "../../src/session/switch.ts";

const AT = "2026-12-20T10:00:00.000Z";
const whole: PaseoArchived = { agent: AT, workspace: AT, others: 2, restorable: true, providerSession: "d-1" };
const question = (extra: Partial<ArchivedCardQuestion> = {}): ArchivedCardQuestion => ({ kind: "archived", reason: "opened", choices: ["workspace", "new", "continue"], others: 2, ...extra });

describe("Choices for an archived session", () => {
  test("only what is possible, in order", () => {
    expect(archivedChoices(whole, true)).toEqual(["workspace", "new", "continue"]);
    expect(archivedChoices({ ...whole, restorable: false }, true)).toEqual(["new", "continue"]);
    expect(archivedChoices({ ...whole, workspace: null }, false)).toEqual(["restore"]);
  });

  test("the first answer changes nothing, and the others in the workspace are counted", () => {
    expect(archivedOptions(question())).toEqual({
      labels: ["leave archived", "restore its workspace (and 2 other sessions)", "restore to a new workspace", "continue without Paseo"],
      answers: ["leave", "workspace", "new", "continue"],
    });
    expect(archivedOptions(question({ others: 1 })).labels[1]).toBe("restore its workspace (and 1 other session)");
    expect(archivedOptions(question({ others: 0 })).labels[1]).toBe("restore its workspace");
    for (const reason of ["prompt", "restore"] as const) expect(archivedOptions(question({ reason })).labels[0]).toBe("cancel");
  });

  test("the line about the prompt only when one is waiting", () => {
    const line = "Your prompt is sent once you have chosen where to continue";
    expect(archivedParagraphs(question({ reason: "prompt" })).map((p) => p.text)).toContain(line);
    expect(archivedParagraphs(question()).map((p) => p.text)).not.toContain(line);
  });

  test("the move's warning names the harness with a capital, its control characters removed", () => {
    const warning = "Turns made outside Paseo will not show in Paseo's history. Auggie still remembers them.";
    expect(outsideTurnsWarning("auggie")).toBe(warning);
    expect(outsideTurnsWarning("au\u001b[31mggie")).not.toMatch(/[\u0000-\u001f]/);
    expect(moveParagraphs({ kind: "move", harness: "auggie", provider: "auggie", outsideTurns: true }).at(-1)?.text).toBe(warning);
    expect(moveParagraphs({ kind: "move", harness: "auggie", provider: "auggie" })).toHaveLength(2);
  });
});

describe("Restored notice", () => {
  test("where the session went, and how many came with it", () => {
    const shown = "the session shows in Paseo Desktop and the phone again";
    expect(restoredNotice(null, 0)).toBe(`restored in Paseo: ${shown}`);
    expect(restoredNotice("new", 0)).toBe(`restored in Paseo, in a new workspace: ${shown}`);
    expect(restoredNotice("workspace", 1)).toBe(`restored in Paseo: ${shown}; 1 other session of its workspace was restored with it`);
    expect(restoredNotice("workspace", 2)).toBe(`restored in Paseo: ${shown}; 2 other sessions of its workspace were restored with it`);
  });
});

describe("The archived gate", () => {
  function world(archived: PaseoArchived | null, outcome = true) {
    let session: Session = reduce(createSession(), {
      type: "session_created",
      response: { sessionId: "p-1", _meta: { paseo: { agentId: "p-1", ...(archived ? { archived } : {}) } } },
      cwd: "/w",
      agentCapabilitiesMeta: { paseo: { version: "0.5.0", extensions: ["restore"], daemon: { state: "connected", target: "home", remote: false } } },
      at: 0,
    });
    const listeners = new Set<(s: Session) => void>();
    const store = createSessionStore({ home: "/home/x" });
    store.attach({ getSession: () => session, subscribe: (l) => (listeners.add(l), () => listeners.delete(l)) });
    const calls: string[] = [];
    const asked: ArchivedCardQuestion[] = [];
    let answer: ((a: ArchivedCardAnswer) => void) | null = null;
    let switching = false;
    const gate = createArchivedGate({
      store,
      switcher: {
        restoreInPaseo: async (placement) => (calls.push(`restore ${placement}`), outcome),
        continueWithoutPaseo: async () => (calls.push("continue"), outcome),
        canContinueWithoutPaseo: () => true,
        switching: () => switching,
      },
      ask: (q) => (asked.push(q), new Promise((resolve) => (answer = resolve))),
      dismiss: () => {
        answer?.("leave");
        answer = null;
      },
    });
    return {
      gate, calls, asked, store,
      setSwitching: (on: boolean) => (switching = on),
      reply: async (a: ArchivedCardAnswer) => {
        answer?.(a);
        await new Promise((r) => setTimeout(r, 0));
      },
      restored: () => {
        session = reduce(session, { type: "paseo_session_replaced", meta: undefined, at: 1 });
        for (const l of listeners) l(session);
      },
    };
  }

  test("a session that is not archived is never asked about", () => {
    const w = world(null);
    w.gate.opened();
    w.gate.restore();
    expect(w.gate.beforePrompt(() => {})).toBe(false);
    expect(w.asked).toEqual([]);
    w.store.dispose();
  });

  test("a prompt goes on only after a choice that succeeded", async () => {
    for (const [answer, outcome, goes, call] of [["leave", true, false, null], ["new", true, true, "restore new"], ["restore", true, true, "restore null"], ["continue", true, true, "continue"], ["workspace", false, false, "restore workspace"]] as const) {
      const w = world(whole, outcome);
      let sent = false;
      expect(w.gate.beforePrompt(() => (sent = true))).toBe(true);
      await w.reply(answer);
      expect(sent).toBe(goes);
      expect(w.calls).toEqual(call === null ? [] : [call]);
      w.store.dispose();
    }
  });

  test("a prompt while the opening card is open asks in its place, and nothing is asked during a switch", async () => {
    const w = world(whole);
    w.gate.opened();
    expect(w.gate.beforePrompt(() => {})).toBe(true);
    expect(w.asked.map((q) => q.reason)).toEqual(["opened", "prompt"]);
    await w.reply("leave");
    w.setSwitching(true);
    expect(w.gate.beforePrompt(() => {})).toBe(false);
    w.store.dispose();
  });

  test("once restored the session is asked about no more", async () => {
    const w = world(whole);
    expect(w.gate.archived()).toBe(true);
    w.restored();
    await new Promise((r) => setTimeout(r, 50));
    expect(w.gate.archived()).toBe(false);
    expect(w.gate.beforePrompt(() => {})).toBe(false);
    w.store.dispose();
  });
});
