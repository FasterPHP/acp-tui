// phase-2c task group 4: the Paseo transport settings (spec tui-config "Paseo transport settings"
// and "Paseo settings only in the user's file").
import { describe, expect, test } from "bun:test";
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
});
