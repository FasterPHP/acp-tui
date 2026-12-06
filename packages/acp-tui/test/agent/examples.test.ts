// The agent examples' detection rules and short labels (harness-setup, design D1 and D3): every
// selectable example says which programs show it is installed and has a short name for the setup
// checklist; DeepSeek, which cannot be put in effect as written, has neither.
import { describe, expect, test } from "bun:test";
import { AGENT_EXAMPLES, selectableExampleNames } from "../../src/agent/examples.ts";

const byName = (name: string) => AGENT_EXAMPLES.find((e) => e.name === name)!;

describe("agent examples: order", () => {
  test("the examples are sorted by name, which is the order of the default file and of the names --harness takes", () => {
    const names = AGENT_EXAMPLES.map((e) => e.name);
    expect(names).toEqual([...names].sort());
    expect(selectableExampleNames()).toEqual(names.filter((n) => n !== "deepseek"));
  });
});

describe("agent examples: detection and labels", () => {
  test("every selectable example has a detection rule with at least one program, and a short label", () => {
    for (const name of selectableExampleNames()) {
      const example = byName(name);
      expect(example.label, name).toBeString();
      expect(example.label!.length, name).toBeGreaterThan(0);
      expect(example.label!.length, name).toBeLessThanOrEqual(24);
      expect(example.detect, name).toBeDefined();
      expect(example.detect!.programs.length, name).toBeGreaterThan(0);
    }
  });

  test("deepseek has neither and stays unselectable", () => {
    const deepseek = byName("deepseek");
    expect(deepseek.selectable).toBe(false);
    expect(deepseek.detect).toBeUndefined();
    expect(deepseek.label).toBeUndefined();
    expect(selectableExampleNames()).not.toContain("deepseek");
  });

  test("the programs of design D1: claude by Claude Code, cursor by cursor-agent, the adapters with what they adapt, the rest by their command", () => {
    expect(byName("claude").detect).toEqual({ programs: ["claude"] });
    expect(byName("cursor").detect).toEqual({ programs: ["cursor-agent"] });
    expect(byName("codex").detect).toEqual({ programs: ["codex-acp"], adapts: "codex" });
    expect(byName("pi").detect).toEqual({ programs: ["pi-acp", "pi"], adapts: "pi" });
    for (const name of ["opencode", "auggie", "copilot", "goose", "qwen", "agy"]) expect(byName(name).detect, name).toEqual({ programs: [byName(name).entry.command] });
  });

  test("no detection rule relies on bunx or the generic agent", () => {
    for (const example of AGENT_EXAMPLES) {
      expect(example.detect?.programs ?? []).not.toContain("bunx");
      expect(example.detect?.programs ?? []).not.toContain("agent");
    }
  });
});
