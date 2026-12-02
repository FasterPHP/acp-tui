// The setup modules load no OpenTUI and no Solid (harness-setup, design D2 and D8): install-cli is a
// plain script that must not load the renderer, and `acp-tui setup` and the first-launch prompt run
// on the main screen before it. Run from a directory without this package's bunfig.toml, as an
// installed `acp-tui` is. Every module in src/setup/ is imported, so a new one is covered too.
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SETUP = join(import.meta.dir, "../../src/setup");

test("src/setup/ imports no OpenTUI module and nothing that loads one", async () => {
  const modules = readdirSync(SETUP).filter((f) => f.endsWith(".ts")).map((f) => join(SETUP, f));
  expect(modules.map((m) => m.slice(SETUP.length + 1))).toContain("detect.ts");
  expect(modules.map((m) => m.slice(SETUP.length + 1))).toContain("prompt.ts");
  const script = `
    ${modules.map((m) => `await import(${JSON.stringify(m)});`).join("\n    ")}
    console.log(JSON.stringify(Object.keys(require.cache).filter((k) => k.includes("solid-js") || k.includes("@opentui"))));
  `;
  const proc = Bun.spawn(["bun", "-e", script], { cwd: process.env.TMPDIR ?? tmpdir(), stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = [await new Response(proc.stdout).text(), await new Response(proc.stderr).text(), await proc.exited];
  expect(err).toBe("");
  expect(code).toBe(0);
  expect(JSON.parse(out.trim())).toEqual([]);
});
