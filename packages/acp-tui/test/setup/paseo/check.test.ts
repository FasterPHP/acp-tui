// The checks of `acp-tui setup paseo` (setup-paseo-and-npm, task 4.2 and 4.3; spec tui-paseo-setup
// "Paseo checks", "Install and start lines for what is missing" and "Daemon checked through the
// bridge"): against a stub bridge running fake-agent `paseo`, stubs that record being run, a
// Bun-style symlinked bin and, with win32 injected, an npm-style `.cmd`. The real 10 s bound is in
// check.timing.test.ts.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, win32 } from "node:path";
import type { WhichFunction } from "../../../src/agent/which.ts";
import { bridgeMissingLines, checkBlock, checkPaseo, desktopInstalled, everythingPresent } from "../../../src/setup/paseo/check.ts";
import { WINDOWS } from "../../windows.ts";
import { paseoWorld } from "./world.ts";

/** Windows' lookup as `Bun.which` does it there (PATHEXT on each `;`-separated entry), on any platform. */
function windowsWhich(pathext = ".COM;.EXE;.BAT;.CMD"): WhichFunction {
  return (name, { PATH }) => {
    for (const dir of PATH.split(";").filter((d) => d !== "")) {
      for (const ext of pathext.split(";")) if (existsSync(join(dir, `${name}${ext.toLowerCase()}`))) return win32.join(dir, `${name}${ext.toLowerCase()}`);
    }
    return null;
  };
}

// Skipped on Windows: #!/bin/sh stubs (the .cmd lookup is covered below with win32 injected).
describe.skipIf(WINDOWS)("Paseo checks", () => {
  test("Everything present: the paseo path, the bridge path and the daemon running at 127.0.0.1:7777; the stub paseo has not run", async () => {
    const w = paseoWorld();
    const paseo = w.stub("paseo");
    const bridge = w.bridge(["--paseo-target", "127.0.0.1:7777"]);
    const check = await checkPaseo({ env: w.env, platform: "linux" });
    expect(check.cli).toBe(paseo);
    expect(check.bridge).toBe(bridge);
    expect(check.daemon.state).toBe("connected");
    expect(everythingPresent(check)).toBe(true);
    const block = checkBlock(check);
    // Components block heading: the paseo, bridge and daemon rows under it.
    expect(block.slice(0, 4)).toEqual(["Paseo components detected:", `  paseo     ${paseo}`, `  bridge    ${bridge}`, "  daemon    running at 127.0.0.1:7777"]);
    expect(block).toContain(`  paseo     ${paseo}`);
    expect(block).toContain(`  bridge    ${bridge}`);
    expect(block).toContain("  daemon    running at 127.0.0.1:7777");
    expect(w.ran()).toBe(false);
  });

  test("Providers from the daemon: connected with claude and opencode, the bridge asked for its providers once and ended before the check returns", async () => {
    const w = paseoWorld();
    w.bridge(["--paseo-providers", "claude:Claude,opencode:OpenCode:unavailable"]);
    const check = await checkPaseo({ env: w.env, platform: "linux" });
    expect(check.daemon.state).toBe("connected");
    if (check.daemon.state !== "connected") return;
    expect(check.daemon.providers).toEqual([
      { id: "claude", label: "Claude", status: "ready" },
      { id: "opencode", label: "OpenCode", status: "unavailable" },
    ]);
    expect(w.methods().filter((m) => m === "_paseo/providers/list")).toHaveLength(1);
    expect(w.bridgeAlive()).toBe(false);
    // Only available providers listed: opencode, unavailable, is left out.
    expect(checkBlock(check).slice(-3)).toEqual(["", "Available providers:", "  claude"]);
  });

  test("Only available providers listed: none available gives one row none; a daemon that did not list them gives no providers block", async () => {
    const w = paseoWorld();
    w.bridge(["--paseo-providers", "claude:Claude:unavailable,codex:Codex:error"]);
    const check = await checkPaseo({ env: w.env, platform: "linux" });
    expect(checkBlock(check).slice(-3)).toEqual(["", "Available providers:", "  none"]);
    const down = paseoWorld();
    down.bridge(["--paseo-daemon", "down"]);
    expect(checkBlock(await checkPaseo({ env: down.env, platform: "linux" }))).not.toContain("Available providers:");
  });

  test("the daemon's provider names are sanitised before they are shown: an escape sequence in a label or ID reaches neither the block nor the result", async () => {
    const w = paseoWorld();
    w.bridge(["--paseo-providers", "claude:Cla\u001b[31mude,co\u001b]0;x\u0007dex"]);
    const check = await checkPaseo({ env: w.env, platform: "linux" });
    if (check.daemon.state !== "connected") throw new Error(check.daemon.state);
    const text = JSON.stringify(check.daemon.providers) + checkBlock(check).join("\n");
    expect(text).not.toContain("\u001b");
    expect(text).not.toContain("\u0007");
  });

  test("Daemon down: Paseo is not running with the bridge's start command; the providers are not asked", async () => {
    const w = paseoWorld();
    w.bridge(["--paseo-daemon", "down", "--paseo-start-command", "paseo daemon start --home /tmp/x"]);
    const check = await checkPaseo({ env: w.env, platform: "linux" });
    expect(check.daemon.state).toBe("unreachable");
    expect(everythingPresent(check)).toBe(false);
    const block = checkBlock(check);
    expect(block).toContain("  daemon    Paseo is not running (127.0.0.1:6767)");
    expect(block).toContain("    start it with: paseo daemon start --home /tmp/x");
    expect(w.methods()).not.toContain("_paseo/providers/list");
    expect(w.bridgeAlive()).toBe(false);
  });

  test("Daemon down, Paseo Desktop installed as the bridge says: open Paseo Desktop after the start command, and Paseo counts as installed", async () => {
    const w = paseoWorld();
    w.bridge(["--paseo-daemon", "down", "--paseo-desktop"]);
    const check = await checkPaseo({ env: w.env, platform: "linux" });
    expect(check.desktop).toBe(true);
    const block = checkBlock(check);
    expect(block).toContain("  paseo     Paseo Desktop is installed");
    expect(block).toContain("    or open Paseo Desktop");
  });

  test("Bridge hangs: with the bound injected, the bridge did not answer, has been ended, and is treated as a daemon that does not answer", async () => {
    const w = paseoWorld();
    w.bridge([], { hang: true });
    const check = await checkPaseo({ env: w.env, platform: "linux", timeoutMs: 1000 });
    expect(check.daemon).toEqual({ state: "no-answer", seconds: 1 });
    expect(w.bridgeAlive()).toBe(false);
    expect(checkBlock(check)).toContain("  daemon    not checked: the bridge did not answer in 1 s");
    expect(everythingPresent(check)).toBe(false);
  });

  test("Bridge missing: the block says it was not found, the daemon is not checked, and the lines say to install it first", async () => {
    const w = paseoWorld();
    w.stub("paseo");
    const check = await checkPaseo({ env: w.env, platform: "linux" });
    expect(check.bridge).toBeNull();
    expect(check.daemon.state).toBe("not-checked");
    expect(checkBlock(check)).toContain("  bridge    paseo-acp-bridge not found on the PATH");
    expect(bridgeMissingLines(check)).toEqual([
      "paseo-acp-bridge is not installed; install it as below before setup can continue",
      "  bun add -g paseo-acp-bridge",
      "  npm install -g paseo-acp-bridge",
      "then run acp-tui setup paseo again",
    ]);
  });

  test("Paseo missing: npm install -g @getpaseo/cli and Paseo Desktop's download page", async () => {
    const w = paseoWorld();
    const check = await checkPaseo({ env: w.env, platform: "linux" });
    const block = checkBlock(check);
    expect(block).toContain("  paseo     not found on the PATH");
    expect(block).toContain("    install it: npm install -g @getpaseo/cli");
    expect(block).toContain("    or install Paseo Desktop from https://paseo.sh/download");
  });

  test("Programs installed by a package manager: a bridge symlinked into a Bun-style global bin on the PATH is found and named with its path", async () => {
    const w = paseoWorld();
    const store = join(w.home, "bun", "install", "global", "node_modules", "paseo-acp-bridge", "bin");
    mkdirSync(store, { recursive: true });
    const real = w.bridge([], { dir: store });
    const bunBin = join(w.home, ".bun", "bin");
    mkdirSync(bunBin, { recursive: true });
    symlinkSync(real, join(bunBin, "paseo-acp-bridge"));
    const check = await checkPaseo({ env: { ...w.env, PATH: bunBin }, platform: "linux" });
    expect(check.bridge).toBe(join(bunBin, "paseo-acp-bridge"));
    expect(check.daemon.state).toBe("connected");
  });

  test("the bridge named by paseo.command[0], with paseo.args, is the one started", async () => {
    const w = paseoWorld();
    const bridge = w.bridge();
    const check = await checkPaseo({ env: { ...w.env, PATH: "" }, platform: "linux", bridge: { command: [bridge], args: ["--paseo-target", "10.0.0.1:1"] } });
    expect(check.bridge).toBe(bridge);
    if (check.daemon.state !== "connected") throw new Error(check.daemon.state);
    expect(check.daemon.daemon.target).toBe("10.0.0.1:1");
  });
});

describe("Programs installed by a package manager, on Windows (win32 injected)", () => {
  test("an npm-style paseo-acp-bridge.cmd in an npm prefix on the Path is found by PATHEXT and named with its path", async () => {
    const w = paseoWorld();
    const npm = join(w.home, "AppData", "Roaming", "npm");
    mkdirSync(npm, { recursive: true });
    writeFileSync(join(npm, "paseo-acp-bridge.cmd"), "@echo off\r\n");
    writeFileSync(join(npm, "paseo.cmd"), "@echo off\r\n");
    let started: readonly string[] | null = null;
    const check = await checkPaseo({
      env: { Path: `C:\\Windows;${npm}`, PATHEXT: ".COM;.EXE;.BAT;.CMD", USERPROFILE: w.home },
      platform: "win32",
      which: windowsWhich(),
      launch: (command) => {
        started = command;
        throw new Error("not started in this test");
      },
    });
    expect(check.bridge).toBe(win32.join(npm, "paseo-acp-bridge.cmd"));
    expect(check.cli).toBe(win32.join(npm, "paseo.cmd"));
    expect(check.desktop).toBeNull();
    expect(started!).toEqual(["paseo-acp-bridge"]);
    expect(check.daemon).toEqual({ state: "failed", reason: "not started in this test" });
  });
});

describe("Paseo Desktop, by the bridge's rules", () => {
  test("Linux: a paseo*.desktop file under XDG_DATA_HOME or XDG_DATA_DIRS, or paseo-desktop on the PATH; nothing else", () => {
    const w = paseoWorld();
    expect(desktopInstalled({ env: w.env, platform: "linux" })).toBe(false);
    mkdirSync(join(w.env.XDG_DATA_HOME!, "applications"), { recursive: true });
    writeFileSync(join(w.env.XDG_DATA_HOME!, "applications", "paseo-desktop.desktop"), "");
    expect(desktopInstalled({ env: w.env, platform: "linux" })).toBe(true);
    expect(desktopInstalled({ env: { PATH: "/opt/p" }, platform: "linux", exists: (p) => p === join("/opt/p", "paseo-desktop"), list: () => [] })).toBe(true);
  });

  test("macOS: the app bundle in /Applications or ~/Applications; Windows: not checked", () => {
    expect(desktopInstalled({ env: { HOME: "/Users/u" }, platform: "darwin", exists: (p) => p === "/Users/u/Applications/Paseo.app" })).toBe(true);
    expect(desktopInstalled({ env: { HOME: "/Users/u" }, platform: "darwin", exists: () => false })).toBe(false);
    expect(desktopInstalled({ env: {}, platform: "win32" })).toBeNull();
  });
});
