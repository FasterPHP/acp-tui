// spec tui-paseo under a PTY, with a temporary XDG_CONFIG_HOME and XDG_STATE_HOME and a `PATH` this
// test controls (a real paseo-acp-bridge may be installed on the machine): "Paseo transport for a
// configured harness" (Claude through Paseo, with a stub paseo-acp-bridge that records its arguments
// and runs fake-agent `paseo`), "Bridge not installed" (Missing bridge), "Explicit direct
// fallback" (Fallback when the bridge is missing), "Transport recorded with the session" (Older
// direct session) and "Sessions of a Paseo harness" (Provider filter sent).
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PtySession } from "../pty/harness.ts";
import { READY } from "../pty/regions.ts";
import { listBody, listWorld, mainText, type ListWorld } from "./list-world.ts";

let session: PtySession | null = null;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = null;
});

const screen = (s: PtySession) => s.screenText().join("\n");

/** A `bin` directory holding only `bun` (so no real paseo-acp-bridge is found), first on the PATH. */
function bunOnly(w: ListWorld): string {
  const bin = join(w.base, "bin");
  mkdirSync(bin, { recursive: true });
  if (!existsSync(join(bin, "bun"))) symlinkSync(process.execPath, join(bin, "bun"));
  w.env["PATH"] = bin;
  return bin;
}

/** A stub `paseo-acp-bridge` in the bun-only `bin`: it records its arguments, one per line, and runs
 *  fake-agent `paseo` (logging to the world's log `bridge`) with `extra`. Returns the arguments file. */
function stubBridge(w: ListWorld, extra: readonly string[] = []): string {
  const bin = bunOnly(w);
  const argsFile = join(w.base, "bridge-args.txt");
  const fake = w.fake("bridge", ["--scenario", "paseo", ...extra]).map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ");
  writeFileSync(join(bin, "paseo-acp-bridge"), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${argsFile}'\nexec ${fake}\n`);
  chmodSync(join(bin, "paseo-acp-bridge"), 0o755);
  return argsFile;
}

/** `config.jsonc` with these `agent_servers` entries (fake-agent commands logging to their names). */
function configure(w: ListWorld, servers: Record<string, { args: readonly string[]; extra?: Record<string, unknown> }>, top: Record<string, unknown> = {}): void {
  const entries = Object.fromEntries(
    Object.entries(servers).map(([name, { args, extra }]) => {
      const [command, ...rest] = w.fake(name, args);
      return [name, { command, args: rest, ...(extra ?? {}) }];
    }),
  );
  writeFileSync(join(w.base, "config", "acp-tui", "config.jsonc"), JSON.stringify({ density: "compact", agent_servers: entries, ...top }));
}

describe.skipIf(process.platform === "win32")("Paseo transport", () => {
  test("Claude through Paseo: paseo-acp-bridge --provider claude starts from the PATH, the entry's own command does not, and the session is recorded under claude", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    const argsFile = stubBridge(w);
    configure(w, { claude: { args: ["--scenario", "basic"], extra: { paseo_provider: "claude" } } });
    const s = (session = w.start(["claude"], { cwd: repo, cols: 120 }));
    await s.waitFor(READY, 20000);
    s.sendKeys({ text: "hello" }, "Enter");
    await s.waitFor(() => w.index().listAll().length === 1, 15000);
    await s.waitFor(READY, 10000);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
    expect(readFileSync(argsFile, "utf8").split("\n").filter(Boolean)).toEqual(["--provider", "claude"]);
    expect(w.received("claude")).toEqual([]);
    expect(w.received("bridge").map((r) => r.method)).toContain("session/new");
    const [record] = w.index().listAll();
    expect(record).toMatchObject({ agent: "claude", transport: "paseo", directory: repo });
  }, 60000);

  test("Missing bridge: exit status 1 before the alternate screen, naming claude, the provider and paseo-acp-bridge, and nothing launched", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    bunOnly(w);
    configure(w, { claude: { args: ["--scenario", "basic"], extra: { paseo_provider: "claude" } } });
    const s = (session = w.start(["claude"], { cwd: repo, cols: 200 }));
    expect(await s.wait(20000)).toBe(1);
    expect(mainText(s)).toContain("acp-tui: harness 'claude' runs through Paseo (paseo_provider 'claude'), but paseo-acp-bridge was not found on the PATH");
    expect(s.rawOutput()).not.toContain("\x1b[?1049h");
    expect(w.events("agent_launched")).toEqual([]);
    expect(w.received("claude")).toEqual([]);
  }, 40000);

  test("Fallback when the bridge is missing: fake-agent runs as the harness and the prompt box's border shows the notice", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    bunOnly(w);
    configure(w, { fake: { args: ["--scenario", "basic"], extra: { paseo_provider: "fake2", paseo_fallback: "direct" } } });
    const s = (session = w.start(["fake"], { cwd: repo, cols: 120 }));
    await s.waitFor((p) => screen(p).includes("running fake directly: this session is not in Paseo"), 20000);
    await s.waitFor(READY, 10000);
    expect(w.received("fake").map((r) => r.method)).toContain("session/new");
    s.sendKeys({ text: "hello" }, "Enter");
    await s.waitFor(() => w.index().listAll().length === 1, 15000);
    expect(w.index().listAll()[0]).toMatchObject({ agent: "fake", transport: "direct" });
    // The basic scenario's turn waits on a permission: a running turn takes the key twice.
    s.sendKeys("Ctrl+D");
    await s.waitFor((p) => screen(p).includes("ctrl+d again to detach"), 5000);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 60000);

  test("Older direct session: with paseo_provider added since, --resume <id> reopens it with the entry's own command and a notice names move to Paseo", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    const argsFile = stubBridge(w);
    const fixture = w.sessions("store", [{ sessionId: "s-42", cwd: repo, title: "Before Paseo" }]);
    configure(w, { fake: { args: ["--scenario", "copy-fixtures", "--load", "--sessions", fixture], extra: { paseo_provider: "fake2" } } });
    // Recorded by an acp-tui before the transport existed: no `transport` field.
    w.record({ agent: "fake", sessionId: "s-42", directory: repo, title: "Before Paseo" });
    const s = (session = w.start(["--resume", "s-42"], { cwd: repo, cols: 120 }));
    await s.waitFor((p) => screen(p).includes("move to Paseo"), 20000);
    expect(screen(s)).toContain("this session runs directly; use move to Paseo to share it with Paseo");
    await s.waitFor(READY, 10000);
    expect(w.received("fake").map((r) => r.method)).toContain("session/load");
    expect(existsSync(argsFile)).toBe(false);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 60000);

  test("The session list opens a direct record of a Paseo entry directly, with the notice, while the list was the bridge's", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    stubBridge(w);
    const fixture = w.sessions("store", [{ sessionId: "s-42", cwd: repo, title: "Before Paseo", turns: [{ user: "earlier question", agent: "earlier answer" }] }]);
    configure(w, { fake: { args: ["--scenario", "copy-fixtures", "--load", "--sessions", fixture], extra: { paseo_provider: "fake2" } } });
    w.record({ agent: "fake", sessionId: "s-42", directory: repo, title: "Before Paseo" });
    const s = (session = w.start(["fake", "-r"], { cwd: repo, cols: 120 }));
    await s.waitFor((p) => listBody(p).some((r) => r.startsWith("Before Paseo")), 20000);
    s.sendKeys({ text: "Before Paseo" });
    await s.waitFor((p) => !listBody(p).some((r) => r.startsWith("New session")), 5000);
    s.sendKeys("Enter");
    await s.waitFor((p) => screen(p).includes("move to Paseo"), 10000);
    await s.waitFor(READY, 10000);
    expect(w.received("fake").find((r) => r.method === "session/load")?.params).toMatchObject({ sessionId: "s-42", cwd: repo });
    expect(w.received("bridge").some((r) => r.method === "session/load")).toBe(false);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 60000);

  test("Provider filter sent: acp-tui fake -r asks session/list with _meta.paseo.provider fake2 and the launch directory as cwd", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    const argsFile = stubBridge(w);
    configure(w, { fake: { args: ["--scenario", "basic"], extra: { paseo_provider: "fake2" } } });
    const s = (session = w.start(["fake", "-r"], { cwd: repo, cols: 120 }));
    await s.waitFor(() => w.received("bridge").some((r) => r.method === "session/list"), 20000);
    await s.waitFor((p) => listBody(p).length > 0, 10000);
    const list = w.received("bridge").find((r) => r.method === "session/list")!;
    expect(list.params).toMatchObject({ cwd: repo, _meta: { paseo: { provider: "fake2" } } });
    expect(readFileSync(argsFile, "utf8").split("\n").filter(Boolean)).toEqual(["--provider", "fake2"]);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 60000);

  test("-c opens an older direct record of a Paseo entry with the entry's own command and the notice, after asking the bridge", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    stubBridge(w);
    const fixture = w.sessions("store", [{ sessionId: "s-42", cwd: repo, title: "Before Paseo" }]);
    configure(w, { fake: { args: ["--scenario", "copy-fixtures", "--load", "--sessions", fixture], extra: { paseo_provider: "fake2" } } });
    w.record({ agent: "fake", sessionId: "s-42", directory: repo, title: "Before Paseo" });
    const s = (session = w.start(["fake", "-c"], { cwd: repo, cols: 120 }));
    await s.waitFor((p) => screen(p).includes("move to Paseo"), 20000);
    await s.waitFor(READY, 10000);
    expect(w.received("fake").find((r) => r.method === "session/load")?.params).toMatchObject({ sessionId: "s-42", cwd: repo });
    expect(w.received("bridge").some((r) => r.method === "session/list")).toBe(true);
    expect(w.received("bridge").some((r) => r.method === "session/load")).toBe(false);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 60000);

  test("-c for a Paseo entry asks session/list with the provider and the launch directory", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    stubBridge(w);
    configure(w, { fake: { args: ["--scenario", "basic"], extra: { paseo_provider: "fake2" } } });
    const s = (session = w.start(["fake", "-c"], { cwd: repo, cols: 200 }));
    // No session in the directory: acp-tui says so and exits.
    expect(await s.wait(20000)).toBe(1);
    const list = w.received("bridge").find((r) => r.method === "session/list")!;
    expect(list.params).toMatchObject({ cwd: repo, _meta: { paseo: { provider: "fake2" } } });
    expect(mainText(s)).toContain("no session found for");
  }, 40000);
});
