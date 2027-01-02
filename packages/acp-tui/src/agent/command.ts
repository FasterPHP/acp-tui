// What acp-tui knows about the harnesses it suggests (configured-harnesses, design D2 and D7).
// There are no built-in harnesses: a harness works only through an `agent_servers` entry
// (Marcus, 21 October 2026), and the default configuration has one, `auggie`
// (src/agent/examples.ts `DEFAULT_AGENT_SERVERS`), read as if written when the user has no file.
// This module keeps the constants the examples and the hints by program (src/agent/hints.ts) share.
//
// The Claude adapter: an exact version, the one acp-tui was checked with against the real adapter
// (0.120.1 on 2 January 2027), never `@latest`, so nobody runs a release unseen. It is raised
// before a release of acp-tui, once the newest release at least 3 days old has passed the check.
// The `claude` example runs it as `bunx --bun <package>`: `--bun` runs the adapter under Bun even
// though its bin starts with `#!/usr/bin/env node`, because the `node` on a user's PATH may be a
// shim that cannot see the package (on Marcus's Mac it runs Node in a Docker container, so the
// adapter failed with "Cannot find module", 13 October 2026). The launcher puts `~/.bun/bin` on
// the PATH, so `bunx` is found there.

/** The Claude adapter's npm package, without a version; also the name it reports in `initialize`. */
export const CLAUDE_ADAPTER_PACKAGE_NAME = "@agentclientprotocol/claude-agent-acp";

/** The adapter version acp-tui was checked with. */
export const CLAUDE_ADAPTER_VERSION = "0.120.1";

/** The versions the `claude` example ran in earlier releases of acp-tui: when CLAUDE_ADAPTER_VERSION
 *  is raised, the old one goes here, so setup still knows the example in files written before. */
export const EARLIER_CLAUDE_ADAPTER_VERSIONS: readonly string[] = ["0.94.0"];

/** The pinned claude-agent-acp package the `claude` example runs. */
export const CLAUDE_AGENT_PACKAGE = `${CLAUDE_ADAPTER_PACKAGE_NAME}@${CLAUDE_ADAPTER_VERSION}`;

/** The adapter's program, when the user has installed it (npm puts it on the PATH). */
export const CLAUDE_ADAPTER_PROGRAM = "claude-agent-acp";

/** How to install the Claude adapter as a program of the user's own (`npm.cmd` on Windows). */
export function claudeAdapterInstallHint(platform: NodeJS.Platform = process.platform): string {
  return `${npmProgram("npm", platform)} install -g ${CLAUDE_ADAPTER_PACKAGE_NAME}`;
}

/** The exact adapter version an argument fixes (`<package>@0.94.0`), or null (a tag, a range, none). */
export function fixedClaudeAdapterVersion(arg: string): string | null {
  const prefix = `${CLAUDE_ADAPTER_PACKAGE_NAME}@`;
  if (!arg.startsWith(prefix)) return null;
  const version = arg.slice(prefix.length);
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) ? version : null;
}

/** The `claude` example's command, the same on every machine: `bunx`, found on the PATH. */
export const CLAUDE_EXAMPLE_COMMAND: readonly string[] = ["bunx", "--bun", CLAUDE_AGENT_PACKAGE];

/** The `claude` example's start-up timeout: its `bunx` may download the adapter first. */
export const CLAUDE_STARTUP_TIMEOUT_SECONDS = 120;

/** An npm-installed program as a command the user types: on Windows its `.cmd` shim (`npm.cmd`,
 *  `auggie.cmd`), since PowerShell prefers the `.ps1` shim beside it, which the default execution
 *  policy refuses to run ("running scripts is disabled on this system"). */
function npmProgram(name: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? `${name}.cmd` : name;
}

/** The command that logs in to Auggie 0.x: `auggie login`, or `auggie.cmd login` on Windows. It is
 *  also what acp-tui suggests for an `auggie` program before it knows the generation (the profile's
 *  command, src/agent/harness-profiles.ts, replaces it once `initialize` has answered). */
export function auggieLoginCommand(platform: NodeJS.Platform = process.platform): string {
  return `${npmProgram("auggie", platform)} login`;
}

/** The command that logs in to Auggie 1.x: `auggie auth login`, or `auggie.cmd auth login` on Windows. */
export function auggieAuthLoginCommand(platform: NodeJS.Platform = process.platform): string {
  return `${npmProgram("auggie", platform)} auth login`;
}

/** How to install Auggie: the current line (1.x, Node 20.6 or later) and its login, then how to stay
 *  on 0.x (`v0-release`) and its login; `npm.cmd` and `auggie.cmd` on Windows. */
export function auggieInstallHint(platform: NodeJS.Platform = process.platform): string {
  const npm = npmProgram("npm", platform);
  return `${npm} install -g @augmentcode/auggie (Node 20.6 or later), then run ${auggieAuthLoginCommand(platform)}; to stay on Auggie 0.x: ${npm} install -g @augmentcode/auggie@v0-release, then run ${auggieLoginCommand(platform)}`;
}

/** How to install OpenCode: its 2.x line is published as `@opencode/cli`; the older `opencode-ai`
 *  package stops at 1.19.3. `npm.cmd` on Windows. */
export function opencodeInstallHint(platform: NodeJS.Platform = process.platform): string {
  return `${npmProgram("npm", platform)} install -g @opencode/cli, or see opencode.ai/docs`;
}

/** How to install Antigravity CLI (`agy`): its own install scripts (antigravity.google/docs/getting-started,
 *  read 28 November 2026), `curl ... | bash` on Linux and macOS and `irm ... | iex` in PowerShell. The
 *  program is a native binary (the Windows install puts it in `%LOCALAPPDATA%\agy\bin`), not an npm shim. */
export function agyInstallHint(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32"
    ? "irm https://antigravity.google/cli/install.ps1 | iex"
    : "curl -fsSL https://antigravity.google/cli/install.sh | bash";
}

/** How to install codex-acp, the ACP adapter for OpenAI Codex: `npm install -g
 *  @agentclientprotocol/codex-acp` (`npm.cmd` on Windows). It logs in through Codex itself, so
 *  there is no login hint until a real run shows how a missing login is reported. */
export function codexAcpInstallHint(platform: NodeJS.Platform = process.platform): string {
  return `${npmProgram("npm", platform)} install -g @agentclientprotocol/codex-acp`;
}

/** How to install pi-acp, the ACP adapter for the pi coding agent (`npm.cmd` on Windows). Only
 *  setup's detection names it, for pi found without its adapter. */
export function piAcpInstallHint(platform: NodeJS.Platform = process.platform): string {
  return `${npmProgram("npm", platform)} install -g pi-acp`;
}

/** The command that logs in to Antigravity CLI: `agy acp --login` (or sign in once in an interactive `agy`). */
export const AGY_LOGIN_COMMAND = "agy acp --login";

/** Auggie's install hint as Linux and macOS give it, for the default file's description of the entry. */
export const AUGGIE_INSTALL_HINT = auggieInstallHint("linux");

/** OpenCode's install hint as Linux and macOS give it, for the default file's description of the entry. */
export const OPENCODE_INSTALL_HINT = opencodeInstallHint("linux");

/** Antigravity CLI's install hint as Linux and macOS give it, for the default file's description of the entry. */
export const AGY_INSTALL_HINT = agyInstallHint("linux");

/** The Claude adapter runs through `bunx`, which comes with Bun. */
export const BUN_INSTALL_HINT = "Bun from bun.sh, which provides bunx";

/** Seconds a start-up may stay silent unless the entry or `agent_startup_timeout_seconds` says otherwise. */
export const DEFAULT_STARTUP_TIMEOUT_SECONDS = 30;

/** The name `default_agent_server` took when a file did not set it, before install-harness-choice
 *  (Marcus, 28 November 2026: no default harness). A file written before then with several entries,
 *  one of them `auggie`, and no `default_agent_server` still launches `auggie`, so an existing
 *  configuration is unaffected. Nothing is launched by it unless an entry of that name exists. */
export const LEGACY_DEFAULT_HARNESS = "auggie";
