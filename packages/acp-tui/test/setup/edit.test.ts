// planSetup (spec tui-harness-setup "Setup changes only what it must", "Enabling a harness in an
// existing file", "Setting the default in an existing file"): the text-level edit of an existing
// configuration file, over hand-written files and the default files of earlier releases.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE_ADAPTER_VERSION } from "../../src/agent/command.ts";
import { AGENT_EXAMPLES, selectableExampleNames } from "../../src/agent/examples.ts";
import { agentBlock, agentLine, commentedDefault } from "../../src/config/default-file.ts";
import { harnessChoice, type HarnessChoice } from "../../src/config/harness-choice.ts";
import { parseConfigText } from "../../src/config/load.ts";
import { checkSetup, DEFAULT_EXAMPLE_COMMENT, describeChange, exampleLines, manualLines, planSetup, type SetupPlan, type SetupRefusal } from "../../src/setup/edit.ts";

const FIXTURES = join(import.meta.dir, "fixtures");
const VERSIONS = ["0.2.0", "0.3.0", "0.4.0", "0.5.0", "0.6.0", "0.7.0", "0.8.0", "0.15.0"] as const;
const fixture = (version: string): string => readFileSync(join(FIXTURES, `print-default-${version}.jsonc`), "utf8");

/** Every line that counts as the example: the current one and those of earlier adapter versions. */
const lines = (name: string): readonly string[] => exampleLines(name, AGENT_EXAMPLES.find((e) => e.name === name)!.entry);
const line = (name: string): string => agentLine(name, AGENT_EXAMPLES.find((e) => e.name === name)!.entry);
/** The entry as setup writes it, one key per line, at `indent` and a two-space step. */
const block = (name: string, indent = "    "): string[] => agentBlock(name, AGENT_EXAMPLES.find((e) => e.name === name)!.entry, indent, "  ");

function plan(text: string, choice: HarnessChoice): SetupPlan {
  const result = planSetup(text, choice, "linux");
  if (!result.ok) throw new Error(`refused: ${result.message}`);
  return result;
}

const choose = (names: string[], defaultName?: string): HarnessChoice => harnessChoice(names, defaultName);

/** The lines removed from `a` and added in `b`, by a longest common subsequence. */
function lineDiff(a: readonly string[], b: readonly string[]): { removed: string[]; added: string[] } {
  const n = a.length;
  const m = b.length;
  const lcs: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const removed: string[] = [];
  const added: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) removed.push(a[i++]!);
    else added.push(b[j++]!);
  }
  while (i < n) removed.push(a[i++]!);
  while (j < m) added.push(b[j++]!);
  return { removed, added };
}

/** Every line the edit may remove or add (design D2 to D6), for `names` and `defaultName`: the
 *  commented example lines and the entries' lines one key per line, the first line of an example's
 *  comment without `Example, not active: `, blank lines, the commented default and its comment. */
function allowedChange(text: string, names: readonly string[], defaultName: string): (l: string, side: "removed" | "added") => boolean {
  const entries = names.flatMap(lines);
  const blocks = new Set(names.flatMap((n) => block(n, "").map((l) => l.trim().replace(/,$/, ""))));
  return (l, side) => {
    const t = l.trim();
    if (entries.some((e) => t === e || t === `// ${e}`)) return true;
    if (side === "added" && (t === "" || t === "}," || t === "}" || blocks.has(t.replace(/,$/, "")))) return true;
    if (side === "removed" && t.startsWith("// Example, not active: ")) return true;
    if (side === "removed" && t === DEFAULT_EXAMPLE_COMMENT) return true;
    // The comment's first line without the prefix, its first letter capitalised.
    if (side === "added" && t.startsWith("// ")) {
      const rest = t.slice(3);
      return text.includes(`Example, not active: ${rest}`) || text.includes(`Example, not active: ${rest.charAt(0).toLowerCase()}${rest.slice(1)}`);
    }
    if (/^(\/\/ )?"default_agent_server": "[^"]*",$/.test(t)) return side === "removed" || t === `"default_agent_server": "${defaultName}",`;
    return false;
  };
}

function expectOnlyAllowed(before: string, after: string, names: readonly string[], defaultName: string): void {
  const { removed, added } = lineDiff(before.split("\n"), after.split("\n"));
  const allowed = allowedChange(before, names, defaultName);
  expect(removed.filter((l) => !allowed(l, "removed"))).toEqual([]);
  expect(added.filter((l) => !allowed(l, "added"))).toEqual([]);
}

function expectInEffect(text: string, names: readonly string[], defaultName: string): void {
  const parsed = parseConfigText(text, "config.jsonc", { platform: "linux", knownAgents: [] });
  expect(parsed.status).toBe("ok");
  expect(parsed.problems.filter((p) => p.severity === "error")).toEqual([]);
  const servers = parsed.sections.agent_servers as Record<string, unknown>;
  for (const name of names) expect(Object.keys(servers)).toContain(name);
  expect(parsed.sections.default_agent_server).toBe(defaultName);
}

describe("Enabling a harness in an existing file", () => {
  test("Example line uncommented", () => {
    const before = commentedDefault("linux");
    const result = plan(before, choose(["codex"]));
    const { removed, added } = lineDiff(before.split("\n"), result.text.split("\n"));
    // The comments need no change: a commented example's comment is written as an entry's.
    expect(removed.map((l) => l.trim())).toEqual([`// ${line("codex")}`, "// Claude as the default harness, once its entry above is enabled.", '// "default_agent_server": "claude",']);
    expect(added.map((l) => l.trim())).toEqual([...block("codex", "").map((l) => l.trim()), '"default_agent_server": "codex",']);
    const lines = result.text.split("\n");
    expect(lines.map((l) => l.trim())).not.toContain("// Set with acp-tui setup.");
    expect(result.changes).toEqual([
      { kind: "enabled", name: "codex", how: "uncommented", line: lines.indexOf('    "codex": {') + 1 },
      { kind: "default", key: "default_agent_server", name: "codex", how: "uncommented", line: lines.indexOf('  "default_agent_server": "codex",') + 1 },
    ]);
    expect(result.changes.map(describeChange)).toEqual(["enabled codex: uncommented its example", "default_agent_server set to codex"]);
  });

  test("A 0.8.0 example's comment loses Example, not active: and starts with a capital", () => {
    const result = plan(fixture("0.8.0"), choose(["codex"]));
    expect(result.text).toContain("    // OpenAI Codex through codex-acp, installed with npm install -g");
    expect(result.text).not.toContain("Example, not active: OpenAI Codex");
    expect(result.text).not.toContain("Example, not active: claude as the default");
  });

  test("Example from 0.8.0 directly above the next comment: one key per line, then a blank line", () => {
    const before = fixture("0.8.0");
    const result = plan(before, choose(["auggie"]));
    const lines = result.text.split("\n");
    const at = lines.indexOf('    "auggie": {');
    expect(lines.slice(at, at + 6)).toEqual(['    "auggie": {', '      "command": "auggie",', '      "args": ["--acp"],', '      "additional_directory_args": ["--add-workspace", "{dir}"]', "    },", ""]);
    expect(lines[at + 6]).toStartWith("    // Example, not active: the same with a directory");
    // The comment of the example reads as the file written fresh.
    expect(result.text).toContain("    // Auggie, installed with npm install -g");
    expect(result.text).not.toContain("Example, not active: Auggie, installed with");
  });

  test("Entry inserted", () => {
    const before = '{\n  // Mouse off in this terminal.\n  "mouse": "off"\n}\n';
    const result = plan(before, choose(["opencode"]));
    expect(result.text).toBe(
      ['{', '  "agent_servers": {', ...block("opencode"), "  },", '  "default_agent_server": "opencode",', "  // Mouse off in this terminal.", '  "mouse": "off"', "}", ""].join("\n"),
    );
    expect(result.changes).toEqual([
      { kind: "enabled", name: "opencode", how: "added", line: 3 },
      { kind: "default", key: "default_agent_server", name: "opencode", how: "added", line: 8 },
    ]);
    expectInEffect(result.text, ["opencode"], "opencode");
    const parsed = parseConfigText(result.text, "config.jsonc", { platform: "linux" });
    expect(parsed.sections.agent_servers).toEqual({ opencode: { command: "opencode", args: ["acp"] } });
  });

  test("Entry inserted into a one-line file and an empty object", () => {
    const one = plan('{ "mouse": "off" }', choose(["opencode"]));
    expectInEffect(one.text, ["opencode"], "opencode");
    expect(one.text.split("\n")[0]).toBe("{");
    const empty = plan("{}\n", choose(["opencode"]));
    expectInEffect(empty.text, ["opencode"], "opencode");
    const emptyServers = plan('{\n  "agent_servers": {},\n  "mouse": "off"\n}\n', choose(["claude"]));
    expectInEffect(emptyServers.text, ["claude"], "claude");
    // The default goes first in the file's object, since it has no default line (design D6).
    expect(emptyServers.text).toBe(`{\n  "default_agent_server": "claude",\n  "agent_servers": {\n${block("claude").join("\n")}\n  },\n  "mouse": "off"\n}\n`);
  });

  test("Entry inserted after the last entry in the file's indentation, with a comma added", () => {
    const before = '{\n\t"agent_servers": {\n\t\t"fake": { "command": "fake", "args": [] }\n\t},\n\t"default_agent_server": "fake"\n}\n';
    const result = plan(before, { enabled: ["goose"], defaultName: "fake" });
    expect(result.text).toBe('{\n\t"agent_servers": {\n\t\t"fake": { "command": "fake", "args": [] },\n\n\t\t"goose": {\n\t\t\t"command": "goose",\n\t\t\t"args": ["acp"]\n\t\t},\n\t},\n\t"default_agent_server": "fake"\n}\n');
    expect(result.changes).toEqual([{ kind: "enabled", name: "goose", how: "added", line: 5 }]);
  });

  test("Entry inserted at the start of agent_servers when no entry is in effect, and in alphabetical place otherwise", () => {
    const none = plan('{\n  "agent_servers": {\n    // "claude": {},\n  }\n}\n', { enabled: ["opencode"], defaultName: null });
    expect(none.text.split("\n").slice(0, 3)).toEqual(["{", '  "agent_servers": {', '    "opencode": {']);
    const before = ['{', '  "agent_servers": {', '    "auggie": { "command": "auggie", "args": ["--acp"] },', "", "    // Mine.", '    "codex": { "command": "mine", "args": [] },', "", '    "zed": { "command": "zed", "args": [] },', "  },", "}", ""].join("\n");
    const result = plan(before, { enabled: ["agy", "claude", "pi"], defaultName: null });
    const names = (text: string) => text.split("\n").flatMap((l) => (/^ {4}"[a-z]+": \{/.test(l) ? [/"([a-z]+)"/.exec(l)![1]!] : []));
    // agy before auggie; claude before codex's comment; pi before zed.
    expect(names(result.text)).toEqual(["agy", "auggie", "claude", "codex", "pi", "zed"]);
    const lines = result.text.split("\n");
    expect(lines.indexOf('    "claude": {')).toBeLessThan(lines.indexOf("    // Mine."));
    expect(lines[lines.indexOf("    // Mine.") - 1]).toBe("");
    const parsed = parseConfigText(result.text, "config.jsonc", { platform: "linux", knownAgents: [] });
    expect(Object.keys(parsed.sections.agent_servers as object)).toEqual(["agy", "auggie", "claude", "codex", "pi", "zed"]);
  });

  test("File of an earlier acp-tui: its commented claude line becomes the entry with the current adapter version", () => {
    const before = fixture("0.15.0");
    expect(before).toContain('    // "claude": { "command": "bunx", "args": ["--bun", "@agentclientprotocol/claude-agent-acp@0.94.0"]');
    const result = plan(before, choose(["claude"]));
    expect(result.changes[0]).toMatchObject({ kind: "enabled", name: "claude", how: "uncommented" });
    expect(result.text).toContain(block("claude").join("\n"));
    expect(block("claude").join("\n")).toContain(`claude-agent-acp@${CLAUDE_ADAPTER_VERSION}"`);
    expect(result.text.split("\n").filter((l) => /^\s*(\/\/ )?"claude": /.test(l))).toEqual(['    "claude": {']);
  });

  describe("the Claude adapter installed by the user", () => {
    const own = (text: string, choice: HarnessChoice): SetupPlan => {
      const result = planSetup(text, choice, "linux", { ownClaudeAdapter: true });
      if (!result.ok) throw new Error(`refused: ${result.message}`);
      return result;
    };
    const ENTRY = ['    "claude": {', '      "command": "claude-agent-acp",', '      "args": []', "    },"].join("\n");

    test("the claude entry runs it, uncommented or added, and the change says so", () => {
      const uncommented = own(fixture("0.15.0"), choose(["claude"]));
      expect(uncommented.text).toContain(ENTRY);
      expect(describeChange(uncommented.changes[0]!)).toBe("enabled claude: uncommented its example, running the claude-agent-acp you have installed");
      const added = own('{\n  "agent_servers": {}\n}\n', choose(["claude", "codex"]));
      expect(added.text).toContain(ENTRY);
      expect(added.changes.filter((c) => c.kind === "enabled" && c.installed).map((c) => c.name)).toEqual(["claude"]);
      expect(manualLines(["claude"], null, true).entries).toEqual(['"claude": { "command": "claude-agent-acp", "args": [] },']);
    });

    test("the example's comment, true only of bunx, is replaced when it is unedited, and kept when it is not or with bunx", () => {
      const joined = (text: string) => text.replace(/\n\s*\/\/ /g, " ");
      for (const version of VERSIONS) {
        const words = joined(own(fixture(version), choose(["claude"])).text);
        expect(words).not.toContain("adapter, run by bunx");
        expect(words).toContain("Claude Code through the claude-agent-acp adapter you have installed, logged in with your Claude Code login.");
      }
      const edited = fixture("0.15.0").replace("Change args to run", "My note. Change args to run");
      expect(edited).not.toBe(fixture("0.15.0"));
      expect(joined(own(edited, choose(["claude"])).text)).toContain("My note.");
      expect(joined(plan(fixture("0.15.0"), choose(["claude"])).text)).toContain("adapter, run by bunx");
    });

    test("an entry already in the file is not changed", () => {
      const before = plan(fixture("0.15.0"), choose(["claude"])).text;
      expect(own(before, { enabled: ["claude"], defaultName: null }).changes).toEqual([]);
    });

    test("a new file has the same entry; the example stays as it is when claude is not chosen", () => {
      const fresh = commentedDefault("linux", choose(["claude"]), true);
      expect(fresh).toContain(ENTRY);
      expect(fresh).not.toContain("adapter, run by bunx");
      expect(commentedDefault("linux", choose(["codex"]), true)).toBe(commentedDefault("linux", choose(["codex"])));
    });
  });

  test("Edited example not matched", () => {
    const edited = fixture("0.8.0").replace("claude-agent-acp@0.94.0\"], \"startup", "claude-agent-acp@0.90.0\"], \"startup");
    expect(edited).toContain('// "claude": { "command": "bunx", "args": ["--bun", "@agentclientprotocol/claude-agent-acp@0.90.0"]');
    const before = plan(edited, { enabled: ["auggie", "codex"], defaultName: null }).text;
    const result = plan(before, choose(["claude"]));
    expect(result.text).toContain('    // "claude": { "command": "bunx", "args": ["--bun", "@agentclientprotocol/claude-agent-acp@0.90.0"]');
    const lines = result.text.split("\n");
    const at = lines.indexOf('    "claude": {');
    expect(lines.slice(at, at + block("claude").length)).toEqual(block("claude"));
    // Above the codex entry's comment, with a blank line either side.
    expect(lines[at - 1]).toBe("");
    expect(lines[at + block("claude").length]).toBe("");
    expect(lines[at + block("claude").length + 1]).toStartWith("    // OpenAI Codex");
    expect(result.changes[0]).toEqual({ kind: "enabled", name: "claude", how: "added", line: at + 1 });
    expectInEffect(result.text, ["auggie", "claude", "codex"], "claude");
    // The edited line's own comment is untouched.
    expect(result.text).toContain("Example, not active: Claude Code through the claude-agent-acp adapter");
  });

  test("Missing comma", () => {
    const before = ['{', '  "agent_servers": {', '    "fake": { "command": "fake", "args": [] }', "", "    // Example, not active: OpenCode, with a comma, here.", `    // ${line("opencode")}`, "  },", '  "default_agent_server": "fake"', "}", ""].join("\n");
    const result = plan(before, { enabled: ["opencode"], defaultName: "fake" });
    expect(result.text).toBe(['{', '  "agent_servers": {', '    "fake": { "command": "fake", "args": [] },', "", "    // OpenCode, with a comma, here.", ...block("opencode"), "  },", '  "default_agent_server": "fake"', "}", ""].join("\n"));
    expectInEffect(result.text, ["fake", "opencode"], "fake");
  });

  test("Missing comma added once for two uncommented lines", () => {
    const before = ['{', '  "agent_servers": {', '    "fake": { "command": "fake", "args": [] } // fake, no comma', `    // ${line("claude")}`, `    // ${line("opencode")}`, "  }", "}", ""].join("\n");
    const result = plan(before, { enabled: ["claude", "opencode"], defaultName: "claude" });
    expect(result.text.split("\n").find((l) => l.includes('"fake"'))).toBe('    "fake": { "command": "fake", "args": [] }, // fake, no comma');
    expectInEffect(result.text, ["fake", "claude", "opencode"], "claude");
  });

  test("an example line inside another entry is not uncommented", () => {
    const before = ['{', '  "agent_servers": {', '    "fake": {', '      "command": "fake",', `      // ${line("opencode")}`, '      "args": []', "    },", "  }", "}", ""].join("\n");
    const result = plan(before, choose(["opencode"]));
    expect(result.text).toContain(`      // ${line("opencode")}`);
    expectInEffect(result.text, ["fake", "opencode"], "opencode");
  });

  test("an existing entry is left as it is and nothing changes when all is in place", () => {
    const before = '{\n  "agent_servers": { "claude": { "command": "mine", "args": [] } },\n  "default_agent_server": "claude"\n}\n';
    const result = plan(before, choose(["claude"]));
    expect(result.text).toBe(before);
    expect(result.changes).toEqual([]);
  });
});

describe("Setting the default in an existing file", () => {
  test("Old default name", () => {
    const before = `{\n  "agent_servers": {\n    ${line("auggie")}\n    ${line("claude")}\n  },\n  "default_agent": "auggie"\n}\n`;
    const result = plan(before, choose(["auggie", "claude"], "claude"));
    expect(result.text).toBe(before.replace('"default_agent": "auggie"', '"default_agent": "claude"'));
    expect(result.text).not.toContain("default_agent_server");
    expect(result.changes).toEqual([{ kind: "default", key: "default_agent", name: "claude", how: "set", line: 6 }]);
    expect(describeChange(result.changes[0]!)).toBe("default_agent set to claude");
  });

  test("an existing default_agent_server's value is replaced", () => {
    const before = fixture("0.2.0");
    const result = plan(before, choose(["claude"]));
    expect(result.text).toContain('  "default_agent_server": "claude",');
    expect(result.text).not.toContain('"default_agent_server": "auggie"');
    expect(result.changes.find((c) => c.kind === "default")).toMatchObject({ how: "set", key: "default_agent_server" });
  });

  test("a commented default line inside an entry is not taken for the top-level one", () => {
    const before = ['{', '  "agent_servers": {', '    "fake": {', '      // "default_agent_server": "x",', '      "command": "fake", "args": []', "    }", "  }", "}", ""].join("\n");
    const result = plan(before, { enabled: [], defaultName: "fake" });
    expect(result.text.split("\n")[1]).toBe('  "default_agent_server": "fake",');
    expect(result.text).toContain('      // "default_agent_server": "x",');
  });

  test("a null default changes no default", () => {
    const before = fixture("0.6.0");
    const result = plan(before, { enabled: ["codex"], defaultName: null });
    expect(result.changes.map((c) => c.kind)).toEqual(["enabled"]);
    expect(result.text).toContain('  // "default_agent_server": "claude",');
  });
});

describe("Setup changes only what it must", () => {
  test("CRLF and byte order mark", () => {
    const before = `﻿${fixture("0.6.0").replace(/\n/g, "\r\n")}`;
    const result = plan(before, choose(["claude"]));
    expect(result.text.startsWith("﻿{") || result.text.startsWith("﻿//")).toBe(true);
    expect(result.text.replace(/\r\n/g, "")).not.toContain("\n");
    expect(result.text).toContain(`${block("claude").join("\r\n")}\r\n`);
    // The same edit as the LF file, line for line.
    const lf = plan(fixture("0.6.0"), choose(["claude"]));
    expect(result.text.slice(1).replace(/\r\n/g, "\n")).toBe(lf.text);
    expect(result.changes).toEqual(lf.changes);
  });

  test("CRLF kept for inserted lines", () => {
    const before = '{\r\n  "mouse": "off"\r\n}\r\n';
    const result = plan(before, choose(["opencode"]));
    expect(result.text.replace(/\r\n/g, "")).not.toContain("\n");
    expectInEffect(result.text, ["opencode"], "opencode");
  });

  test("a one-line file takes the platform's line ending", () => {
    const windows = planSetup('{ "mouse": "off" }', choose(["opencode"]), "win32") as SetupPlan;
    expect(windows.text).toContain("\r\n");
    expect(windows.text.replace(/\r\n/g, "")).not.toContain("\n");
  });

  test("a file that does not parse is refused with its line, column and code", () => {
    const result = planSetup('{\n  "mouse": "off"\n  "wheel_lines": 3\n', choose(["claude"]), "linux") as SetupRefusal;
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ reason: "parse", line: 3, column: 3, code: "CommaExpected" });
  });

  test("a file that is not an object, or whose agent_servers is not one, is refused", () => {
    expect(planSetup("[]", choose(["claude"]), "linux")).toMatchObject({ ok: false, reason: "shape" });
    expect(planSetup('{ "agent_servers": [] }', choose(["claude"]), "linux")).toMatchObject({ ok: false, reason: "shape" });
  });

  describe("the default files of earlier releases", () => {
    const names = selectableExampleNames();
    for (const version of VERSIONS) {
      const before = fixture(version);
      const active = Object.keys((parseConfigText(before, "config.jsonc", { platform: "linux" }).sections.agent_servers ?? {}) as object);

      for (const name of names) {
        test(`${version}: ${name} alone`, () => {
          const result = plan(before, choose([name]));
          expectOnlyAllowed(before, result.text, [name], name);
          expectInEffect(result.text, [name], name);
          const enabled = result.changes.find((c) => c.kind === "enabled");
          if (active.includes(name)) expect(enabled).toBeUndefined();
          else expect(enabled?.how).toBe(lines(name).some((l) => before.includes(`    // ${l}\n`)) ? "uncommented" : "added");
          // Every reported line is where the change is.
          const rows = result.text.split("\n");
          for (const change of result.changes) {
            const at = rows[change.line - 1]!.trim();
            expect(at.startsWith(change.kind === "enabled" ? `"${change.name}": ` : `"${change.key}": `)).toBe(true);
          }
        });
      }

      test(`${version}: every selectable harness together`, () => {
        const result = plan(before, choose(names, "claude"));
        expectOnlyAllowed(before, result.text, names, "claude");
        expectInEffect(result.text, names, "claude");
        const parsed = parseConfigText(result.text, "config.jsonc", { platform: "linux", knownAgents: [] });
        expect(parsed.problems.filter((p) => p.severity !== "notice")).toEqual(parseConfigText(before, "config.jsonc", { platform: "linux" }).problems.filter((p) => p.severity !== "notice"));
      });
    }

    test("which way each harness is enabled, by release", () => {
      const how = (version: string, name: string) => plan(fixture(version), choose([name])).changes.find((c) => c.kind === "enabled")?.how ?? "already";
      // Cursor's example ran `agent` up to 0.6.0 and runs `cursor-agent` now, so its old commented
      // line is no longer the example: setup leaves it as it is and adds the entry.
      for (const version of VERSIONS.slice(0, 5)) expect(how(version, "cursor")).toBe("added");
      for (const version of ["0.7.0", "0.8.0", "0.15.0"]) for (const name of names) expect(how(version, name)).toBe("uncommented");
      for (const name of names.filter((n) => n !== "cursor")) expect(how("0.6.0", name)).toBe("uncommented");
      for (const name of names.filter((n) => n !== "cursor")) expect(how("0.5.0", name)).toBe("uncommented");
      for (const version of ["0.2.0", "0.3.0", "0.4.0"]) {
        expect(how(version, "auggie")).toBe("already");
        expect(how(version, "agy")).toBe("added");
        for (const name of names.filter((n) => n !== "auggie" && n !== "agy" && n !== "cursor")) expect(how(version, name)).toBe("uncommented");
      }
    });
  });
});

describe("Setup leaves no stale comment", () => {
  /** Comment lines joined and unwrapped, so only their words are compared. */
  const words = (text: string): string[] =>
    text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "" && !l.startsWith("//"))
      .concat(
        text
          .split("\n")
          .filter((l) => l.trim().startsWith("//") && !/^\s*\/\/ "/.test(l))
          .join(" ")
          .replace(/\/\/ ?/g, "")
          .split(/\s+/)
          .filter((w) => w !== "")
          .map((w) => `#${w}`),
      );

  test("Edited like written: enabling claude and making it the default reads as the file written fresh", () => {
    const edited = plan(commentedDefault("linux"), choose(["claude"])).text;
    const fresh = commentedDefault("linux", choose(["claude"]));
    expect(words(edited)).toEqual(words(fresh));
    // Exactly the lines of the fresh file but for the wrapping of the one comment.
    expect(lineDiff(edited.split("\n"), fresh.split("\n")).removed.every((l) => l.trim().startsWith("//"))).toBe(true);
  });

  test("Default changed later: setup writes no marker and the file names no chosen or default harness in a comment", () => {
    const first = plan(commentedDefault("linux"), choose(["auggie"])).text;
    const second = plan(first, choose(["claude"], "claude")).text;
    for (const text of [first, second]) {
      expect(text).not.toContain("Enabled with acp-tui setup");
      expect(text).not.toContain("Set with acp-tui setup");
      expect(text).not.toContain("The default harness,");
      expect(text).not.toContain("wrote this file");
    }
    expect(second).toContain('"default_agent_server": "claude",');
  });

  test("Old comment kept: a 0.8.0 file's own comments stay as they are", () => {
    const before = plan(fixture("0.8.0"), choose(["auggie"])).text;
    const withOld = before.replace("    // Auggie, installed with", "    // The default harness, Auggie, installed with");
    const result = plan(withOld, choose(["claude", "auggie"], "claude"));
    expect(result.text).toContain("// The default harness, Auggie, installed with");
    expect(lineDiff(withOld.split("\n"), result.text.split("\n")).removed.filter((l) => !l.includes("claude") && !l.includes("default"))).toEqual([]);
  });
});

describe("Setup checks its result", () => {
  test("Check fails", () => {
    const before = fixture("0.6.0");
    // The test hook breaks the edit: the uncommented line is put back in its comment.
    const fault = (text: string) => text.replace('    "claude": {', '    "claudx": {');
    const result = planSetup(before, choose(["claude"]), "linux", { fault }) as SetupRefusal;
    expect(result.ok).toBe(false);
    if (result.ok || result.reason !== "check") throw new Error("expected a failed check");
    expect(result.failures).toContain("agent_servers lacks claude");
    expect(result.manual).toEqual({ entries: [line("claude")], defaultLine: '"default_agent_server": "claude",' });
  });

  test("a result that does not parse fails", () => {
    const result = planSetup(fixture("0.6.0"), choose(["claude"]), "linux", { fault: (t) => `${t}}` });
    expect(result).toMatchObject({ ok: false, reason: "check", failures: ["the result does not parse"] });
  });

  test("an entry that is not its example, a changed entry and a changed setting each fail", () => {
    const before = '{\n  "agent_servers": { "fake": { "command": "fake", "args": [] } },\n  "mouse": "off"\n}\n';
    const good = plan(before, { enabled: ["opencode"], defaultName: "fake" }).text;
    expect(checkSetup(before, good, { added: ["opencode"], defaultName: "fake" }, { platform: "linux" })).toEqual([]);
    expect(checkSetup(before, good.replace('"args": ["acp"]', '"args": ["other"]'), { added: ["opencode"], defaultName: "fake" }, { platform: "linux" })).toEqual(["the opencode entry is not its example"]);
    expect(checkSetup(before, good.replace('"command": "fake"', '"command": "faker"'), { added: ["opencode"], defaultName: "fake" }, { platform: "linux" })).toEqual(["the fake entry changed"]);
    expect(checkSetup(before, good.replace('"mouse": "off"', '"mouse": "full"'), { added: ["opencode"], defaultName: "fake" }, { platform: "linux" })).toEqual(["mouse changed"]);
    expect(checkSetup(before, good.replace('"default_agent_server": "fake"', '"default_agent_server": "opencode"'), { added: ["opencode"], defaultName: "fake" }, { platform: "linux" })).toEqual(['the default is "opencode", not "fake"']);
    expect(checkSetup(before, good.replace('"fake": {', '"x": { "command": "x", "args": [] }, "fake": {'), { added: ["opencode"], defaultName: "fake" }, { platform: "linux" })).toEqual(["agent_servers gained x"]);
  });

  test("a new problem fails; problems the file already had do not", () => {
    const before = '{\n  "agent_servers": {},\n  "nonsense": 1\n}\n';
    const after = plan(before, choose(["opencode"])).text;
    expect(checkSetup(before, after, { added: ["opencode"], defaultName: "opencode" }, { platform: "linux" })).toEqual([]);
    const broken = after.replace('"nonsense": 1', '"nonsense": 1,\n  "wheel_lines": "many"');
    const failures = checkSetup(before, broken, { added: ["opencode"], defaultName: "opencode" }, { platform: "linux" });
    expect(failures.some((f) => f.startsWith("a new problem: wheel_lines"))).toBe(true);
  });
});
