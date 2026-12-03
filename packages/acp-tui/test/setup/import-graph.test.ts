// The setup modules load no OpenTUI and no Solid (harness-setup, design D2 and D8): install-cli is a
// plain script that must not load the renderer, and `acp-tui setup` and the first-launch prompt run
// on the main screen before it. Run from a directory without this package's bunfig.toml, as an
// installed `acp-tui` is. Every module in src/setup/ and its subdirectories (the keyboard list in
// keys/, setup-paseo-and-npm design D1) is imported, so a new one is covered too.
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SETUP = join(import.meta.dir, "../../src/setup");

test("src/setup/ imports no OpenTUI module and nothing that loads one, src/setup/paseo/ through the ACP connection and launch included", async () => {
  const modules = (readdirSync(SETUP, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts")).map((f) => join(SETUP, f));
  const names = modules.map((m) => m.slice(SETUP.length + 1).replaceAll("\\", "/"));
  expect(names).toContain("detect.ts");
  expect(names).toContain("prompt.ts");
  for (const keys of ["keys/decode.ts", "keys/list.ts", "keys/terminal.ts"]) expect(names).toContain(keys);
  // setup paseo (setup-paseo-and-npm D6): its check reaches the ACP connection and the launch.
  for (const paseo of ["paseo/check.ts", "paseo/command.ts", "paseo/edit.ts", "paseo/providers.ts"]) expect(names).toContain(paseo);
  const script = `
    ${modules.map((m) => `await import(${JSON.stringify(m)});`).join("\n    ")}
    const loaded = Object.keys(require.cache);
    console.log(JSON.stringify({
      ui: loaded.filter((k) => k.includes("solid-js") || k.includes("@opentui")),
      agent: ["connection.ts", "launch.ts"].filter((f) => loaded.some((k) => k.replaceAll("\\\\", "/").endsWith("/src/agent/" + f))),
    }));
  `;
  const proc = Bun.spawn(["bun", "-e", script], { cwd: process.env.TMPDIR ?? tmpdir(), stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = [await new Response(proc.stdout).text(), await new Response(proc.stderr).text(), await proc.exited];
  expect(err).toBe("");
  expect(code).toBe(0);
  expect(JSON.parse(out.trim())).toEqual({ ui: [], agent: ["connection.ts", "launch.ts"] });
});
