// The skill helpers of `setup paseo` (paseo-skill-and-feedback, design D1): the version gate, the
// marker read from SKILL.md, the line, whether the step is wanted and the hand-over's closing line by exit status.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { bridgeHasSkill, handOverSkill, readSkillInstalled, skillCommandLine, skillFile, skillStateText, skillWanted, versionAtLeast } from "../../../src/setup/paseo/skill.ts";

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

  test("Line and step: not installed; installed and current (no step); older than the bridge; known only through --help; a file the bridge did not write (no step)", () => {
    const none = { bridgeVersion: "0.3.1", installed: { kind: "none" } } as const;
    expect(skillStateText(none)).toBe("not installed");
    expect(skillWanted(none)).toBe(true);
    const current = { bridgeVersion: "0.3.1", installed: { kind: "bridge", version: "0.3.1" } } as const;
    expect(skillStateText(current)).toBe("installed 0.3.1");
    expect(skillWanted(current)).toBe(false);
    const older = { bridgeVersion: "0.3.1", installed: { kind: "bridge", version: "0.3.0" } } as const;
    expect(skillStateText(older)).toBe("installed 0.3.0, the bridge has 0.3.1");
    expect(skillWanted(older)).toBe(true);
    const byHelp = { bridgeVersion: null, installed: { kind: "bridge", version: "0.3.0" } } as const;
    expect(skillStateText(byHelp)).toBe("installed 0.3.0");
    expect(skillWanted(byHelp)).toBe(true);
    expect(skillWanted({ bridgeVersion: "0.3.1", installed: { kind: "foreign" } })).toBe(false);
    expect(skillCommandLine("paseo-acp-bridge")).toBe("run paseo-acp-bridge install-skill to install it");
  });

  test("Hand-over: install-skill without --yes; the closing line by exit status and what SKILL.md says after; only a start failure or a status other than 0 and 1 is a failure", async () => {
    let text: string | null = null;
    const runs: string[][] = [];
    const ok = await handOverSkill(["paseo-acp-bridge"], { env: { HOME }, platform: "linux", read: reader2(), run: async (argv) => (runs.push([...argv]), (text = marked("0.3.1")), 0) });
    expect(runs).toEqual([["paseo-acp-bridge", "install-skill"]]);
    expect(ok).toEqual({ line: "The move-to-paseo skill is installed (0.3.1).", failed: false });
    text = null;
    expect(await handOverSkill(["bun", "/x/main.ts"], { env: { HOME }, platform: "linux", read: reader2(), run: async (argv) => (runs.push([...argv]), 1) })).toEqual({ line: "The move-to-paseo skill was not installed; nothing was installed.", failed: false });
    expect(runs[1]).toEqual(["bun", "/x/main.ts", "install-skill"]);
    const failed = await handOverSkill(["paseo-acp-bridge"], { env: { HOME }, platform: "linux", read: reader2(), run: async () => ((text = "partial"), 1) });
    expect(failed.failed).toBe(false);
    expect(failed.line).toStartWith("paseo-acp-bridge install-skill ended with status 1; check ");
    text = null;
    expect(await handOverSkill(["paseo-acp-bridge"], { env: { HOME }, platform: "linux", read: reader2(), run: async () => 2 })).toEqual({ line: "paseo-acp-bridge install-skill failed with status 2; nothing was installed.", failed: true });
    const unstarted = await handOverSkill(["paseo-acp-bridge"], { env: { HOME }, platform: "linux", read: reader2(), run: async () => { throw new Error("not found"); } });
    expect(unstarted).toEqual({ line: "The move-to-paseo skill was not installed: paseo-acp-bridge install-skill could not be started (not found).", failed: true });
    function reader2() {
      return () => {
        if (text === null) throw new Error("ENOENT");
        return text;
      };
    }
  });
});
