// Install and login hints by program (configured-harnesses, spec tui-agent-session "Harness program
// not installed" and "Harness needs a login"): the program is the command's base name, or the
// Claude adapter's package among the arguments, whatever the entry is called.
import { describe, expect, test } from "bun:test";
import { AUGGIE_INSTALL_HINT, BUN_INSTALL_HINT, AGY_INSTALL_HINT, codexAcpInstallHint, OPENCODE_INSTALL_HINT } from "../../src/agent/command.ts";
import { CLAUDE_ADAPTER_PACKAGE_NAME, commandBaseName, hintsFor, PROGRAM_HINTS, programHints, programOf } from "../../src/agent/hints.ts";

describe("commandBaseName", () => {
  test("a bare name is itself; a path gives its last component, on Linux and macOS", () => {
    expect(commandBaseName("auggie", "linux")).toBe("auggie");
    expect(commandBaseName("/usr/local/bin/auggie", "linux")).toBe("auggie");
    expect(commandBaseName("./bin/opencode", "darwin")).toBe("opencode");
  });

  test("on Linux a backslash is part of the name and the case and extension are kept", () => {
    expect(commandBaseName("a\\b", "linux")).toBe("a\\b");
    expect(commandBaseName("Auggie.cmd", "linux")).toBe("Auggie.cmd");
  });

  test("on Windows a program extension is stripped, the name is lower-cased and both separators count", () => {
    expect(commandBaseName("auggie.cmd", "win32")).toBe("auggie");
    expect(commandBaseName("C:\\Users\\u\\AppData\\Roaming\\npm\\Auggie.CMD", "win32")).toBe("auggie");
    expect(commandBaseName("C:/tools/OpenCode.exe", "win32")).toBe("opencode");
    expect(commandBaseName("opencode.bat", "win32")).toBe("opencode");
    expect(commandBaseName("auggie.ps1", "win32")).toBe("auggie");
    expect(commandBaseName("AUGGIE", "win32")).toBe("auggie");
    expect(commandBaseName("agent.txt", "win32")).toBe("agent.txt");
  });
});

describe("programOf", () => {
  test("the Claude adapter's package among the arguments, with or without a version, whatever runs it", () => {
    expect(programOf("bunx", ["--bun", CLAUDE_ADAPTER_PACKAGE_NAME], "linux")).toBe("claude-agent-acp");
    expect(programOf("bunx", ["--bun", `${CLAUDE_ADAPTER_PACKAGE_NAME}@0.94.0`], "linux")).toBe("claude-agent-acp");
    expect(programOf("npx", ["-y", `${CLAUDE_ADAPTER_PACKAGE_NAME}@latest`], "linux")).toBe("claude-agent-acp");
  });

  test("a package that only starts with the adapter's name is not the adapter", () => {
    expect(programOf("bunx", [`${CLAUDE_ADAPTER_PACKAGE_NAME}-fork`], "linux")).toBe("bunx");
  });

  test("otherwise the command's base name", () => {
    expect(programOf("/opt/auggie", ["--acp"], "linux")).toBe("auggie");
    expect(programOf("opencode", ["acp"], "linux")).toBe("opencode");
  });
});

describe("hintsFor", () => {
  test("auggie and opencode by command, each with an install and a login hint", () => {
    expect(hintsFor("auggie", ["--acp"], "linux")).toEqual({ shortName: "auggie", installHint: AUGGIE_INSTALL_HINT, loginHint: "auggie login" });
    expect(hintsFor("/x/opencode", ["acp"], "linux")).toEqual({ shortName: "opencode", installHint: OPENCODE_INSTALL_HINT, loginHint: "opencode auth login" });
  });

  test("on Windows the npm programs are named by their .cmd shims, which PowerShell's default execution policy runs; Linux and macOS are unchanged", () => {
    expect(hintsFor("C:\\npm\\auggie.cmd", ["--acp"], "win32")).toEqual({
      shortName: "auggie",
      installHint: "npm.cmd install -g @augmentcode/auggie (Node 20.6 or later), then run auggie.cmd auth login; to stay on Auggie 0.x: npm.cmd install -g @augmentcode/auggie@v0-release, then run auggie.cmd login",
      loginHint: "auggie.cmd login",
    });
    expect(hintsFor("opencode", ["acp"], "win32")).toEqual({ shortName: "opencode", installHint: "npm.cmd install -g @opencode/cli, or see opencode.ai/docs", loginHint: "opencode auth login" });
    expect(hintsFor("auggie", ["--acp"], "darwin")).toEqual({
      shortName: "auggie",
      installHint: "npm install -g @augmentcode/auggie (Node 20.6 or later), then run auggie auth login; to stay on Auggie 0.x: npm install -g @augmentcode/auggie@v0-release, then run auggie login",
      loginHint: "auggie login",
    });
    expect(hintsFor("opencode", ["acp"], "darwin").installHint).toBe("npm install -g @opencode/cli, or see opencode.ai/docs");
    expect(PROGRAM_HINTS).toEqual(programHints(process.platform));
  });

  test("the Auggie install hint names 1.x with its login, and 0.x by v0-release with its login, never a pinned 0.36.0", () => {
    const hint = hintsFor("auggie", ["--acp"], "linux").installHint!;
    for (const part of ["npm install -g @augmentcode/auggie ", "Node 20.6 or later", "auggie auth login", "@augmentcode/auggie@v0-release", "auggie login"]) expect(hint).toContain(part);
    expect(hint).not.toContain("0.36.0");
  });

  test("the Claude adapter has an install hint (Bun) and no login hint", () => {
    const hints = hintsFor("bunx", ["--bun", `${CLAUDE_ADAPTER_PACKAGE_NAME}@0.94.0`], "linux");
    expect(hints).toEqual({ shortName: "claude", installHint: BUN_INSTALL_HINT });
    // As a program of the user's own, what is missing is the adapter, not Bun.
    expect(hintsFor("claude-agent-acp", [], "linux")).toEqual({ shortName: "claude", installHint: "npm install -g @agentclientprotocol/claude-agent-acp" });
    expect(hintsFor("C:\\npm\\claude-agent-acp.cmd", [], "win32").installHint).toBe("npm.cmd install -g @agentclientprotocol/claude-agent-acp");
    expect(hints.loginHint).toBeUndefined();
  });

  test("agy: the install script for the platform and agy acp --login as its login command", () => {
    expect(hintsFor("agy", ["acp"], "linux")).toEqual({ shortName: "agy", installHint: AGY_INSTALL_HINT, loginHint: "agy acp --login" });
    expect(AGY_INSTALL_HINT).toBe("curl -fsSL https://antigravity.google/cli/install.sh | bash");
    const win = hintsFor("C:\\Users\\u\\AppData\\Local\\agy\\bin\\agy.exe", ["acp"], "win32");
    expect(win.installHint).toBe("irm https://antigravity.google/cli/install.ps1 | iex");
    expect(win.loginHint).toBe("agy acp --login");
  });

  test("codex-acp: the adapter's npm package as its install hint (npm.cmd on Windows), short name codex, login hint codex login", () => {
    expect(hintsFor("codex-acp", [], "linux")).toEqual({ shortName: "codex", installHint: "npm install -g @agentclientprotocol/codex-acp", loginHint: "codex login" });
    expect(hintsFor("C:\\Users\\u\\AppData\\Roaming\\npm\\codex-acp.cmd", [], "win32")).toEqual({ shortName: "codex", installHint: "npm.cmd install -g @agentclientprotocol/codex-acp", loginHint: "codex login" });
    expect(codexAcpInstallHint("darwin")).toBe("npm install -g @agentclientprotocol/codex-acp");
    expect(hintsFor("codex", [], "linux")).toEqual({});
  });

  test("cursor-agent: short name cursor, login hint cursor-agent login, no install hint", () => {
    expect(hintsFor("cursor-agent", ["acp"], "linux")).toEqual({ shortName: "cursor", loginHint: "cursor-agent login" });
    expect(hintsFor("C:\\Users\\u\\bin\\cursor-agent.cmd", ["acp"], "win32")).toEqual({ shortName: "cursor", loginHint: "cursor-agent login" });
  });

  test("an unknown program, or one only named like a known one, has none", () => {
    expect(hintsFor("my-auggie", ["--acp"], "linux")).toEqual({});
    expect(hintsFor("qwen", ["--acp"], "linux")).toEqual({});
    expect(hintsFor("auggie-wrapper", [], "linux")).toEqual({});
  });
});
