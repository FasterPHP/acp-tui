// spec tui-paseo "Sessions that start direct" and "Move this session to Paseo" under a PTY, with a
// temporary XDG_CONFIG_HOME and XDG_STATE_HOME and a `PATH` this test controls (a real
// paseo-acp-bridge may be installed on the machine): an entry with `"paseo_start": "on_move"` opens a
// new session with no "Paseo is not running" card while its bridge, a stub running fake-agent
// `paseo`, would report the daemon down; once the daemon is up (the stub sees a file and drops
// `--paseo-daemon down`), `Move this session to Paseo` from the palette moves the session.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PtySession } from "../pty/harness.ts";
import { READY } from "../pty/regions.ts";
import { listWorld, type ListWorld } from "./list-world.ts";

let session: PtySession | null = null;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = null;
});

const screen = (s: PtySession) => s.screenText().join("\n");
/** The screen's rows joined with spaces and runs of white space made one, so wrapped text matches. */
const flat = (s: PtySession) => s.screenText().map((row) => row.replace(/[│╭╮╰╯─]/g, " ")).join(" ").replace(/\s+/g, " ");

/** Past the card's guard against a stray key (OPTION_GUARD_MS). */
const afterGuard = () => Bun.sleep(400);

/** A stub `paseo-acp-bridge`, alone on the PATH with `bun`: it records each start's arguments and runs
 *  fake-agent `paseo` (log `bridge`), with the daemon down until the returned file exists. */
function stubBridge(w: ListWorld): { argsFile: string; upFile: string } {
  const bin = join(w.base, "bin");
  mkdirSync(bin, { recursive: true });
  if (!existsSync(join(bin, "bun"))) symlinkSync(process.execPath, join(bin, "bun"));
  w.env["PATH"] = bin;
  const argsFile = join(w.base, "bridge-args.txt");
  const upFile = join(w.base, "daemon-up");
  const fake = w.fake("bridge", ["--scenario", "paseo"]).map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ");
  const script = `#!/bin/sh\nprintf '%s\\n' "$@" >> '${argsFile}'\nif [ -e '${upFile}' ]; then exec ${fake}; fi\nexec ${fake} --paseo-daemon down\n`;
  writeFileSync(join(bin, "paseo-acp-bridge"), script);
  chmodSync(join(bin, "paseo-acp-bridge"), 0o755);
  return { argsFile, upFile };
}

describe.skipIf(process.platform === "win32")("A direct-start entry", () => {
  test("Daemon down, then Moved from a direct-start entry: a new session opens directly with no card, and move-to-paseo from the palette moves it once the daemon is up", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    const { argsFile, upFile } = stubBridge(w);
    // `short-answer`: a turn with no permission, so the session goes idle after one prompt.
    const [command, ...args] = w.fake("fake", ["--scenario", "short-answer", "--load"]);
    writeFileSync(
      join(w.base, "config", "acp-tui", "config.jsonc"),
      JSON.stringify({ density: "compact", agent_servers: { fake: { command, args, paseo_provider: "fake2", paseo_start: "on_move" } } }),
    );
    const s = (session = w.start(["fake"], { cwd: repo, cols: 120, rows: 32 }));
    await s.waitFor(READY, 20000);
    expect(w.received("fake").map((r) => r.method)).toContain("session/new");
    // No bridge was started, so no card and no notice.
    expect(existsSync(argsFile)).toBe(false);
    expect(flat(s)).not.toContain("Paseo is not running");
    expect(flat(s)).not.toContain("move to Paseo");
    s.sendKeys({ text: "hello" }, "Enter");
    await s.waitFor(() => w.index().listAll().length === 1, 15000);
    await s.waitFor((p) => READY.test(screen(p)) && w.received("fake").some((r) => r.method === "session/prompt"), 15000);
    const [record] = w.index().listAll();
    expect(record).toMatchObject({ agent: "fake", transport: "direct", directory: repo });
    expect(existsSync(argsFile)).toBe(false);

    // The daemon comes up; the move runs from the palette.
    writeFileSync(upFile, "");
    s.sendKeys("Ctrl+P");
    await s.waitFor((p) => screen(p).includes("Move this session to Paseo"), 5000);
    s.sendKeys({ text: "Move this session" });
    await s.waitFor((p) => !screen(p).includes("Detach and exit"), 5000);
    s.sendKeys("Enter");
    await s.waitFor((p) => flat(p).includes("and on your phone"), 10000);
    await afterGuard();
    s.sendKeys({ text: "1" }, "Enter");
    await s.waitFor((p) => flat(p).includes("moved to Paseo: this session also shows"), 20000);
    expect(readFileSync(argsFile, "utf8").split("\n").filter(Boolean)).toEqual(["--provider", "fake2"]);
    expect(w.received("bridge").find((r) => r.method === "_paseo/import")?.params).toEqual({ provider: "fake2", sessionId: record!.sessionId, cwd: repo, newWorkspace: true });
    await s.waitFor(() => w.index().listAll().some((r) => r.sessionId === "paseo-imported-1"), 10000);
    const records = w.index().listAll();
    expect(records.find((r) => r.sessionId === "paseo-imported-1")).toMatchObject({ agent: "fake", transport: "paseo", directory: repo });
    expect(records.find((r) => r.sessionId === record!.sessionId)).toMatchObject({ transport: "direct", movedTo: "paseo-imported-1" });
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 90000);
});
