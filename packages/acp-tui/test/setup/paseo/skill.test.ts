// The skill helpers of `setup paseo` (paseo-skill-and-feedback, design D1): the version gate, the
// marker read from SKILL.md, the line, the row and the hand-over's closing line by exit status.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { bridgeHasSkill, handOverSkill, readSkillInstalled, skillCommandLine, skillFile, skillRow, skillStateText, versionAtLeast } from "../../../src/setup/paseo/skill.ts";

const HOME = "/home/someone";
const marked = (version: string) => `---\nname: move-to-paseo\n---\n\n<!-- Written by paseo-acp-bridge install-skill ${version}. Remove with: paseo-acp-bridge install-skill --uninstall -->\n`;
const reader = (text: string | null) => (path: string) => {
  expect(path).toBe(join(HOME, ".agents", "skills", "move-to-paseo", "SKILL.md"));
  if (text === null) throw new Error("ENOENT");
  return text;
};

describe("move-to-paseo skill helpers", () => {
  test("Version gate: 0.3.0 and later have install-skill; 0.2.1, a fake version and none do not", () => {
    expect(bridgeHasSkill("0.3.0")).toBe(true);
    expect(bridgeHasSkill("0.3.1")).toBe(true);
    expect(bridgeHasSkill("1.0.0-beta.1")).toBe(true);
    expect(bridgeHasSkill("0.2.1")).toBe(false);
    expect(bridgeHasSkill("0.0.0-fake")).toBe(false);
    expect(bridgeHasSkill("unknown")).toBe(false);
    expect(bridgeHasSkill(null)).toBe(false);
    expect(versionAtLeast("0.10.0", "0.3.0")).toBe(true);
  });

  test("State from the marker: none, the bridge's version without the full stop, and a file the bridge did not write", () => {
    const env = { HOME };
    expect(skillFile(env)).toBe(join(HOME, ".agents", "skills", "move-to-paseo", "SKILL.md"));
    expect(readSkillInstalled(env, reader(null))).toEqual({ kind: "none" });
    expect(readSkillInstalled(env, reader(marked("0.3.1")))).toEqual({ kind: "bridge", version: "0.3.1" });
    expect(readSkillInstalled(env, reader("---\nname: move-to-paseo\n---\nmy own\n"))).toEqual({ kind: "foreign" });
  });

  test("Line and row: not installed; installed and current (fixed, muted); older than the bridge; known only through --help", () => {
    const none = { bridgeVersion: "0.3.1", installed: { kind: "none" } } as const;
    expect(skillStateText(none)).toBe("not installed");
    expect(skillRow(none)).toMatchObject({ name: "move-to-paseo skill (for harnesses run directly)", value: "keep" });
    const current = { bridgeVersion: "0.3.1", installed: { kind: "bridge", version: "0.3.1" } } as const;
    expect(skillStateText(current)).toBe("installed 0.3.1");
    expect(skillRow(current)).toMatchObject({ value: "current", fixed: true, muted: true });
    expect(skillRow(current)!.values![0]!.label).toBe("installed (0.3.1)");
    const older = { bridgeVersion: "0.3.1", installed: { kind: "bridge", version: "0.3.0" } } as const;
    expect(skillStateText(older)).toBe("installed 0.3.0, the bridge has 0.3.1");
    expect(skillRow(older)).toMatchObject({ value: "keep" });
    const byHelp = { bridgeVersion: null, installed: { kind: "bridge", version: "0.3.0" } } as const;
    expect(skillStateText(byHelp)).toBe("installed 0.3.0");
    expect(skillRow(byHelp)).toMatchObject({ value: "keep" });
    expect(skillRow({ bridgeVersion: "0.3.1", installed: { kind: "foreign" } })).toBeNull();
    expect(skillCommandLine("paseo-acp-bridge")).toBe("run paseo-acp-bridge install-skill to install it");
  });

  test("Hand-over: install-skill without --yes; the closing line by exit status and what SKILL.md says after", async () => {
    let text: string | null = null;
    const runs: string[][] = [];
    const ok = await handOverSkill(["paseo-acp-bridge"], { env: { HOME }, platform: "linux", read: reader2(), run: async (argv) => (runs.push([...argv]), (text = marked("0.3.1")), 0) });
    expect(runs).toEqual([["paseo-acp-bridge", "install-skill"]]);
    expect(ok).toEqual({ line: "The move-to-paseo skill is installed (0.3.1).", status: 0 });
    text = null;
    expect(await handOverSkill(["bun", "/x/main.ts"], { env: { HOME }, platform: "linux", read: reader2(), run: async (argv) => (runs.push([...argv]), 1) })).toEqual({ line: "The move-to-paseo skill was not installed; nothing was installed.", status: 1 });
    expect(runs[1]).toEqual(["bun", "/x/main.ts", "install-skill"]);
    const failed = await handOverSkill(["paseo-acp-bridge"], { env: { HOME }, platform: "linux", read: reader2(), run: async () => ((text = "partial"), 1) });
    expect(failed.status).toBe(1);
    expect(failed.line).toStartWith("paseo-acp-bridge install-skill failed with status 1");
    function reader2() {
      return () => {
        if (text === null) throw new Error("ENOENT");
        return text;
      };
    }
  });
});
