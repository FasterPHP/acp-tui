// Detection on the PATH (harness-setup, design D1; spec tui-harness-setup "Harness detection on the
// PATH", "Programs that show a harness is installed", "Harness installed without its adapter" and
// "Setup on Windows"). Stub programs on a temporary PATH; nothing is ever run.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, win32 } from "node:path";
import { HARNESS_POPULARITY, selectableExampleNames } from "../../src/agent/examples.ts";
import type { WhichFunction } from "../../src/agent/which.ts";
import { detectHarnesses, installedHarnesses } from "../../src/setup/detect.ts";
import { WINDOWS } from "../windows.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), `acp-tui-detect-${prefix}-`));
  roots.push(dir);
  return dir;
}

/** A directory of `#!/bin/sh` stubs that each write a marker file when run. */
function stubDir(names: readonly string[], marker: string): string {
  const dir = tempDir("bin");
  for (const name of names) {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\necho ran > '${marker}'\n`);
    chmodSync(path, 0o755);
  }
  return dir;
}

/** A lookup that answers from a fixed table, for rules that need no files. */
function tableWhich(found: Record<string, string>): WhichFunction {
  return (name) => found[name] ?? null;
}

/**
 * Windows' lookup as `Bun.which` does it there, on any platform: the lookup's `cwd` first (where
 * Windows' own search order puts the current directory), then each `;`-separated PATH entry, each
 * name tried with every PATHEXT extension. acp-tui passes the user's home as `cwd`, so a file in the
 * session directory must never be found.
 */
function windowsWhich(pathext = ".COM;.EXE;.BAT;.CMD"): WhichFunction {
  return (name, { PATH, cwd }) => {
    for (const dir of [cwd, ...PATH.split(";").filter((d) => d !== "")]) {
      for (const ext of pathext.split(";")) {
        const candidate = join(dir, `${name}${ext.toLowerCase()}`);
        if (existsSync(candidate)) return win32.join(dir, `${name}${ext.toLowerCase()}`);
      }
    }
    return null;
  };
}

const state = (name: string, detections: ReturnType<typeof detectHarnesses>) => detections.find((d) => d.name === name)!;

describe("detectHarnesses", () => {
  test("every selectable example, ordered by popularity, each not found on an empty PATH", () => {
    const detections = detectHarnesses({ env: { PATH: "" }, platform: "linux", which: tableWhich({}) });
    expect(detections.map((d) => d.name)).toEqual(HARNESS_POPULARITY.filter((n) => selectableExampleNames().includes(n)));
    expect(detections.map((d) => d.name)).toEqual(["claude", "codex", "opencode", "auggie", "copilot", "cursor", "goose", "qwen", "agy", "pi"]);
    expect(detections.every((d) => d.state === "not-found")).toBe(true);
    expect(state("claude", detections).label).toBe("Claude Code");
    expect(state("auggie", detections).installHint).toContain("npm install -g @augmentcode/auggie");
    expect(state("claude", detections).installHint).toBeUndefined();
  });

  test("Claude Code found: claude and bunx on the PATH", () => {
    const detections = detectHarnesses({ env: { PATH: "/bin" }, platform: "linux", which: tableWhich({ claude: "/home/u/.local/bin/claude", bunx: "/home/u/.bun/bin/bunx" }) });
    expect(state("claude", detections)).toMatchObject({ state: "installed", found: "/home/u/.local/bin/claude", missing: [] });
    expect(installedHarnesses(detections)).toEqual(["claude"]);
  });

  test("Bun alone is not Claude Code: bunx without claude", () => {
    const detections = detectHarnesses({ env: { PATH: "/bin" }, platform: "linux", which: tableWhich({ bunx: "/home/u/.bun/bin/bunx" }) });
    expect(state("claude", detections).state).toBe("not-found");
    expect(installedHarnesses(detections)).toEqual([]);
  });

  test("Cursor's generic command: agent without cursor-agent is not Cursor; cursor-agent is", () => {
    expect(state("cursor", detectHarnesses({ env: { PATH: "/bin" }, platform: "linux", which: tableWhich({ agent: "/usr/bin/agent" }) })).state).toBe("not-found");
    expect(state("cursor", detectHarnesses({ env: { PATH: "/bin" }, platform: "linux", which: tableWhich({ "cursor-agent": "/usr/bin/cursor-agent" }) })).state).toBe("installed");
  });

  test("Codex without its adapter: codex found, codex-acp missing, with the adapter's install line", () => {
    const detection = state("codex", detectHarnesses({ env: { PATH: "/bin" }, platform: "linux", which: tableWhich({ codex: "/usr/local/bin/codex" }) }));
    expect(detection).toEqual({ name: "codex", label: "OpenAI Codex", state: "adapter-missing", found: "/usr/local/bin/codex", adapts: "codex", missing: ["codex-acp"], installHint: "npm install -g @agentclientprotocol/codex-acp" });
    expect(state("codex", detectHarnesses({ env: { PATH: "/bin" }, platform: "linux", which: tableWhich({ "codex-acp": "/usr/local/bin/codex-acp" }) })).state).toBe("installed");
  });

  test("pi needs pi itself beside its adapter; pi alone is pi without its adapter", () => {
    const both = state("pi", detectHarnesses({ env: { PATH: "/bin" }, platform: "linux", which: tableWhich({ pi: "/b/pi", "pi-acp": "/b/pi-acp" }) }));
    expect(both).toMatchObject({ state: "installed", found: "/b/pi-acp" });
    expect(state("pi", detectHarnesses({ env: { PATH: "/bin" }, platform: "linux", which: tableWhich({ pi: "/b/pi" }) }))).toMatchObject({ state: "adapter-missing", found: "/b/pi", missing: ["pi-acp"], installHint: "npm install -g pi-acp" });
    expect(state("pi", detectHarnesses({ env: { PATH: "/bin" }, platform: "linux", which: tableWhich({ "pi-acp": "/b/pi-acp" }) })).state).toBe("not-found");
  });

  test("the lookup gets the PATH and the home directory as its cwd", () => {
    const calls: { name: string; PATH: string; cwd: string }[] = [];
    detectHarnesses({ env: { PATH: "/a:/b" }, platform: "linux", home: "/home/u", which: (name, options) => (calls.push({ name, ...options }), null) });
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.PATH === "/a:/b" && c.cwd === "/home/u")).toBe(true);
    expect(calls.map((c) => c.name)).not.toContain("bunx");
    expect(calls.map((c) => c.name)).not.toContain("agent");
  });

  // Skipped on Windows: #!/bin/sh stubs and mode bits.
  test.skipIf(WINDOWS)("Nothing is run: every program detection looks up is a stub that records being run; all are detected and none has run", () => {
    const marker = join(tempDir("marker"), "ran");
    const programs = ["claude", "codex-acp", "codex", "opencode", "auggie", "copilot", "cursor-agent", "goose", "qwen", "agy", "pi-acp", "pi", "bunx", "agent"];
    const bin = stubDir(programs, marker);
    const detections = detectHarnesses({ env: { PATH: bin }, platform: "linux", home: tempDir("home") });
    expect(detections.every((d) => d.state === "installed")).toBe(true);
    expect(state("claude", detections).found).toBe(join(bin, "claude"));
    expect(existsSync(marker)).toBe(false);
  });

  // Skipped on Windows: #!/bin/sh stubs and mode bits.
  test.skipIf(WINDOWS)("Current directory not searched: an executable opencode in the current directory with . on the PATH is not detected", () => {
    const marker = join(tempDir("marker"), "ran");
    const cwd = stubDir(["opencode"], marker);
    const previous = process.cwd();
    process.chdir(cwd);
    try {
      const detections = detectHarnesses({ env: { PATH: [".", "", "/nonexistent-acp-tui"].join(delimiter) }, platform: "linux", home: tempDir("home") });
      expect(state("opencode", detections).state).toBe("not-found");
    } finally {
      process.chdir(previous);
    }
    expect(existsSync(marker)).toBe(false);
  });

  test("Current directory not searched, on Windows (win32 injected): opencode.cmd in the current directory is not detected", () => {
    const cwd = tempDir("cwd");
    writeFileSync(join(cwd, "opencode.cmd"), "@echo off\r\n");
    const home = tempDir("home");
    const npm = tempDir("npm");
    const previous = process.cwd();
    process.chdir(cwd);
    try {
      const detections = detectHarnesses({ env: { Path: npm, PATHEXT: ".COM;.EXE;.BAT;.CMD" }, platform: "win32", home, which: windowsWhich() });
      expect(state("opencode", detections).state).toBe("not-found");
    } finally {
      process.chdir(previous);
    }
  });

  test("Command script detected, on Windows (win32 injected): auggie.cmd in the npm directory on the Path, by PATHEXT", () => {
    const npm = tempDir("npm");
    writeFileSync(join(npm, "auggie.cmd"), "@echo off\r\n");
    writeFileSync(join(npm, "auggie"), "#!/bin/sh\n");
    writeFileSync(join(npm, "codex.ps1"), "");
    const detections = detectHarnesses({ env: { Path: `C:\\Windows;${npm}`, PATHEXT: ".COM;.EXE;.BAT;.CMD" }, platform: "win32", home: tempDir("home"), which: windowsWhich() });
    expect(state("auggie", detections)).toMatchObject({ state: "installed", found: win32.join(npm, "auggie.cmd") });
    expect(state("codex", detections).state).toBe("not-found");
    expect(state("codex", detections).installHint).toBe("npm.cmd install -g @agentclientprotocol/codex-acp");
  });
});
