// Notices shown once a local day, or once for each version, recorded in a file that is neither trusted nor needed.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firstFor, firstToday } from "../../src/agent/shown-notices.ts";

const at = (text: string) => () => new Date(text).getTime();
const path = () => join(mkdtempSync(join(tmpdir(), "acp-tui-notices-")), "state", "notices.json");

describe("firstToday", () => {
  test("true once a day, per notice, and again the next day however few hours later", () => {
    const file = path();
    expect(firstToday("a", { file, now: at("2027-01-02T09:00:00") })).toBe(true);
    expect(firstToday("a", { file, now: at("2027-01-02T23:59:00") })).toBe(false);
    expect(firstToday("b", { file, now: at("2027-01-02T23:59:00") })).toBe(true);
    expect(firstToday("a", { file, now: at("2027-01-03T00:01:00") })).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ a: "2027-01-03", b: "2027-01-02" });
  });

  test("a file that does not parse, or holds something else, reads as nothing shown and is replaced", () => {
    const file = path();
    firstToday("a", { file });
    for (const text of ["{", "[1]", "null", '{"a":7}']) {
      writeFileSync(file, text);
      expect(firstToday("a", { file })).toBe(true);
      expect(firstToday("a", { file })).toBe(false);
    }
  });

  test("a file that cannot be written only means the notice is shown again", () => {
    const blocker = path();
    firstToday("a", { file: blocker });
    const file = join(blocker, "notices.json");
    expect(firstToday("a", { file })).toBe(true);
    expect(firstToday("a", { file })).toBe(true);
  });
});

describe("firstFor", () => {
  test("true once for each value, beside the daily notices in the same file", () => {
    const file = path();
    expect(firstFor("newer", "0.125.0", { file })).toBe(true);
    expect(firstToday("older", { file })).toBe(true);
    expect(firstFor("newer", "0.125.0", { file })).toBe(false);
    expect(firstFor("newer", "0.126.0", { file })).toBe(true);
    expect(firstToday("older", { file })).toBe(false);
  });
});
