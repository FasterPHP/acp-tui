// install-harness-choice: the harness choice for a new configuration (src/config/harness-choice.ts)
// and the default file rendered with it (commentedDefault's `choice`; spec tui-config "Harness
// choice at install"). Nothing here reads or writes a configuration file.
import { describe, expect, test } from "bun:test";
import { AGENT_EXAMPLES, commentedDefault } from "../../src/config/default-file.ts";
import { harnessChoice, harnessList, isShippedChoice, selectableHarnesses, shippedChoice, splitHarnessNames } from "../../src/config/harness-choice.ts";
import { parseConfigText } from "../../src/config/load.ts";
import { exampleServerEntry } from "../../src/agent/examples.ts";

describe("splitHarnessNames", () => {
  test("a name, a comma-separated list and repeated values, trimmed, first occurrence kept", () => {
    expect(splitHarnessNames(["claude"])).toEqual(["claude"]);
    expect(splitHarnessNames(["claude,codex"])).toEqual(["claude", "codex"]);
    expect(splitHarnessNames(["claude, codex", "auggie,claude"])).toEqual(["claude", "codex", "auggie"]);
  });

  test("an empty item is an error", () => {
    for (const bad of [[""], ["claude,"], ["claude,,codex"], [",claude"]]) expect(() => splitHarnessNames(bad)).toThrow(/separated by commas/);
  });
});

describe("harnessChoice", () => {
  test("the default is --default, else the first name; enabled follows the default file's order", () => {
    expect(harnessChoice(["codex", "claude"])).toEqual({ enabled: ["claude", "codex"], defaultName: "codex" });
    expect(harnessChoice(["codex", "claude"], "claude")).toEqual({ enabled: ["claude", "codex"], defaultName: "claude" });
  });

  test("an unknown name is refused, listing the names it takes", () => {
    expect(() => harnessChoice(["claude", "nope"])).toThrow("unknown harness 'nope'; --harness takes agy, auggie, claude, codex, copilot, cursor, goose, opencode, pi, qwen");
    expect(() => harnessChoice(["x", "y"])).toThrow("unknown harnesses 'x', 'y'");
  });

  test("deepseek, whose entry holds a placeholder path, is not offered", () => {
    expect(selectableHarnesses()).not.toContain("deepseek");
    expect(() => harnessChoice(["deepseek"])).toThrow("unknown harness 'deepseek'");
  });

  test("a default that is not among the names is refused", () => {
    expect(() => harnessChoice(["claude"], "codex")).toThrow("--default codex is not among the harnesses given with --harness (claude)");
  });

  test("the shipped choice is no harness and no default (install-harness-choice D7)", () => {
    expect(shippedChoice()).toEqual({ enabled: [], defaultName: null });
    expect(isShippedChoice({ enabled: [], defaultName: null })).toBe(true);
    expect(isShippedChoice(harnessChoice(["auggie"]))).toBe(false);
    expect(isShippedChoice(harnessChoice(["auggie", "claude"]))).toBe(false);
  });

  test("harnessList joins with commas and a final and", () => {
    expect(harnessList(["claude"])).toBe("claude");
    expect(harnessList(["claude", "codex"])).toBe("claude and codex");
    expect(harnessList(["auggie", "claude", "codex"])).toBe("auggie, claude and codex");
  });
});

const flatOf = (text: string): string => text.split("\n").map((l) => l.replace(/^\s*\/\/ ?/, "")).join(" ");

describe("commentedDefault with a harness choice", () => {
  test("no choice, and the shipped choice, give exactly the default file on each platform", () => {
    for (const platform of ["linux", "darwin", "win32"] as const) {
      expect(commentedDefault(platform, shippedChoice())).toBe(commentedDefault(platform));
      expect(commentedDefault(platform, harnessChoice(["auggie"]))).not.toBe(commentedDefault(platform));
    }
  });

  test("every selectable harness alone loads without problems, with exactly its entry and as the default", () => {
    for (const name of selectableHarnesses()) {
      const text = commentedDefault("linux", harnessChoice([name]));
      const parsed = parseConfigText(text, "/x/config.jsonc", { knownAgents: [] });
      expect(parsed.problems).toEqual([]);
      const example = AGENT_EXAMPLES.find((e) => e.name === name)!;
      expect(parsed.sections.agent_servers).toEqual({ [name]: exampleServerEntry(example.entry) });
      expect(parsed.sections.default_agent_server).toBe(name);
    }
  });

  test("claude and codex with claude the default: both in effect one key per line, auggie an example, and no comment records the choice", () => {
    const text = commentedDefault("linux", harnessChoice(["claude", "codex"], "claude"));
    const parsed = parseConfigText(text, "/x/config.jsonc", { knownAgents: [] });
    expect(parsed.problems).toEqual([]);
    expect(Object.keys(parsed.sections.agent_servers as object)).toEqual(["claude", "codex"]);
    expect(parsed.sections.default_agent_server).toBe("claude");
    const lines = text.split("\n");
    expect(lines).toContain('  "default_agent_server": "claude",');
    expect(lines).toContain('    "codex": {');
    expect(lines).toContain('      "command": "codex-acp",');
    expect(lines).toContain('      "args": []');
    // auggie is commented out and introduced as an example, and so is its workspace alternative.
    const auggie = lines.findIndex((l) => l.startsWith('    // "auggie": {'));
    expect(auggie).toBeGreaterThan(-1);
    expect(lines.slice(auggie - 20, auggie).join(" ")).toContain("Auggie, installed with");
    expect(lines[auggie + 1 + lines.slice(auggie + 1).findIndex((l) => l.startsWith('    // "auggie": {'))]).toContain("/path/to/projects");
    const flat = flatOf(text);
    expect(flat).toContain("The same with a directory; to use it in place of the auggie entry above, comment out or delete that entry and remove the // in front of this line.");
    for (const stale of ["The default harness", "wrote this file", "was written with", "where the default configuration has none", "so this file as printed changes nothing"]) expect(flat).not.toContain(stale);
    expect(flat).toContain("Lines that are not commented out are in effect: edit a value to change that setting. Each holds its built-in default, apart from the harness entries under agent_servers and default_agent_server. A commented-out line shows either the value used while its setting is absent, or an example: remove the // to use it.");
    expect(flat).not.toContain("Example, not active");
    expect(text).toContain("// Claude Code through the claude-agent-acp adapter");
  });

  test("Same comments for any choice: the files for auggie and for claude,codex with default codex differ only in entries, examples and the default line", () => {
    const a = commentedDefault("linux", harnessChoice(["auggie"]));
    const b = commentedDefault("linux", harnessChoice(["claude", "codex"], "codex"));
    const strip = (text: string): string => {
      // The entries (in effect or commented) and the default line go; what is left is the comments.
      const out: string[] = [];
      let inEntry = false;
      for (const l of text.split("\n")) {
        if (/^ {4}"[a-z]+": \{$/.test(l)) inEntry = true;
        if (!inEntry && !/^ {4}\/\/ "[a-z-]+": \{.*\},$/.test(l) && !/^\s*"default_agent_server"/.test(l)) out.push(l);
        if (inEntry && /^ {4}\},$/.test(l)) inEntry = false;
      }
      return out.join("\n").replace(/ {4}\/\/ (Auggie|Claude Code|OpenAI Codex)[^\n]*\n(?: {4}\/\/ [^\n]*\n)*/g, "");
    };
    expect(strip(a)).toBe(strip(b));
  });

  test("Alternative wording: the commented auggie alternative reads the same with auggie in effect and without", () => {
    const sentence = (text: string): string => /The same with a directory; to use it in place of the auggie entry above[^.]*\./.exec(flatOf(text))![0];
    expect(sentence(commentedDefault("linux", harnessChoice(["auggie"])))).toBe(sentence(commentedDefault("linux")));
  });

  test("a second entry in effect starts its comment with a capital and is not called the default", () => {
    const text = commentedDefault("linux", harnessChoice(["claude", "pi"]));
    expect(text).toContain("    // The pi coding agent through pi-acp");
    expect(text).toContain('    "pi": {\n      "command": "pi-acp",\n      "args": []\n    },');
  });

  test("auggie beside another harness keeps its workspace alternative, commented out, after a blank line", () => {
    const text = commentedDefault("linux", harnessChoice(["claude", "auggie"]));
    expect(text).toContain('    "auggie": {\n      "command": "auggie",\n      "args": ["--acp"],\n      "additional_directory_args": ["--add-workspace", "{dir}"]\n    },\n\n    // The same with a directory');
    expect(text).toContain('"additional_directories": ["/path/to/projects"]');
    const parsed = parseConfigText(text, "/x/config.jsonc", { knownAgents: [] });
    expect(parsed.problems).toEqual([]);
    expect(parsed.sections.default_agent_server).toBe("claude");
  });

  test("an entry with env keeps it inline, and every commented example stays one line", () => {
    const text = commentedDefault("linux");
    const lines = text.split("\n");
    for (const example of AGENT_EXAMPLES) expect(lines.some((l) => l.startsWith(`    // "${example.name}": {`) && l.endsWith("},"))).toBe(true);
    const start = lines.findIndex((l) => l === '  "agent_servers": {');
    const names = lines.slice(start, lines.indexOf("  },", start)).flatMap((l) => /^ {4}\/\/ "([a-z-]+)": \{/.exec(l)?.[1] ?? []);
    expect(names).toEqual(["agy", "auggie", "auggie", "claude", "codex", "copilot", "cursor", "deepseek", "goose", "opencode", "pi", "qwen", "claude-paseo"]);
    // One blank line between every pair of items.
    expect(lines.slice(start, lines.indexOf("  },", start)).join("\n")).not.toMatch(/\},\n    \/\/ /);
  });

  test("the Windows header still names %APPDATA% with a choice", () => {
    const text = commentedDefault("win32", harnessChoice(["claude"]));
    expect(text).toContain("%APPDATA%\\acp-tui\\config.jsonc");
    expect(parseConfigText(text, "C:\\x\\config.jsonc", { knownAgents: [], platform: "win32" }).problems).toEqual([]);
  });
});
