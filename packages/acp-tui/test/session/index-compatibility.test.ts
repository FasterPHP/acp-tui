// spec tui-paseo "Transport recorded with the session": the index records each session's transport
// (`direct` or `paseo`, a record without one being `direct`), a move (`movedTo`) and a Paseo
// session's workspace; and acp-tui 0.4.0's reader (vendored from the tag) reads an index written
// with those fields and finds every record intact, the new fields ignored.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSessionIndex } from "../../src/session/session-index.ts";
import { openSessionIndex as openIndex040 } from "../fixtures/index-0.4.0/session-index.ts";

const T0 = Date.parse("2026-11-30T09:00:00.000Z");

function stateHome(): string {
  return mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-index-compat-"));
}

describe("Transport recorded with the session", () => {
  test("transport, movedTo and workspace are written and read back; a record without a transport has none", () => {
    const home = stateHome();
    let now = T0;
    const index = openSessionIndex({ stateHome: home, now: () => now });
    index.record({ agent: "claude", sessionId: "p-1", directory: "/work/a", title: "through paseo", transport: "paseo", workspace: { id: "ws-1", name: "app" } });
    index.record({ agent: "claude", sessionId: "d-1", directory: "/work/a", title: "moved", transport: "direct", movedTo: "p-1" });
    index.record({ agent: "fake", sessionId: "old-1", directory: "/work/b", title: "older" });
    now += 1000;
    expect(index.find("p-1").record).toMatchObject({ transport: "paseo", workspace: { id: "ws-1", name: "app" } });
    expect(index.find("p-1").record).not.toHaveProperty("movedTo");
    expect(index.find("d-1").record).toMatchObject({ transport: "direct", movedTo: "p-1" });
    expect(index.find("old-1").record).not.toHaveProperty("transport");
  });

  test("recorded again without the fields (as an older acp-tui does), the known ones stay; compaction keeps them", () => {
    const home = stateHome();
    const index = openSessionIndex({ stateHome: home, now: () => T0, compactAt: 3, keep: 10 });
    index.record({ agent: "claude", sessionId: "p-1", directory: "/work/a", title: "t", transport: "paseo", movedTo: "x", workspace: { id: "ws-1", name: null } });
    index.record({ agent: "claude", sessionId: "p-1", directory: "/work/a", title: null });
    expect(index.find("p-1").record).toMatchObject({ transport: "paseo", movedTo: "x", workspace: { id: "ws-1", name: null } });
    // Past the threshold: the file is rewritten with one record per session.
    index.updateActivity({ agent: "claude", sessionId: "p-1" });
    index.updateActivity({ agent: "claude", sessionId: "p-1" });
    expect(openSessionIndex({ stateHome: home }).find("p-1").record).toMatchObject({ transport: "paseo", movedTo: "x", workspace: { id: "ws-1", name: null } });
  });

  test("the daemon is written and read back, kept when recorded again without it, and cleaned", () => {
    const home = stateHome();
    const index = openSessionIndex({ stateHome: home, now: () => T0 });
    index.record({ agent: "paseo", sessionId: "p-1", directory: "/w", transport: "paseo", daemon: { target: "build-host:6767", serverId: "srv-1" } });
    expect(index.find("p-1").record!.daemon).toEqual({ target: "build-host:6767", serverId: "srv-1" });
    index.record({ agent: "paseo", sessionId: "p-1", directory: "/w", title: null });
    expect(openSessionIndex({ stateHome: home }).find("p-1").record!.daemon).toEqual({ target: "build-host:6767", serverId: "srv-1" });
    index.record({ agent: "paseo", sessionId: "p-2", directory: "/w", daemon: { target: "a\u001b[31mb\nc" } as never });
    expect(index.find("p-2").record!.daemon!.target).not.toMatch(/[\u0000-\u001f]/);
    index.record({ agent: "paseo", sessionId: "p-3", directory: "/w", daemon: { target: 7, serverId: "  " } as never });
    expect(index.find("p-3").record).not.toHaveProperty("daemon");
  });

  test("the project is written and read back, kept when recorded again without it, and cleaned", () => {
    const home = stateHome();
    const index = openSessionIndex({ stateHome: home, now: () => T0 });
    index.record({ agent: "paseo", sessionId: "p-1", directory: "/w", transport: "paseo", project: { id: "proj-lib", root: "/srv/lib", name: "lib" } });
    expect(index.find("p-1").record!.project).toEqual({ id: "proj-lib", root: "/srv/lib", name: "lib" });
    index.record({ agent: "paseo", sessionId: "p-1", directory: "/w", title: null, workspace: { id: "ws-made", name: "hello" } });
    expect(openSessionIndex({ stateHome: home }).find("p-1").record).toMatchObject({ project: { id: "proj-lib", root: "/srv/lib", name: "lib" }, workspace: { id: "ws-made", name: "hello" } });
    index.record({ agent: "paseo", sessionId: "p-2", directory: "/w", project: { root: "/srv/\u001b[31mx\ny", name: "a\u0007b" } as never });
    expect(JSON.stringify(index.find("p-2").record!.project)).not.toMatch(/\\u00(0|1)/);
    index.record({ agent: "paseo", sessionId: "p-3", directory: "/w", project: { id: 7, root: "  ", name: "only a name" } as never });
    expect(index.find("p-3").record).not.toHaveProperty("project");
  });

  test("values that are not of their kind are ignored (the file is not trusted)", () => {
    const home = stateHome();
    const index = openSessionIndex({ stateHome: home, now: () => T0 });
    index.record({ agent: "claude", sessionId: "s", directory: "/w", transport: "carrier-pigeon" as never, movedTo: "  " as never, workspace: { id: "\u001b[31m", name: 3 } as never });
    const record = index.find("s").record!;
    expect(record).not.toHaveProperty("transport");
    expect(record).not.toHaveProperty("movedTo");
    expect(record).not.toHaveProperty("workspace");
  });

  test("acp-tui 0.4.0's reader finds the records an index with the new fields holds, intact, and ignores the fields", () => {
    const home = stateHome();
    const index = openSessionIndex({ stateHome: home, now: () => T0 });
    index.record({ agent: "claude", sessionId: "p-1", directory: "/work/a", title: "through paseo", harness: { name: "paseo-acp-bridge", version: "0.2.0" }, transport: "paseo", workspace: { id: "ws-1", name: "app" }, project: { id: "proj-1", root: "/srv/app", name: "app" }, daemon: { target: "build-host:6767", serverId: "srv-1" } });
    // A new workspace the daemon has not named yet: the project alone.
    index.record({ agent: "claude", sessionId: "p-2", directory: "/work/a", title: "new workspace", transport: "paseo", project: { root: "/srv/lib" } });
    index.record({ agent: "claude", sessionId: "d-1", directory: "/work/a", title: "moved", addedDirectories: ["/work/lib"], transport: "direct", movedTo: "p-1" });
    index.updateTitle({ agent: "claude", sessionId: "p-1" }, "renamed");

    const old = openIndex040({ stateHome: home });
    const records = old.listAll();
    expect(records.map((r) => r.sessionId).sort()).toEqual(["d-1", "p-1", "p-2"]);
    expect(old.find("p-2").record).toEqual({ sessionId: "p-2", agent: "claude", directory: "/work/a", title: "new workspace", createdAt: new Date(T0).toISOString(), updatedAt: new Date(T0).toISOString() });
    expect(old.find("p-1").record).toEqual({
      sessionId: "p-1",
      agent: "claude",
      directory: "/work/a",
      title: "renamed",
      harness: { name: "paseo-acp-bridge", version: "0.2.0" },
      createdAt: new Date(T0).toISOString(),
      updatedAt: new Date(T0).toISOString(),
    });
    expect(old.find("d-1").record).toEqual({
      sessionId: "d-1",
      agent: "claude",
      directory: "/work/a",
      title: "moved",
      addedDirectories: ["/work/lib"],
      createdAt: new Date(T0).toISOString(),
      updatedAt: new Date(T0).toISOString(),
    });
  });
});

describe("Index after continuing without Paseo", () => {
  const fake = (sessionId: string) => ({ agent: "fake", sessionId });
  /** `d-1` moved to Paseo as `p-1`, then continued without Paseo again. */
  function continued(options: { compactAt?: number; keep?: number } = {}) {
    const home = stateHome();
    const index = openSessionIndex({ stateHome: home, now: () => T0, ...options });
    index.record({ ...fake("d-1"), directory: "/w", title: "t", transport: "direct" });
    index.record({ ...fake("p-1"), directory: "/w", title: "t", transport: "paseo" });
    index.record({ ...fake("d-1"), directory: "/w", title: "t", transport: "direct", movedTo: "p-1" });
    index.markContinued(fake("p-1"), "d-1");
    return { home, index };
  }
  const read = (home: string, id: string) => openSessionIndex({ stateHome: home }).find(id).record!;

  test("move, continue, move again: the newest marking wins each time", () => {
    const { home, index } = continued();
    expect(read(home, "p-1").continuedAs).toBe("d-1");
    expect(read(home, "d-1")).not.toHaveProperty("movedTo");
    index.markOutsideTurn(fake("d-1"));
    expect(read(home, "d-1").outsideTurns).toBe(true);
    index.record({ ...fake("d-1"), directory: "/w", title: "t", transport: "direct", movedTo: "p-1" });
    expect(read(home, "p-1")).not.toHaveProperty("continuedAs");
    expect(read(home, "d-1").movedTo).toBe("p-1");
    expect(read(home, "d-1")).not.toHaveProperty("outsideTurns");
    index.markContinued(fake("p-1"), "d-1");
    expect(read(home, "p-1").continuedAs).toBe("d-1");
    expect(read(home, "d-1")).not.toHaveProperty("movedTo");
    expect(read(home, "d-1")).not.toHaveProperty("outsideTurns");
  });

  test("the markings survive a compaction, and a session recorded again keeps them", () => {
    const { home, index } = continued({ compactAt: 5, keep: 10 });
    index.markOutsideTurn(fake("d-1"));
    for (let i = 0; i < 6; i += 1) index.updateActivity(fake("d-1"));
    index.record({ ...fake("d-1"), directory: "/w", title: null, transport: "direct" });
    expect(read(home, "p-1").continuedAs).toBe("d-1");
    expect(read(home, "d-1")).toMatchObject({ outsideTurns: true, transport: "direct" });
    expect(read(home, "d-1")).not.toHaveProperty("movedTo");
  });

  test("an answered prompt is noted only for a session that was continued", () => {
    const home = stateHome();
    const index = openSessionIndex({ stateHome: home, now: () => T0 });
    index.record({ ...fake("d-2"), directory: "/w", title: "t", transport: "direct" });
    index.markOutsideTurn(fake("d-2"));
    expect(read(home, "d-2")).not.toHaveProperty("outsideTurns");
  });

  test("acp-tui 0.4.0's reader still finds every record", () => {
    const { home, index } = continued();
    index.markOutsideTurn(fake("d-1"));
    expect(openIndex040({ stateHome: home }).listAll().map((r) => r.sessionId).sort()).toEqual(["d-1", "p-1"]);
  });
});
