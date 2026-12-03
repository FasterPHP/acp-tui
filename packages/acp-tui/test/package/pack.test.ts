// The npm package's tarball (spec tui-package "Published package", scenario "Tarball contents"):
// `scripts/pack.ts` builds it once into a temporary directory, and its file list, its
// `package.json` and its text are checked. No install here; `install.pty.test.ts` installs it.
import { beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../../..");
const WORKSPACE = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string; engines: Record<string, string>; scripts: Record<string, string> };
/** What `scripts/pack.ts` builds into the bundle (its `BUNDLED`) and its notices file. The script
 *  lies outside this package's TypeScript root, so it is run, not imported. */
const BUNDLED = ["@opentui/solid", "@opentui/keymap", "solid-js"];
const NOTICES_FILE = "THIRD-PARTY-NOTICES.md";
const SOURCE = JSON.parse(readFileSync(join(ROOT, "packages/acp-tui/package.json"), "utf8")) as { version: string; dependencies: Record<string, string> };

interface Packed {
  readonly files: string[];
  readonly manifest: Record<string, unknown> & { dependencies: Record<string, string> };
  readonly extracted: string;
}

let packed: Packed;

beforeAll(async () => {
  const out = realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-pack-")));
  const run = Bun.spawnSync([process.execPath, join(ROOT, "scripts", "pack.ts"), "--out", out], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`pack failed: ${run.stderr.toString()}`);
  const tarball = run.stdout.toString().trim().split(/\r?\n/).at(-1)!;
  // tar runs in the tarball's directory with relative names: GNU tar (Git for Windows' bash) would
  // read a drive letter's colon as a remote host.
  const list = Bun.spawnSync(["tar", "-tzf", basename(tarball)], { cwd: dirname(tarball), stdout: "pipe", stderr: "pipe" });
  if (list.exitCode !== 0) throw new Error(list.stderr.toString());
  const files = list.stdout.toString().split(/\r?\n/).filter((f) => f !== "").map((f) => f.replace(/^package\//, ""));
  const extracted = join(out, "extracted");
  mkdirSync(extracted, { recursive: true });
  const untar = Bun.spawnSync(["tar", "-xzf", join("..", basename(tarball))], { cwd: extracted, stdout: "pipe", stderr: "pipe" });
  if (untar.exitCode !== 0) throw new Error(untar.stderr.toString());
  const manifest = JSON.parse(readFileSync(join(extracted, "package", "package.json"), "utf8")) as Packed["manifest"];
  packed = { files, manifest, extracted: join(extracted, "package") };
}, 120_000);

describe("Published package (tui-package)", () => {
  test("Tarball contents: the command, the built program, assets, schema and the package files; no tests, benchmarks or scripts", () => {
    const { files } = packed;
    for (const file of ["bin/acp-tui.js", "dist/cli.js", "README.md", "CHANGELOG.md", "LICENSE", "NOTICE", NOTICES_FILE, "package.json", "schema/config.schema.json", "schema/theme.schema.json", "assets/grammars/manifest.json"]) {
      expect(files).toContain(file);
    }
    expect(files.filter((f) => f.startsWith("assets/grammars/php/")).length).toBeGreaterThan(0);
    for (const file of files) {
      expect(file).not.toMatch(/(^|\/)(test|tests|bench|scripts|src|node_modules)\//);
      expect(file).not.toMatch(/\.(ts|tsx)$/);
    }
    // Only the files named in `files`, and nothing of the workspace's tooling.
    for (const file of files) expect(file).toMatch(/^(bin|dist|assets|schema)\/|^(README\.md|CHANGELOG\.md|LICENSE|NOTICE|package\.json|THIRD-PARTY-NOTICES\.md)$/);
  });

  test("Tarball contents: package.json is publishable, with no private flag or workspace dependency, pinned dependencies and Bun's version", () => {
    const m = packed.manifest;
    expect(m["name"]).toBe("acp-tui");
    expect(m["version"]).toBe(SOURCE.version);
    expect(m["private"]).toBeUndefined();
    expect(m["devDependencies"]).toBeUndefined();
    expect(m["scripts"]).toBeUndefined();
    expect(m["license"]).toBe("Apache-2.0");
    expect(m["repository"]).toEqual({ type: "git", url: "https://github.com/FasterPHP/acp-tui" });
    expect(m["engines"]).toEqual({ bun: WORKSPACE.engines["bun"]! });
    expect(m["bin"]).toEqual({ "acp-tui": "bin/acp-tui.js" });
    expect(m["type"]).toBe("module");
    expect(Array.isArray(m["keywords"]) && (m["keywords"] as string[]).includes("acp")).toBe(true);
    expect(typeof m["description"]).toBe("string");
    expect(JSON.stringify(m)).not.toContain("workspace:");
    for (const [name, version] of Object.entries(m.dependencies)) {
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(version).toBe(SOURCE.dependencies[name]!);
    }
    // The model is built in, and so are Solid and the OpenTUI packages that use it.
    expect(Object.keys(m.dependencies).sort()).toEqual(["@agentclientprotocol/sdk", "@opentui/core", "jsonc-parser", "marked", "zod"]);
    for (const name of [...BUNDLED, "acp-model"]) expect(m.dependencies[name]).toBeUndefined();
  });

  test("Tarball contents: one Solid runtime, built in; the bundled packages' and generated tables' licences in the notices", () => {
    const code = packed.files.filter((f) => f.startsWith("dist/")).map((f) => readFileSync(join(packed.extracted, f), "utf8")).join("\n");
    for (const name of [...BUNDLED, "acp-model", "@babel/core"]) {
      const quoted = name.replace(/[/@]/g, (c) => `\\${c}`);
      expect(code).not.toMatch(new RegExp(`(?:from\\s*|import\\s*\\(\\s*|require\\s*\\(\\s*)["']${quoted}(?:/[^"']*)?["']`));
    }
    const notices = readFileSync(join(packed.extracted, NOTICES_FILE), "utf8");
    for (const name of ["solid-js", "@opentui/solid", "@opentui/keymap"]) expect(notices).toContain(`## ${name} `);
    // The generated tables' licence texts, which the build drops with the modules' comments.
    expect(notices).toContain("## Emoji names (Unicode emoji-test.txt, Emoji 18.0)");
    expect(notices).toContain("UNICODE LICENSE V3");
    expect(notices).toContain("Copyright (c) 1991-2026 Unicode, Inc.");
    expect(notices).toContain("## LaTeX to Unicode symbols (unicode2latex 7.0.35)");
    expect(notices).toContain("ISC License");
    expect(notices).toContain("Copyright (c) Emiliano Heyns");
    expect(notices).not.toMatch(/^\/\//m);
    const launcher = readFileSync(join(packed.extracted, "bin/acp-tui.js"), "utf8");
    expect(launcher.split("\n")[0]).toBe("#!/usr/bin/env bun");
  });

  test("Tarball contents: no path of the machine that packed it", () => {
    const home = homedir();
    for (const file of packed.files) {
      if (file.endsWith(".wasm")) continue;
      const text = readFileSync(join(packed.extracted, file), "utf8");
      expect(text.includes(ROOT)).toBe(false);
      if (home.length > 1) expect(text.includes(home)).toBe(false);
    }
  });

  test("bun run pack is the workspace's script for it, and this test knows what it bundles", () => {
    expect(WORKSPACE.scripts["pack"]).toBe("bun scripts/pack.ts");
    const script = readFileSync(join(ROOT, "scripts", "pack.ts"), "utf8");
    expect(script).toContain(`export const BUNDLED = ${JSON.stringify(BUNDLED).replaceAll(",", ", ")};`);
    expect(script).toContain(`export const NOTICES_FILE = "${NOTICES_FILE}";`);
  });
});
