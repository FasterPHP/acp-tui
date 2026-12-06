// The entry edits of `acp-tui setup paseo` (setup-paseo-and-npm, tasks 6.1 and 6.2; spec
// tui-paseo-setup "Choice per harness", "Entries changed by the Paseo setup", "Paseo setup checks,
// backs up and reports" and "No separate Paseo entries from setup"). Fixtures: the files acp-tui
// 0.5.0, 0.6.0, 0.7.0 and 0.8.0 wrote with entries enabled (install-cli in all, `acp-tui setup` in
// 0.7.0 and 0.8.0; generated from those tags' `commentedDefault` and `planSetup`), plus hand-written entries.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "jsonc-parser";
import { checkedProblems } from "../../../src/setup/edit.ts";
import { checkPaseoSetup, commentedKeys, entryValue, keyOps, planPaseoSetup, type PaseoPlan, type PaseoRowChoice } from "../../../src/setup/paseo/edit.ts";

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
  test("Starting values: no paseo_provider or paseo_start never is direct only; on_move is start direct; always or no paseo_start is start in Paseo", () => {
    expect(entryValue({ command: "claude" })).toBe("direct");
    expect(entryValue({ command: "codex", paseo_provider: "codex" })).toBe("paseo");
    expect(entryValue({ command: "codex", paseo_provider: "codex", paseo_start: "always" })).toBe("paseo");
    expect(entryValue({ command: "codex", paseo_provider: "codex", paseo_start: "on_move" })).toBe("direct-start");
    expect(entryValue({ command: "codex", paseo_provider: "codex", paseo_start: "never" })).toBe("direct");
  });

  test("Setup adds paseo_start to hand-written entries (fill): only the missing paseo_start with the current value, never fallback; nothing when it is there or there is no provider; a commented paseo_start line is uncommented", () => {
    expect(keyOps({ command: "c", paseo_provider: "x" }, "paseo", "x", true)).toEqual([{ key: "paseo_start", value: "always" }]);
    expect(keyOps({ command: "c", paseo_provider: "x", paseo_start: "on_move" }, "direct-start", "x", true)).toEqual([]);
    expect(keyOps({ command: "c" }, "direct", "x", true)).toEqual([]);
    const text = `{\n  "agent_servers": {\n    "a": {\n      "command": "a",\n      "paseo_provider": "a",\n      // "paseo_start": "on_move"\n    },\n  },\n}\n`;
    const result = planPaseoSetup(text, { rows: [{ name: "a", to: "paseo", provider: "a", fill: true }], defaultName: null }, "linux");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.text).toBe(text.replace(`// "paseo_start": "on_move"`, `"paseo_start": "always"`));
  });

  test("Setup writes the start value: always with the fallback, on_move keeping the fallback, never keeping the provider; nothing for direct only without a provider", () => {
    expect(keyOps({ command: "c" }, "paseo", "claude")).toEqual([{ key: "paseo_provider", value: "claude" }, { key: "paseo_fallback", value: "direct" }, { key: "paseo_start", value: "always" }]);
    expect(keyOps({ command: "c", paseo_provider: "claude-alt", paseo_fallback: "direct" }, "direct-start", "claude-alt")).toEqual([{ key: "paseo_start", value: "on_move" }]);
    expect(keyOps({ command: "c", paseo_provider: "x", paseo_start: "on_move" }, "paseo", "x")).toEqual([{ key: "paseo_fallback", value: "direct" }, { key: "paseo_start", value: "always" }]);
    expect(keyOps({ command: "c", paseo_provider: "x", paseo_fallback: "direct", paseo_start: "on_move" }, "direct", "x")).toEqual([{ key: "paseo_start", value: "never" }]);
    expect(keyOps({ command: "c", paseo_provider: "x", paseo_fallback: "direct" }, "direct", "x")).toEqual([{ key: "paseo_start", value: "never" }]);
    expect(keyOps({ command: "c" }, "direct", "x")).toEqual([]);
    // A start already as chosen is not written again.
    expect(keyOps({ command: "c", paseo_provider: "x", paseo_start: "never" }, "direct", "x")).toEqual([]);
  });
});

/** The lines of `after` between the first and the last line `before` has in common at its ends: how
 *  the one-line entry at line `at` of `before` (1-based) was replaced. Every line outside it must be
 *  as it was. */
function replaced(before: string, after: string, at: number): { from: string; to: string[] } {
  const a = before.split("\n");
  const b = after.split("\n");
  expect(b.slice(0, at - 1)).toEqual(a.slice(0, at - 1));
  const tail = a.length - at;
  expect(b.slice(b.length - tail)).toEqual(a.slice(at));
  return { from: a[at - 1]!, to: b.slice(at - 1, b.length - tail) };
}

describe("one-line entries", () => {
  test("One-line entry to start direct: the entry is rewritten one key per line, its own keys first, and no other line changed", () => {
    const result = ok(plan(ONE_LINE, [{ name: "claude", to: "direct-start", provider: "claude" }]));
    expect(replaced(ONE_LINE, result.text, 3)).toEqual({
      from: `    "claude": { "command": "bunx", "args": ["x"] },`,
      to: ['    "claude": {', '      "command": "bunx",', '      "args": ["x"],', '      "paseo_provider": "claude",', '      "paseo_start": "on_move"', "    },"],
    });
    expect(result.changes).toEqual([{ kind: "entry", name: "claude", to: "direct-start", ops: [{ key: "paseo_provider", value: "claude" }, { key: "paseo_start", value: "on_move" }], line: 3 }]);
  });

  test("Setup writes the start value, direct only: the provider and fallback kept, paseo_start never added; the file parses", () => {
    const text = ONE_LINE.replace(`"args": ["x"] }`, `"args": ["x"], "paseo_provider": "claude", "paseo_fallback": "direct" }`);
    const result = ok(plan(text, [{ name: "claude", to: "direct", provider: "claude" }]));
    expect(replaced(text, result.text, 3).to).toEqual(['    "claude": {', '      "command": "bunx",', '      "args": ["x"],', '      "paseo_provider": "claude",', '      "paseo_fallback": "direct",', '      "paseo_start": "never"', "    },"]);
    expect(servers(result.text).claude).toEqual({ command: "bunx", args: ["x"], paseo_provider: "claude", paseo_fallback: "direct", paseo_start: "never" });
    expect(checkedProblems(result.text, "linux", ENV)).toEqual(checkedProblems(text, "linux", ENV));
  });

  test("Setup writes the start value, direct only on an entry without a provider: nothing planned", () => {
    const result = ok(plan(ONE_LINE, [{ name: "claude", to: "direct", provider: "claude" }]));
    expect(result.text).toBe(ONE_LINE);
    expect(result.changes).toEqual([]);
  });

  test("start direct to start in Paseo: paseo_start replaced in its place by always and fallback added after the entry's keys", () => {
    const text = ONE_LINE.replace(`"args": ["x"] }`, `"args": ["x"], "paseo_provider": "claude", "paseo_start": "on_move" }`);
    const result = ok(plan(text, [{ name: "claude", to: "paseo", provider: "claude" }]));
    expect(replaced(text, result.text, 3).to).toEqual(['    "claude": {', '      "command": "bunx",', '      "args": ["x"],', '      "paseo_provider": "claude",', '      "paseo_start": "always",', '      "paseo_fallback": "direct"', "    },"]);
  });

  test("a value replaced in its place: paseo_start always becomes on_move", () => {
    const text = ONE_LINE.replace(`"args": ["x"] }`, `"args": ["x"], "paseo_provider": "claude", "paseo_start": "always" }`);
    const result = ok(plan(text, [{ name: "claude", to: "direct-start", provider: "claude" }]));
    expect(replaced(text, result.text, 3).to).toEqual(['    "claude": {', '      "command": "bunx",', '      "args": ["x"],', '      "paseo_provider": "claude",', '      "paseo_start": "on_move"', "    },"]);
  });

  test("One-line entry with a comment inside: the entry stays on one line with the keys added after the last", () => {
    const text = ONE_LINE.replace(`"args": ["x"] }`, `"args": ["x"] /* pinned */ }`).replace(`"command": "bunx", `, `"command": "bunx", /* mine */ `);
    const result = ok(plan(text, [{ name: "claude", to: "paseo", provider: "claude" }]));
    expect(result.text.split("\n")[2]).toBe(`    "claude": { "command": "bunx", /* mine */ "args": ["x"], "paseo_provider": "claude", "paseo_fallback": "direct", "paseo_start": "always" /* pinned */ },`);
    expect(changedLines(text, result.text)).toEqual([3]);
    // A comment between the keys that sits after a value, with the keys added after the last one.
    const blockComment = ONE_LINE.replace(`"args": ["x"] }`, `"args": ["x"], /* mine */ "paseo_provider": "claude" }`);
    const direct = ok(plan(blockComment, [{ name: "claude", to: "direct", provider: "claude" }]));
    expect(direct.text.split("\n")[2]).toBe(`    "claude": { "command": "bunx", "args": ["x"], /* mine */ "paseo_provider": "claude", "paseo_start": "never" },`);
  });

  test("a comment after the entry stays after its closing brace; an entry sharing its line stays on one line", () => {
    const trailing = ONE_LINE.replace(`"args": ["x"] },`, `"args": ["x"] }, // the one I use`);
    const result = ok(plan(trailing, [{ name: "claude", to: "paseo", provider: "claude" }]));
    expect(replaced(trailing, result.text, 3).to.at(-1)).toBe("    }, // the one I use");
    const shared = `{\n  "agent_servers": { "claude": { "command": "bunx", "args": ["x"] }, "codex": { "command": "c" } }\n}\n`;
    const same = ok(plan(shared, [{ name: "claude", to: "paseo", provider: "claude" }]));
    expect(same.text.split("\n")[1]).toBe(`  "agent_servers": { "claude": { "command": "bunx", "args": ["x"], "paseo_provider": "claude", "paseo_fallback": "direct", "paseo_start": "always" }, "codex": { "command": "c" } }`);
  });

  test("a fill row on a one-line entry is rewritten one key per line too", () => {
    const text = ONE_LINE.replace(`"args": ["x"] }`, `"args": ["x"], "paseo_provider": "claude" }`);
    const result = ok(plan(text, [{ name: "claude", to: "paseo", provider: "claude", fill: true }]));
    expect(replaced(text, result.text, 3).to).toEqual(['    "claude": {', '      "command": "bunx",', '      "args": ["x"],', '      "paseo_provider": "claude",', '      "paseo_start": "always"', "    },"]);
  });

  test("Rename alone: a one-line entry with fallback stays on one line with paseo_fallback in its place", () => {
    const text = ONE_LINE.replace(`"args": ["x"] }`, `"args": ["x"], "fallback": "direct" }`);
    const result = ok(plan(text, []));
    expect(result.text.split("\n")[2]).toBe(`    "claude": { "command": "bunx", "args": ["x"], "paseo_fallback": "direct" },`);
    expect(changedLines(text, result.text)).toEqual([3]);
  });

  test("a tab-indented file keeps its tabs and its step", () => {
    const text = '{\n\t"agent_servers": {\n\t\t"claude": { "command": "bunx" }\n\t}\n}\n';
    const result = ok(plan(text, [{ name: "claude", to: "direct-start", provider: "claude" }]));
    expect(result.text).toBe('{\n\t"agent_servers": {\n\t\t"claude": {\n\t\t\t"command": "bunx",\n\t\t\t"paseo_provider": "claude",\n\t\t\t"paseo_start": "on_move"\n\t\t}\n\t}\n}\n');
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
    '      "paseo_fallback": "direct"',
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
    expect(lines.slice(4, 11)).toEqual(['    "opencode": {', '      "command": "opencode", // the program', '      "args": ["acp"],', '      "paseo_provider": "opencode",', '      "paseo_fallback": "direct",', '      "paseo_start": "always",', "    },"]);
    // Every line of the original is still there, in order.
    expect(lines.filter((_, i) => i < 7 || i > 9)).toEqual(MULTI.split("\n"));
  });

  test("a last property without a trailing comma gets one, and the new keys follow without one at the end", () => {
    const result = ok(plan(MULTI, [{ name: "c", to: "direct-start", provider: "c" }]));
    expect(result.text.split("\n").slice(13, 20)).toEqual(['    "c": {', '      "command": "c",', '      "args": [],', '      "paseo_provider": "c",', '      "paseo_start": "on_move"', "    }", "  }"]);
  });

  test("Setup writes the start value on a multi-line entry: each choice adds paseo_start on its own line, the provider's comment kept", () => {
    const onMove = ok(plan(MULTI, [{ name: "b", to: "direct-start", provider: "b" }]));
    expect(onMove.text).toContain('      "paseo_provider": "b", // mine\n      "paseo_fallback": "direct",\n      "paseo_start": "on_move"\n');
    const never = ok(plan(MULTI, [{ name: "b", to: "direct", provider: "b" }]));
    expect(never.text).toContain('      "paseo_provider": "b", // mine\n      "paseo_fallback": "direct",\n      "paseo_start": "never"\n');
    // A value already there is replaced in place.
    const back = ok(plan(never.text, [{ name: "b", to: "paseo", provider: "b" }]));
    expect(back.text).toBe(never.text.replace('"paseo_start": "never"', '"paseo_start": "always"'));
  });
});

describe("files written by earlier versions", () => {
  for (const name of ["install-0.5.0", "install-0.6.0", "install-0.7.0", "setup-0.7.0", "install-0.8.0", "setup-0.8.0"]) {
    test(`${name}: every row changed in turn rewrites only the entry, and so does direct only after it`, () => {
      const text = fixture(name);
      const before = servers(text);
      for (const entry of Object.keys(before)) {
        const there = ok(plan(text, [{ name: entry, to: "direct-start", provider: entry }]));
        const line = text.split("\n").findIndex((l) => l.trimStart().startsWith(`"${entry}": {`)) + 1;
        const oneLine = text.split("\n")[line - 1]!.trimEnd().endsWith("},");
        const wasOne = oneLine && text.split("\n")[line - 1]!.includes('"command"');
        const swapped = replaced(text, there.text, line);
        if (wasOne) {
          expect(swapped.to.length).toBeGreaterThan(3);
          expect(swapped.to[0]).toBe(`${swapped.from.slice(0, swapped.from.indexOf('"'))}"${entry}": {`);
        }
        expect(servers(there.text)[entry]).toEqual({ ...before[entry], paseo_provider: entry, paseo_start: "on_move" });
        const back = ok(plan(there.text, [{ name: entry, to: "direct", provider: entry }]));
        expect(servers(back.text)[entry]).toEqual({ ...before[entry], paseo_provider: entry, paseo_start: "never" });
        // Every other entry reads as it did.
        for (const other of Object.keys(before)) if (other !== entry) expect(servers(back.text)[other]).toEqual(before[other]);
      }
    });
  }

  test("Entries unchanged in number: every row of the 0.7.0 setup file set to start in Paseo keeps the same entry names", () => {
    const text = fixture("setup-0.7.0");
    const names = Object.keys(servers(text));
    const result = ok(plan(text, names.map((n) => ({ name: n, to: "paseo" as const, provider: n }))));
    expect(Object.keys(servers(result.text))).toEqual(names);
    // Each entry on one line became a block of its keys and the new ones.
    expect(result.text.split("\n").length).toBeGreaterThan(text.split("\n").length);
  });

  test("the default as acp-tui setup sets it, beside an entry change", () => {
    const text = fixture("install-0.6.0");
    const result = ok(plan(text, [{ name: "codex", to: "paseo", provider: "codex" }], "codex"));
    expect(result.text).toContain(`  "default_agent_server": "codex",`);
    expect(result.changes.map((c) => c.kind)).toEqual(["entry", "default"]);
    expect(result.changes[0]).toMatchObject({ kind: "entry", name: "codex" });
  });
});

describe("line endings and byte order mark", () => {
  test("CRLF and a BOM are kept, one-line and multi-line", () => {
    const crlf = `﻿${ONE_LINE.replaceAll("\n", "\r\n")}`;
    const result = ok(plan(crlf, [{ name: "codex", to: "paseo", provider: "codex" }]));
    expect(result.text.startsWith("﻿")).toBe(true);
    expect(result.text.replaceAll("\r\n", "").includes("\n")).toBe(false);
    expect(result.text).toContain(`    "codex": {\r\n      "command": "codex-acp",\r\n      "args": [],\r\n      "paseo_provider": "codex",\r\n      "paseo_fallback": "direct",\r\n      "paseo_start": "always"\r\n    },\r\n`);
    const multi = `﻿{\r\n  "agent_servers": {\r\n    "o": {\r\n      "command": "o",\r\n    },\r\n  },\r\n}\r\n`;
    const edited = ok(plan(multi, [{ name: "o", to: "paseo", provider: "o" }]));
    expect(edited.text).toBe(`﻿{\r\n  "agent_servers": {\r\n    "o": {\r\n      "command": "o",\r\n      "paseo_provider": "o",\r\n      "paseo_fallback": "direct",\r\n      "paseo_start": "always",\r\n    },\r\n  },\r\n}\r\n`);
  });
});

describe("the result check", () => {
  test("Nothing changed: rows at their values and no default plan nothing", () => {
    const result = ok(plan(ONE_LINE, []));
    expect(result.changes).toEqual([]);
    expect(result.text).toBe(ONE_LINE);
  });

  test("Check fails: a hook that breaks the claude entry's edit refuses, with the keys to set in the claude entry", () => {
    const result = plan(ONE_LINE, [{ name: "claude", to: "paseo", provider: "claude" }], null, (t) => t.replace(`"paseo_fallback": "direct"`, `"paseo_fallback": "never"`));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("check");
    expect(result.failures).toContain("the claude entry is not as planned");
    expect(result.manual).toEqual([`in the claude entry of agent_servers: set "paseo_provider": "claude", "paseo_fallback": "direct", "paseo_start": "always"`]);
  });

  test("checkPaseoSetup names a changed other entry, a gained entry and another setting", () => {
    const after = ONE_LINE.replace(`"codex-acp"`, `"other"`).replace(`  },\n}`, `    "x": { "command": "x" },\n  },\n  "mouse": "off",\n}`);
    expect(checkPaseoSetup(ONE_LINE, after, { entries: {}, defaultName: null }, { platform: "linux", env: ENV })).toEqual(expect.arrayContaining(["agent_servers gained x", "the codex entry changed", "mouse changed"]));
  });
});

/** An auggie entry whose Paseo keys are commented out, as a user leaves them. */
const AUGGIE = `{
  "agent_servers": {
    "auggie": {
      "command": "auggie",
      "args": ["--acp"],
      // "paseo_provider": "auggie-acp",
      // "paseo_fallback": "direct"
    },
    "claude": { "command": "bunx", "args": ["x"] },
  },
  "default_agent_server": "auggie",
}
`;
const count = (text: string, word: string) => text.split(word).length - 1;

describe("commented lines", () => {
  test("commentedKeys: line comments alone on their line directly in the entry, with or without a space and a comma; not block comments, trailing comments, nested objects or other places", () => {
    const text = `{
  // "paseo_provider": "top",
  "agent_servers": {
    "a": {
      "command": "a",
      //"paseo_provider":"a-one"
      // "paseo_provider": "a-two",
      // "paseo_start": "on_move",
      "env": {
        // "paseo_fallback": "direct"
      },
      /* "paseo_fallback": "direct" */
    },
    "b": { "command": "b", // "paseo_provider": "b-x"
    },
    "c": {
      "command": "c",
      "paseo_provider": "c-live",
      // "paseo_provider": "c-old"
    },
  },
}
`;
    const found = commentedKeys(text);
    expect([...found.keys()]).toEqual(["a"]);
    expect([...found.get("a")!.values()].map((k) => [k.key, k.value, k.comma])).toEqual([["paseo_provider", "a-one", false], ["paseo_start", "on_move", true]]);
  });

  test("Commented provider line: start in Paseo uncomments paseo_provider and fallback in place, leaving one paseo_provider line; the file passes the configuration check", () => {
    const result = ok(plan(AUGGIE, [{ name: "auggie", to: "paseo", provider: "auggie-acp" }]));
    expect(result.text).toBe(AUGGIE.replace(`// "paseo_provider": "auggie-acp",`, `"paseo_provider": "auggie-acp",`).replace(`// "paseo_fallback": "direct"`, `"paseo_fallback": "direct",\n      "paseo_start": "always"`));
    expect(count(result.text, `"paseo_provider"`)).toBe(1);
    expect(servers(result.text).auggie).toEqual({ command: "auggie", args: ["--acp"], paseo_provider: "auggie-acp", paseo_fallback: "direct", paseo_start: "always" });
    expect(checkedProblems(result.text, "linux", ENV)).toEqual(checkedProblems(AUGGIE, "linux", ENV));
    expect(result.changes[0]).toMatchObject({ kind: "entry", name: "auggie", ops: [{ key: "paseo_provider", value: "auggie-acp" }, { key: "paseo_fallback", value: "direct" }, { key: "paseo_start", value: "always" }], line: 3 });
  });

  test("Commented provider line with another value: the uncommented line takes the chosen provider", () => {
    const result = ok(plan(AUGGIE, [{ name: "auggie", to: "paseo", provider: "auggie-next" }]));
    expect(result.text.split("\n")[5]).toBe(`      "paseo_provider": "auggie-next",`);
  });

  test("Commented fallback line becomes paseo_fallback: a commented old fallback line is renamed as it is uncommented, and not when paseo_fallback is active", () => {
    const old = AUGGIE.replace(`// "paseo_fallback": "direct"`, `// "fallback": "direct"`);
    expect(commentedKeys(old).get("auggie")?.get("paseo_fallback")).toMatchObject({ key: "paseo_fallback", value: "direct" });
    const result = ok(plan(old, [{ name: "auggie", to: "paseo", provider: "auggie-acp" }]));
    expect(result.text).toBe(AUGGIE.replace(`// "paseo_provider": "auggie-acp",`, `"paseo_provider": "auggie-acp",`).replace(`// "paseo_fallback": "direct"`, `"paseo_fallback": "direct",\n      "paseo_start": "always"`));
    expect(count(result.text, `"fallback"`)).toBe(0);
    expect(checkedProblems(result.text, "linux", ENV)).toEqual([]);
    // A commented old line beside an active paseo_fallback is left alone.
    const both = old.replace(`// "paseo_provider": "auggie-acp",`, `"paseo_provider": "auggie-acp", "paseo_fallback": "direct",`);
    expect(commentedKeys(both).get("auggie")?.has("paseo_fallback") ?? false).toBe(false);
  });

  test("Setup renames fallback to paseo_fallback: an active old key is renamed in place, value kept, in every entry that has one, listed as a change; alone it is worth writing; not where paseo_fallback is set too", () => {
    const text = `{\n  "agent_servers": {\n    "claude": { "command": "bunx", "args": ["x"], "paseo_provider": "claude", "fallback": "direct" },\n    "codex": {\n      "command": "codex-acp",\n      "paseo_provider": "codex",\n      "fallback": "direct", // kept\n      "paseo_start": "on_move"\n    },\n    "both": { "command": "b", "paseo_provider": "b", "paseo_fallback": "direct", "fallback": "direct", "paseo_start": "always" },\n  },\n}\n`;
    // A row changed in one entry renames the old key in the others too.
    const result = ok(plan(text, [{ name: "codex", to: "paseo", provider: "codex" }]));
    expect(result.text).toBe(
      text
        .replace(`"paseo_provider": "claude", "fallback": "direct" }`, `"paseo_provider": "claude", "paseo_fallback": "direct" }`)
        .replace(`      "fallback": "direct", // kept\n      "paseo_start": "on_move"`, `      "paseo_fallback": "direct", // kept\n      "paseo_start": "always"`),
    );
    expect(servers(result.text).both).toEqual({ command: "b", paseo_provider: "b", paseo_fallback: "direct", fallback: "direct", paseo_start: "always" });
    expect(result.changes).toEqual([
      { kind: "rename", name: "claude", line: 3 },
      { kind: "rename", name: "codex", line: 4 },
      { kind: "entry", name: "codex", to: "paseo", ops: [{ key: "paseo_start", value: "always" }], line: 4 },
    ]);
    // With nothing else to do, the renames alone are written.
    const alone = ok(plan(text, []));
    expect(alone.changes.map((c) => c.kind)).toEqual(["rename", "rename"]);
    expect(count(alone.text, `"fallback"`)).toBe(1);
    expect(servers(alone.text).codex).toEqual({ command: "codex-acp", paseo_provider: "codex", paseo_fallback: "direct", paseo_start: "on_move" });
    // An invalid old key (no paseo_provider) is renamed too, without the check calling its problem new.
    const invalid = `{\n  "agent_servers": {\n    "a": { "command": "a", "fallback": "direct" },\n  },\n}\n`;
    expect(ok(plan(invalid, [])).text).toBe(invalid.replace(`"fallback"`, `"paseo_fallback"`));
  });

  test("Commented fallback line uncommented: with paseo_provider live and fallback commented, start in Paseo uncomments fallback in place and adds the comma it needs", () => {
    const text = AUGGIE.replace(`// "paseo_provider": "auggie-acp",`, `"paseo_provider": "auggie-acp"`).replace(`// "paseo_fallback": "direct"`, `//"paseo_fallback": "never"`);
    const result = ok(plan(text, [{ name: "auggie", to: "paseo", provider: "auggie-acp" }]));
    expect(result.text.split("\n").slice(4, 9)).toEqual([`      "args": ["--acp"],`, `      "paseo_provider": "auggie-acp",`, `      "paseo_fallback": "direct",`, `      "paseo_start": "always"`, `    },`]);
    expect(count(result.text, `"paseo_fallback"`)).toBe(1);
  });

  test("start direct on a commented entry: paseo_provider uncommented, the fallback line left commented, paseo_start inserted after the provider", () => {
    const result = ok(plan(AUGGIE, [{ name: "auggie", to: "direct-start", provider: "auggie-acp" }]));
    expect(result.text.split("\n").slice(3, 10)).toEqual([
      `      "command": "auggie",`,
      `      "args": ["--acp"],`,
      `      "paseo_provider": "auggie-acp",`,
      `      "paseo_start": "on_move",`,
      `      // "paseo_fallback": "direct"`,
      `    },`,
      `    "claude": { "command": "bunx", "args": ["x"] },`,
    ]);
    expect(servers(result.text).auggie).toEqual({ command: "auggie", args: ["--acp"], paseo_provider: "auggie-acp", paseo_start: "on_move" });
  });

  test("commas: a property before the comment without one gains it; a commented line without one gains it when a property follows", () => {
    const text = `{\n  "agent_servers": {\n    "auggie": {\n      "command": "auggie"\n      // "paseo_provider": "auggie-acp"\n      , "args": ["--acp"]\n    },\n  },\n}\n`;
    const middle = `{\n  "agent_servers": {\n    "auggie": {\n      "command": "auggie",\n      // "paseo_provider": "auggie-acp"\n      "args": ["--acp"]\n    },\n  },\n}\n`;
    const last = `{\n  "agent_servers": {\n    "auggie": {\n      "command": "auggie",\n      "args": ["--acp"]\n      // "paseo_provider": "auggie-acp"\n      // "paseo_fallback": "direct"\n    },\n  },\n}\n`;
    for (const t of [text, middle, last]) {
      const result = ok(plan(t, [{ name: "auggie", to: "paseo", provider: "auggie-acp" }]));
      expect(servers(result.text).auggie).toEqual({ command: "auggie", args: ["--acp"], paseo_provider: "auggie-acp", paseo_fallback: "direct", paseo_start: "always" });
      expect(count(result.text, "//")).toBe(0);
    }
    expect(ok(plan(middle, [{ name: "auggie", to: "paseo", provider: "auggie-acp" }])).text.split("\n")[4]).toBe(`      "paseo_provider": "auggie-acp",`);
    expect(ok(plan(last, [{ name: "auggie", to: "paseo", provider: "auggie-acp" }])).text.split("\n").slice(4, 8)).toEqual([`      "args": ["--acp"],`, `      "paseo_provider": "auggie-acp",`, `      "paseo_fallback": "direct",`, `      "paseo_start": "always"`]);
  });

  test("a comment toggled at the start of the line keeps the indentation after its //", () => {
    const text = AUGGIE.replace(`      // "paseo_provider": "auggie-acp",`, `//      "paseo_provider": "auggie-acp",`).replace(`      // "paseo_fallback": "direct"`, `//      "paseo_fallback": "direct"`);
    const result = ok(plan(text, [{ name: "auggie", to: "paseo", provider: "auggie-acp" }]));
    expect(result.text).toBe(AUGGIE.replace(`// "paseo_provider"`, `"paseo_provider"`).replace(`// "paseo_fallback": "direct"`, `"paseo_fallback": "direct",\n      "paseo_start": "always"`));
  });

  test("a CRLF file keeps its line endings when a line is uncommented, and of two commented provider lines the first is used", () => {
    const text = AUGGIE.replace(`// "paseo_fallback": "direct"`, `// "paseo_provider": "auggie-other"`).replaceAll("\n", "\r\n");
    const result = ok(plan(text, [{ name: "auggie", to: "paseo", provider: "auggie-acp" }]));
    expect(result.text.split("\r\n").slice(5, 9)).toEqual([`      "paseo_provider": "auggie-acp",`, `      "paseo_fallback": "direct",`, `      "paseo_start": "always",`, `      // "paseo_provider": "auggie-other"`]);
    expect(result.text.replaceAll("\r\n", "")).not.toContain("\n");
    expect(servers(result.text).auggie).toEqual({ command: "auggie", args: ["--acp"], paseo_provider: "auggie-acp", paseo_fallback: "direct", paseo_start: "always" });
  });

  test("Setup writes the start value into a commented paseo_start line: the line is uncommented in place with the chosen value", () => {
    const text = AUGGIE.replace(`// "paseo_provider": "auggie-acp",`, `"paseo_provider": "auggie-acp",\n      // "paseo_start": "on_move",`);
    const result = ok(plan(text, [{ name: "auggie", to: "direct", provider: "auggie-acp" }]));
    expect(result.text).toBe(text.replace(`// "paseo_start": "on_move",`, `"paseo_start": "never",`));
    expect(count(result.text, `"paseo_start"`)).toBe(1);
  });

  test("Direct only leaves comments alone: an entry with only commented Paseo lines set to direct only plans nothing", () => {
    const result = ok(plan(AUGGIE, [{ name: "auggie", to: "direct", provider: "auggie-acp" }]));
    expect(result.text).toBe(AUGGIE);
    expect(result.changes).toEqual([]);
  });
});
