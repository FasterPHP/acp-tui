// The entry edits of `acp-tui setup paseo` (setup-paseo-and-npm, tasks 6.1 and 6.2; spec
// tui-paseo-setup "Choice per harness", "Entries changed by the Paseo setup", "Paseo setup checks,
// backs up and reports" and "No separate Paseo entries from setup"). Fixtures: the files acp-tui
// 0.5.0, 0.6.0 and 0.7.0 wrote with entries enabled (install-cli in all three, `acp-tui setup` in
// 0.7.0; generated from those tags' `commentedDefault` and `planSetup`), plus hand-written entries.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "jsonc-parser";
import { checkPaseoSetup, entryValue, keyOps, planPaseoSetup, type PaseoPlan, type PaseoRowChoice } from "../../../src/setup/paseo/edit.ts";

const FIXTURES = join(import.meta.dir, "fixtures");
const fixture = (name: string): string => readFileSync(join(FIXTURES, `${name}.jsonc`), "utf8");
const ENV = { HOME: "/home/u", XDG_CONFIG_HOME: "/home/u/.config" };

function plan(text: string, rows: readonly PaseoRowChoice[], defaultName: string | null = null, fault?: (t: string) => string) {
  return planPaseoSetup(text, { rows, defaultName }, "linux", { env: ENV, ...(fault ? { fault } : {}) });
}
function ok(result: ReturnType<typeof plan>): PaseoPlan {
  if (!result.ok) throw new Error(`refused: ${result.message}`);
  return result;
}
const servers = (text: string) => (parse(text.replace(/^﻿/, ""), [], { allowTrailingComma: true }) as { agent_servers: Record<string, Record<string, unknown>> }).agent_servers;

/** The lines that differ between two texts of the same line count, by number (1-based). */
function changedLines(before: string, after: string): number[] {
  const a = before.split("\n");
  const b = after.split("\n");
  expect(b.length).toBe(a.length);
  return a.flatMap((line, i) => (line !== b[i] ? [i + 1] : []));
}

const ONE_LINE = `{\n  "agent_servers": {\n    "claude": { "command": "bunx", "args": ["x"] },\n    "codex": { "command": "codex-acp", "args": [] },\n  },\n}\n`;

describe("values and keys", () => {
  test("Starting values: no paseo_provider is direct only; with it, start in Paseo unless paseo_start is direct", () => {
    expect(entryValue({ command: "claude" })).toBe("direct");
    expect(entryValue({ command: "codex", paseo_provider: "codex" })).toBe("paseo");
    expect(entryValue({ command: "codex", paseo_provider: "codex", paseo_start: "paseo" })).toBe("paseo");
    expect(entryValue({ command: "codex", paseo_provider: "codex", paseo_start: "direct" })).toBe("direct-start");
  });

  test("keys per value: start in Paseo adds the fallback; start direct keeps it; the entry's own provider kept", () => {
    expect(keyOps({ command: "c" }, "paseo", "claude")).toEqual([{ key: "paseo_provider", value: "claude" }, { key: "fallback", value: "direct" }]);
    expect(keyOps({ command: "c", paseo_provider: "claude-alt", fallback: "direct" }, "direct-start", "claude-alt")).toEqual([{ key: "paseo_start", value: "direct" }]);
    expect(keyOps({ command: "c", paseo_provider: "x", paseo_start: "direct" }, "paseo", "x")).toEqual([{ key: "fallback", value: "direct" }, { key: "paseo_start", value: undefined }]);
    expect(keyOps({ command: "c", paseo_provider: "x", fallback: "direct", paseo_start: "direct" }, "direct", "x").map((o) => o.key)).toEqual(["paseo_provider", "fallback", "paseo_start"]);
  });
});

describe("one-line entries", () => {
  test("One-line entry to start direct: the line gains paseo_provider and paseo_start, and no other line changed", () => {
    const result = ok(plan(ONE_LINE, [{ name: "claude", to: "direct-start", provider: "claude" }]));
    expect(result.text.split("\n")[2]).toBe(`    "claude": { "command": "bunx", "args": ["x"], "paseo_provider": "claude", "paseo_start": "direct" },`);
    expect(changedLines(ONE_LINE, result.text)).toEqual([3]);
    expect(result.changes).toEqual([{ kind: "entry", name: "claude", to: "direct-start", ops: [{ key: "paseo_provider", value: "claude" }, { key: "paseo_start", value: "direct" }], line: 3 }]);
  });

  test("Back to direct only: paseo_provider and fallback removed with the comma before each; the file parses", () => {
    const text = ONE_LINE.replace(`"args": ["x"] }`, `"args": ["x"], "paseo_provider": "claude", "fallback": "direct" }`);
    const result = ok(plan(text, [{ name: "claude", to: "direct", provider: "claude" }]));
    expect(result.text).toBe(ONE_LINE);
    expect(servers(result.text).claude).toEqual({ command: "bunx", args: ["x"] });
  });

  test("start direct to start in Paseo: paseo_start removed and fallback added on the same line", () => {
    const text = ONE_LINE.replace(`"args": ["x"] }`, `"args": ["x"], "paseo_provider": "claude", "paseo_start": "direct" }`);
    const result = ok(plan(text, [{ name: "claude", to: "paseo", provider: "claude" }]));
    expect(result.text.split("\n")[2]).toBe(`    "claude": { "command": "bunx", "args": ["x"], "paseo_provider": "claude", "fallback": "direct" },`);
  });

  test("a value replaced in place: paseo_start paseo becomes direct", () => {
    const text = ONE_LINE.replace(`"args": ["x"] }`, `"args": ["x"], "paseo_provider": "claude", "paseo_start": "paseo" }`);
    const result = ok(plan(text, [{ name: "claude", to: "direct-start", provider: "claude" }]));
    expect(result.text.split("\n")[2]).toBe(`    "claude": { "command": "bunx", "args": ["x"], "paseo_provider": "claude", "paseo_start": "direct" },`);
  });

  test("a removal that would take a block comment is refused with the keys to set by hand", () => {
    const text = ONE_LINE.replace(`"args": ["x"] }`, `"args": ["x"], /* mine */ "paseo_provider": "claude" }`);
    const result = plan(text, [{ name: "claude", to: "direct", provider: "claude" }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("comment");
    expect(result.manual).toEqual([`in the claude entry of agent_servers: remove "paseo_provider"`]);
  });
});

describe("multi-line entries", () => {
  const MULTI = [
    "{",
    "  // top",
    '  "agent_servers": {',
    '    "a": { "command": "x" },',
    '    "opencode": {',
    '      "command": "opencode", // the program',
    '      "args": ["acp"],',
    "    },",
    '    "b": {',
    '      "command": "b",',
    '      "paseo_provider": "b", // mine',
    '      "fallback": "direct"',
    "    },",
    '    "c": {',
    '      "command": "c",',
    '      "args": []',
    "    }",
    "  }",
    "}",
    "",
  ].join("\n");

  test("Start in Paseo: a multi-line opencode entry gains paseo_provider and fallback on lines of their own at the entry's indentation", () => {
    const result = ok(plan(MULTI, [{ name: "opencode", to: "paseo", provider: "opencode" }]));
    const lines = result.text.split("\n");
    expect(lines.slice(4, 10)).toEqual(['    "opencode": {', '      "command": "opencode", // the program', '      "args": ["acp"],', '      "paseo_provider": "opencode",', '      "fallback": "direct",', "    },"]);
    // Every line of the original is still there, in order.
    expect(lines.filter((_, i) => i !== 7 && i !== 8)).toEqual(MULTI.split("\n"));
  });

  test("a last property without a trailing comma gets one, and the new keys follow without one at the end", () => {
    const result = ok(plan(MULTI, [{ name: "c", to: "direct-start", provider: "c" }]));
    expect(result.text.split("\n").slice(13, 20)).toEqual(['    "c": {', '      "command": "c",', '      "args": [],', '      "paseo_provider": "c",', '      "paseo_start": "direct"', "    }", "  }"]);
  });

  test("a key alone on its line is removed with its line; a removal taking a comment on the key's line is refused", () => {
    const fallbackOnly = ok(plan(MULTI, [{ name: "b", to: "direct-start", provider: "b" }]));
    expect(fallbackOnly.text).toContain('      "fallback": "direct",\n      "paseo_start": "direct"\n');
    const refused = plan(MULTI, [{ name: "b", to: "direct", provider: "b" }]);
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.failures[0]).toContain("paseo_provider");
    expect(refused.manual).toEqual([`in the b entry of agent_servers: remove "paseo_provider", "fallback"`]);
    // fallback alone on its line (no comment) goes with its line.
    const text = MULTI.replace('"paseo_provider": "b", // mine', '"paseo_provider": "b",');
    const removed = ok(plan(text, [{ name: "b", to: "direct", provider: "b" }]));
    expect(removed.text).toContain('    "b": {\n      "command": "b",\n    },');
  });
});

describe("files written by earlier versions", () => {
  for (const name of ["install-0.5.0", "install-0.6.0", "install-0.7.0", "setup-0.7.0"]) {
    test(`${name}: every row changed in turn touches only the entry's line; back again restores the file`, () => {
      const text = fixture(name);
      const before = servers(text);
      for (const entry of Object.keys(before)) {
        const there = ok(plan(text, [{ name: entry, to: "direct-start", provider: entry }]));
        const line = text.split("\n").findIndex((l) => l.trimStart().startsWith(`"${entry}": {`)) + 1;
        expect(changedLines(text, there.text)).toEqual([line]);
        expect(servers(there.text)[entry]).toEqual({ ...before[entry], paseo_provider: entry, paseo_start: "direct" });
        const back = ok(plan(there.text, [{ name: entry, to: "direct", provider: entry }]));
        expect(back.text).toBe(text);
      }
    });
  }

  test("Entries unchanged in number: every row of the 0.7.0 setup file set to start in Paseo keeps the same entry names", () => {
    const text = fixture("setup-0.7.0");
    const names = Object.keys(servers(text));
    const result = ok(plan(text, names.map((n) => ({ name: n, to: "paseo" as const, provider: n }))));
    expect(Object.keys(servers(result.text))).toEqual(names);
    expect(changedLines(text, result.text).length).toBe(names.length);
  });

  test("the default as acp-tui setup sets it, beside an entry change", () => {
    const text = fixture("install-0.6.0");
    const result = ok(plan(text, [{ name: "codex", to: "paseo", provider: "codex" }], "codex"));
    expect(result.text).toContain(`  "default_agent_server": "codex",`);
    expect(result.changes.map((c) => c.kind)).toEqual(["entry", "default"]);
    expect(changedLines(text, result.text).length).toBe(2);
  });
});

describe("line endings and byte order mark", () => {
  test("CRLF and a BOM are kept, one-line and multi-line", () => {
    const crlf = `﻿${ONE_LINE.replaceAll("\n", "\r\n")}`;
    const result = ok(plan(crlf, [{ name: "codex", to: "paseo", provider: "codex" }]));
    expect(result.text.startsWith("﻿")).toBe(true);
    expect(result.text.replaceAll("\r\n", "").includes("\n")).toBe(false);
    expect(result.text).toContain(`"codex": { "command": "codex-acp", "args": [], "paseo_provider": "codex", "fallback": "direct" },\r\n`);
    const multi = `﻿{\r\n  "agent_servers": {\r\n    "o": {\r\n      "command": "o",\r\n    },\r\n  },\r\n}\r\n`;
    const edited = ok(plan(multi, [{ name: "o", to: "paseo", provider: "o" }]));
    expect(edited.text).toBe(`﻿{\r\n  "agent_servers": {\r\n    "o": {\r\n      "command": "o",\r\n      "paseo_provider": "o",\r\n      "fallback": "direct",\r\n    },\r\n  },\r\n}\r\n`);
  });
});

describe("the result check", () => {
  test("Nothing changed: rows at their values and no default plan nothing", () => {
    const result = ok(plan(ONE_LINE, []));
    expect(result.changes).toEqual([]);
    expect(result.text).toBe(ONE_LINE);
  });

  test("Check fails: a hook that breaks the claude entry's edit refuses, with the keys to set in the claude entry", () => {
    const result = plan(ONE_LINE, [{ name: "claude", to: "paseo", provider: "claude" }], null, (t) => t.replace(`"fallback": "direct"`, `"fallback": "never"`));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("check");
    expect(result.failures).toContain("the claude entry is not as planned");
    expect(result.manual).toEqual([`in the claude entry of agent_servers: set "paseo_provider": "claude", "fallback": "direct"`]);
  });

  test("checkPaseoSetup names a changed other entry, a gained entry and another setting", () => {
    const after = ONE_LINE.replace(`"codex-acp"`, `"other"`).replace(`  },\n}`, `    "x": { "command": "x" },\n  },\n  "mouse": "off",\n}`);
    expect(checkPaseoSetup(ONE_LINE, after, { entries: {}, defaultName: null }, { platform: "linux", env: ENV })).toEqual(expect.arrayContaining(["agent_servers gained x", "the codex entry changed", "mouse changed"]));
  });
});
