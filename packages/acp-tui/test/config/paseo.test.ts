// phase-2c task group 4: the Paseo transport settings (spec tui-config "Paseo transport settings"
// and "Paseo settings only in the user's file").
import { describe, expect, test } from "bun:test";
import { buildAgentCatalogue } from "../../src/agent/catalogue.ts";
import { entryRun } from "../../src/agent/transport.ts";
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
      agent_servers: { "claude-paseo": { command: "claude-agent-acp", paseo_provider: "claude", fallback: "direct" } },
      paseo: { command: ["/opt/bridge", "--verbose"], args: ["--home", "/tmp/p"] },
    });
    expect(parsed.agent_servers["claude-paseo"]!.paseo_provider).toBe("claude");
    expect(parsed.agent_servers["claude-paseo"]!.fallback).toBe("direct");
    expect(parsed.paseo).toEqual({ command: ["/opt/bridge", "--verbose"], args: ["--home", "/tmp/p"] });
  });

  test("an empty provider, another fallback and an empty command are refused", () => {
    expect(ConfigSchema.safeParse({ agent_servers: { a: { command: "x", paseo_provider: "" } } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ agent_servers: { a: { command: "x", paseo_provider: "p", fallback: "other" } } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ paseo: { command: [] } }).success).toBe(false);
  });

  test("Fallback without a provider: an error at fallback saying it needs paseo_provider", () => {
    const text = `{ "agent_servers": { "claude": { "command": "claude-agent-acp", "fallback": "direct" } } }`;
    const parsed = parseConfigText(text, FILE);
    const problem = parsed.problems.find((p) => p.path === "agent_servers.claude.fallback");
    expect(problem?.severity).toBe("error");
    expect(problem?.message).toContain("needs paseo_provider");
    expect(parsed.invalidAgents["claude"]).toContain("needs paseo_provider");
  });

  test("a valid entry and the paseo section load without a problem", () => {
    const text = `{ "agent_servers": { "claude": { "command": "c", "paseo_provider": "claude", "fallback": "direct" } }, "paseo": { "args": ["--home", "/h"] } }`;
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
    const text = `{ "agent_servers": { "claude": { "command": "c", "paseo_provider": "claude", "fallback": "direct", "paseo_start": "on_move" } } }`;
    const parsed = parseConfigText(text, FILE, { knownAgents: ["claude"] });
    expect(parsed.problems).toEqual([]);
    const entry = ConfigSchema.parse(JSON.parse(text)).agent_servers["claude"]!;
    expect(entry.paseo_start).toBe("on_move");
    expect(entry.fallback).toBe("direct");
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
});
