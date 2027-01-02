// `config --check` on an entry that fixes the Claude adapter at an older version than acp-tui was checked with.
import { describe, expect, test } from "bun:test";
import { CLAUDE_ADAPTER_PACKAGE_NAME as NAME, CLAUDE_ADAPTER_VERSION as CHECKED } from "../../src/agent/command.ts";
import { parseConfigText } from "../../src/config/load.ts";

const parse = (name: string, command: string, args: string[]) => parseConfigText(`{\n  "agent_servers": {\n    "${name}": { "command": "${command}",\n      "args": ${JSON.stringify(args)} }\n  }\n}\n`, "config.jsonc", { platform: "linux" });

describe("older Claude adapter", () => {
  test("a notice at the argument, for an entry of any name and any runner; no problem is counted", () => {
    const own = parse("claude", "bunx", ["--bun", `${NAME}@0.94.0`]);
    expect(own.problems).toEqual([]);
    expect(own.notices).toEqual([expect.objectContaining({ line: 4, severity: "notice", path: "agent_servers.claude.args.1", message: `runs claude-agent-acp 0.94.0; acp-tui is checked with ${CHECKED}` })]);
    expect(parse("work", "ms", ["exec", "npx", "-y", `${NAME}@0.81.2`]).notices).toEqual([expect.objectContaining({ path: "agent_servers.work.args.3", message: expect.stringContaining("0.81.2") })]);
  });

  test("silent for the checked version, a newer one, a tag, a range, no version and an installed adapter", () => {
    for (const spec of [`${NAME}@${CHECKED}`, `${NAME}@99.0.0`, `${NAME}@latest`, `${NAME}@^0.94.0`, NAME, "other@0.1.0"]) expect(parse("claude", "bunx", ["--bun", spec]).notices).toEqual([]);
    expect(parse("claude", "claude-agent-acp", []).notices).toEqual([]);
  });
});
