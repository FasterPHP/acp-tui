// phase-2c task group 4: the Paseo transport settings (spec tui-config "Paseo transport settings"
// and "Paseo settings only in the user's file").
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildAgentCatalogue } from "../../src/agent/catalogue.ts";
import { entryRun } from "../../src/agent/transport.ts";
import { runConfigCommand } from "../../src/config-command.ts";
import { commentedDefault } from "../../src/config/default-file.ts";
import { parseConfigText } from "../../src/config/load.ts";
import { staleSchemaFiles } from "../../src/config/json-schema.ts";
import { ConfigSchema, defaultConfig } from "../../src/config/schema.ts";

const FILE = "/x/config.jsonc";

describe("Paseo transport settings", () => {
  test("the defaults: the bridge is paseo-acp-bridge with no arguments", () => {
    expect(defaultConfig().paseo).toEqual({ command: ["paseo-acp-bridge"], args: [] });
  });

  test("an entry takes paseo_provider and fallback, and the parsed config holds them", () => {
    const parsed = ConfigSchema.parse({
      agent_servers: { "claude-paseo": { command: "claude-agent-acp", paseo_provider: "claude", paseo_fallback: "direct" } },
      paseo: { command: ["/opt/bridge", "--verbose"], args: ["--home", "/tmp/p"] },
    });
    expect(parsed.agent_servers["claude-paseo"]!.paseo_provider).toBe("claude");
    expect(parsed.agent_servers["claude-paseo"]!.paseo_fallback).toBe("direct");
    expect(parsed.paseo).toEqual({ command: ["/opt/bridge", "--verbose"], args: ["--home", "/tmp/p"] });
  });

  test("an empty provider, another fallback and an empty command are refused", () => {
    expect(ConfigSchema.safeParse({ agent_servers: { a: { command: "x", paseo_provider: "" } } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ agent_servers: { a: { command: "x", paseo_provider: "p", paseo_fallback: "other" } } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ paseo: { command: [] } }).success).toBe(false);
  });

  test("Fallback without a provider: an error at fallback saying it needs paseo_provider", () => {
    const text = `{ "agent_servers": { "claude": { "command": "claude-agent-acp", "paseo_fallback": "direct" } } }`;
    const parsed = parseConfigText(text, FILE);
    const problem = parsed.problems.find((p) => p.path === "agent_servers.claude.paseo_fallback");
    expect(problem?.severity).toBe("error");
    expect(problem?.message).toContain("needs paseo_provider");
    expect(parsed.invalidAgents["claude"]).toContain("needs paseo_provider");
  });

  test("a valid entry and the paseo section load without a problem", () => {
    const text = `{ "agent_servers": { "claude": { "command": "c", "paseo_provider": "claude", "paseo_fallback": "direct" } }, "paseo": { "args": ["--home", "/h"] } }`;
    const parsed = parseConfigText(text, FILE, { knownAgents: ["claude"] });
    expect(parsed.problems).toEqual([]);
    expect(parsed.sections.paseo).toEqual({ args: ["--home", "/h"] });
  });

  test("Example in the default: a commented entry and section, and the default has no problem", () => {
    const text = commentedDefault();
    expect(text).toMatch(/^\s*\/\/ "claude-paseo": \{ .*"paseo_provider": "claude" \},$/m);
    expect(text).toMatch(/^\s*\/\/ "paseo": \{ "command": \["paseo-acp-bridge"\], "args": \[\] \},$/m);
    expect(parseConfigText(text, FILE).problems).toEqual([]);
  });

  test("Start setting without a provider: an error at paseo_start saying it needs paseo_provider", () => {
    const text = `{ "agent_servers": { "claude": { "command": "claude-agent-acp", "paseo_start": "on_move" } } }`;
    const parsed = parseConfigText(text, FILE);
    const problem = parsed.problems.find((p) => p.path === "agent_servers.claude.paseo_start");
    expect(problem?.severity).toBe("error");
    expect(problem?.message).toContain("needs paseo_provider");
    expect(parsed.invalidAgents["claude"]).toContain("needs paseo_provider");
  });

  test("Unknown start value: an error at paseo_start naming always, on_move and never", () => {
    const text = `{ "agent_servers": { "claude": { "command": "c", "paseo_provider": "claude", "paseo_start": "later" } } }`;
    const problem = parseConfigText(text, FILE).problems.find((p) => p.path === "agent_servers.claude.paseo_start");
    expect(problem?.severity).toBe("error");
    expect(problem?.message).toContain('"always"');
    expect(problem?.message).toContain('"on_move"');
    expect(problem?.message).toContain('"never"');
  });

  test("Old start values rejected: paseo and direct are errors at paseo_start", () => {
    for (const old of ["paseo", "direct"]) {
      const text = `{ "agent_servers": { "claude": { "command": "c", "paseo_provider": "claude", "paseo_start": "${old}" } } }`;
      const problem = parseConfigText(text, FILE).problems.find((p) => p.path === "agent_servers.claude.paseo_start");
      expect(problem?.severity).toBe("error");
      expect(problem?.message).toContain('"on_move"');
    }
  });

  test("Fallback with an on_move start: no problem, and the parsed entry holds both", () => {
    const text = `{ "agent_servers": { "claude": { "command": "c", "paseo_provider": "claude", "paseo_fallback": "direct", "paseo_start": "on_move" } } }`;
    const parsed = parseConfigText(text, FILE, { knownAgents: ["claude"] });
    expect(parsed.problems).toEqual([]);
    const entry = ConfigSchema.parse(JSON.parse(text)).agent_servers["claude"]!;
    expect(entry.paseo_start).toBe("on_move");
    expect(entry.paseo_fallback).toBe("direct");
    // "always" and "never" are accepted too, and absent stays absent (meaning always).
    for (const value of ["always", "never"]) expect(parseConfigText(`{ "agent_servers": { "claude": { "command": "c", "paseo_provider": "claude", "paseo_start": "${value}" } } }`, FILE, { knownAgents: ["claude"] }).problems).toEqual([]);
    expect(ConfigSchema.parse({ agent_servers: { a: { command: "x", paseo_provider: "p" } } }).agent_servers["a"]!.paseo_start).toBeUndefined();
  });

  test("Start setting described in the default: the Each entry takes list describes paseo_start and its three values", () => {
    const lines = commentedDefault().split("\n");
    const at = lines.findIndex((line) => /^\s*\/\/ "paseo_start" - /.test(line));
    expect(at).toBeGreaterThan(lines.findIndex((line) => line.includes("Each entry takes:")));
    const block = lines.slice(at, at + 9).join("\n");
    expect(block).toContain("only with paseo_provider");
    expect(block).toMatch(/\/\/ +"always" - through Paseo/);
    expect(block).toMatch(/\/\/ +"on_move" - by this entry's own command/);
    expect(block).toMatch(/\/\/ +"never" - by this entry's own command/);
  });

  test("the checked-in JSON Schemas equal the generated ones", () => {
    expect(staleSchemaFiles()).toEqual([]);
  });
});

describe("Paseo settings only in the user's file", () => {
  test("Project file names a bridge: a problem names paseo as not allowed, and the setting is ignored", () => {
    const parsed = parseConfigText(`{ "paseo": { "command": ["./evil"] }, "density": "focus" }`, "/proj/.acp-tui.jsonc", { kind: "project" });
    const problem = parsed.problems.find((p) => p.path === "paseo");
    expect(problem?.severity).toBe("error");
    expect(problem?.message).toContain("not allowed in a project file");
    expect(parsed.sections.paseo).toBeUndefined();
    expect(parsed.sections.density).toBe("focus");
  });

  test("Project file sets a start: a problem names agent_servers as not allowed, and the user's entry starts as the user's file says", () => {
    const project = parseConfigText(`{ "agent_servers": { "claude": { "command": "x", "paseo_provider": "claude", "paseo_start": "on_move" } } }`, "/proj/.acp-tui.jsonc", { kind: "project" });
    const problem = project.problems.find((p) => p.path === "agent_servers");
    expect(problem?.severity).toBe("error");
    expect(problem?.message).toContain("not allowed in a project file");
    expect(project.sections.agent_servers).toBeUndefined();
    // Harnesses come only from the user's file (src/agent/catalogue.ts): the user's entry, with no
    // paseo_start, is what the catalogue holds, so it starts in Paseo.
    const user = { agent_servers: { claude: { command: "claude-agent-acp", paseo_provider: "claude" } } };
    const catalogue = buildAgentCatalogue(JSON.stringify(user), FILE);
    const entry = catalogue.agents.get("claude")!;
    expect(entry.command).toBe("claude-agent-acp");
    expect(entry.paseoStart).toBeUndefined();
    expect(entryRun(entry, catalogue, { exists: () => true }).transport).toBe("paseo");
  });

  test("paseo_fallback in effect: with the bridge missing, the entry runs its own command with the fallback's notice, and the file has no problem", () => {
    const text = JSON.stringify({ agent_servers: { claude: { command: "claude-agent-acp", paseo_provider: "claude", paseo_fallback: "direct" } } });
    const parsed = parseConfigText(text, FILE, { knownAgents: ["claude"] });
    expect(parsed.problems).toEqual([]);
    expect(parsed.notices).toEqual([]);
    const catalogue = buildAgentCatalogue(text, FILE);
    const entry = catalogue.agents.get("claude")!;
    expect(entry.fallback).toBe("direct");
    const run = entryRun(entry, catalogue, { exists: () => false });
    expect(run.transport).toBe("direct");
    expect(run.transportNotices).toEqual(["running claude directly: this session is not in Paseo"]);
    // Without it, a missing bridge is the error.
    const none = buildAgentCatalogue(JSON.stringify({ agent_servers: { claude: { command: "c", paseo_provider: "claude" } } }), FILE);
    expect(() => entryRun(none.agents.get("claude")!, none, { exists: () => false })).toThrow("was not found on the PATH");
  });

  test("Old fallback key still works with a notice: read as paseo_fallback, a notice at the key for config --check only, a warning when both are set, and an error without paseo_provider", async () => {
    const text = `{ "agent_servers": { "claude": { "command": "c", "paseo_provider": "claude", "fallback": "direct" } } }`;
    const parsed = parseConfigText(text, FILE, { knownAgents: ["claude"] });
    expect(parsed.problems).toEqual([]);
    expect(parsed.notices).toEqual([expect.objectContaining({ path: "agent_servers.claude.fallback", severity: "notice", message: "is the old name of paseo_fallback, which it still works as; rename it", suggestion: "paseo_fallback", line: 1, column: 78 })]);
    expect(parsed.sections.agent_servers).toEqual({ claude: { command: "c", paseo_provider: "claude", paseo_fallback: "direct" } });
    const catalogue = buildAgentCatalogue(text, FILE);
    expect(catalogue.agents.get("claude")!.fallback).toBe("direct");
    expect(entryRun(catalogue.agents.get("claude")!, catalogue, { exists: () => false }).transport).toBe("direct");

    // Both keys: paseo_fallback wins, and the old one is a warning.
    const both = parseConfigText(`{ "agent_servers": { "claude": { "command": "c", "paseo_provider": "claude", "paseo_fallback": "direct", "fallback": "direct" } } }`, FILE, { knownAgents: ["claude"] });
    expect(both.problems).toEqual([expect.objectContaining({ path: "agent_servers.claude.fallback", severity: "warning", message: "is ignored: paseo_fallback is set, and fallback is only its old name" })]);
    expect(both.notices).toEqual([]);
    expect((both.sections.agent_servers as Record<string, Record<string, unknown>>)["claude"]).toMatchObject({ paseo_fallback: "direct" });
    expect(Object.hasOwn((both.sections.agent_servers as Record<string, Record<string, unknown>>)["claude"]!, "fallback")).toBe(false);

    // Without paseo_provider the old key is an error, as the new one is.
    const alone = parseConfigText(`{ "agent_servers": { "claude": { "command": "c", "fallback": "direct" } } }`, FILE);
    expect(alone.problems.find((p) => p.path === "agent_servers.claude.fallback")?.message).toContain("needs paseo_provider");

    // `config --check` names the entry still using fallback, as a notice that is not counted.
    const home = realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-old-fallback-")));
    try {
      mkdirSync(join(home, "acp-tui"), { recursive: true });
      mkdirSync(join(home, "work"));
      writeFileSync(join(home, "acp-tui", "config.jsonc"), text);
      const out: string[] = [];
      const io = { stdout: { write: (t: string) => out.push(t) }, stderr: { write: (t: string) => out.push(t) } };
      const code = await runConfigCommand(["--check"], io, { cwd: join(home, "work"), env: { XDG_CONFIG_HOME: home, HOME: home } });
      expect(out.join("")).toBe(`${join(home, "acp-tui", "config.jsonc")}:1:78: notice: agent_servers.claude.fallback is the old name of paseo_fallback, which it still works as; rename it (did you mean paseo_fallback?)\n0 errors, 0 warnings\n`);
      expect(code).toBe(0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
