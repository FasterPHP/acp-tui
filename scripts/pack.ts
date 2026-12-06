// Packs acp-tui as an npm package.
//
//   bun scripts/pack.ts [--out <directory>] [--no-tarball]      (or: bun run pack)
//
// `packages/acp-tui/src/cli.ts` is built with `Bun.build` (target `bun`, OpenTUI's Solid
// transform, code split so `--version` loads no more than it needs) into `<out>/acp-tui/dist/`
// (`cli.js` and its chunks). Built in: acp-tui's own code, the workspace's `acp-model`, and the
// Solid runtime with the OpenTUI packages that use it (`BUNDLED`), so the package holds exactly
// one copy of Solid, its client build, and never installs the Babel that `@opentui/solid` needs
// only for transforming sources. Their licences go into
// `THIRD-PARTY-NOTICES.md`. The other packages in acp-tui's `dependencies` stay external and
// become the package's dependencies at the versions pinned in the workspace. `assets/` (the
// tree-sitter grammars) and `schema/` are copied beside `dist/`, so the bundle finds them through
// `src/package-dir.ts` exactly as the checkout does. Then `bun pm pack` in the staging directory
// writes the tarball into `<out>` (default `dist/pack/`, ignored by git).
//
// Why the rest stay external:
//   - `@opentui/core` loads its native library from the platform package installed beside it
//     (its own optional dependencies) and starts workers by path; bundling it breaks both.
//   - `@agentclientprotocol/sdk`, `marked`, `jsonc-parser` and `zod` could be bundled, but as
//     dependencies they stay visible, deduplicated and replaceable by a security update.
import { cp, mkdir, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { builtinModules } from "node:module";
import { join, relative, resolve, sep } from "node:path";
import solidPlugin from "@opentui/solid/bun-plugin";

const ROOT = resolve(import.meta.dir, "..");
const PACKAGE = join(ROOT, "packages", "acp-tui");

interface Manifest {
  name: string;
  version: string;
  license?: string;
  author?: unknown;
  repository?: unknown;
  engines?: Record<string, string>;
  dependencies?: Record<string, string>;
}

function parseArgs(argv: readonly string[]): { out: string; tarball: boolean } {
  let out = join(ROOT, "dist", "pack");
  let tarball = true;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out") {
      const value = argv[++i];
      if (!value) throw new Error("--out needs a directory");
      out = resolve(value);
    } else if (arg === "--no-tarball") tarball = false;
    else throw new Error(`unknown argument ${arg}`);
  }
  return { out, tarball };
}

/** Dependencies built into the bundle rather than installed: the Solid runtime and the OpenTUI
 *  packages that use it, so that exactly one copy of Solid (its client build) exists, and the
 *  Babel that `@opentui/solid` depends on for its source transform is never installed. */
export const BUNDLED = ["@opentui/solid", "@opentui/keymap", "solid-js"];

/** The external dependencies with their exact versions; anything not exact is refused. */
function externalDependencies(manifest: Manifest): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
    if (version.startsWith("workspace:") || BUNDLED.includes(name)) continue; // bundled
    if (!/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(version)) throw new Error(`dependency ${name}@${version} is not pinned to an exact version`);
    result[name] = version;
  }
  return result;
}

/** Bare specifiers left in the bundle (imports of packages), without Node's and Bun's builtins. */
function bareSpecifiers(code: string): Set<string> {
  const found = new Set<string>();
  const pattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"'./][^"']*)["']/g;
  for (const match of code.matchAll(pattern)) {
    const spec = match[1]!;
    if (spec.startsWith("node:") || spec.startsWith("bun:") || spec === "bun" || builtinModules.includes(spec)) continue;
    found.add(spec);
  }
  return found;
}

function packageOf(spec: string): string {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}


/** `startInteractive` imports `@opentui/solid/preload` to transform `.tsx` sources at run time;
 *  the bundle is already transformed and carries the Solid client build, so the preload (and the
 *  Babel it loads) is replaced by an empty module. */
const noSolidPreload: import("bun").BunPlugin = {
  name: "acp-tui-no-solid-preload",
  setup(build) {
    build.onResolve({ filter: /^@opentui\/solid\/preload$/ }, () => ({ path: "solid-preload", namespace: "acp-tui-empty" }));
    build.onLoad({ filter: /.*/, namespace: "acp-tui-empty" }, () => ({ contents: "export {};", loader: "js" }));
  },
};

/** The licence file of the packages built into the bundle. */
export const NOTICES_FILE = "THIRD-PARTY-NOTICES.md";

/** The directories of the `node_modules` packages among the bundle's inputs, by package name. */
function bundledPackages(inputs: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const input of inputs) {
    const path = resolve(ROOT, input);
    const parts = relative(ROOT, path).split(sep);
    const at = parts.lastIndexOf("node_modules");
    if (at === -1) continue;
    const name = parts[at + 1]!.startsWith("@") ? `${parts[at + 1]}/${parts[at + 2]}` : parts[at + 1]!;
    const dir = join(ROOT, ...parts.slice(0, at + 1), ...name.split("/"));
    found.set(name, dir);
  }
  return found;
}

/** Each bundled package's name, version, licence and licence text, sorted by name. */
async function thirdPartyNotices(bundled: Map<string, string>): Promise<string> {
  const sections: string[] = [];
  for (const name of [...bundled.keys()].sort()) {
    const dir = bundled.get(name)!;
    const meta = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { version: string; license?: string };
    const licenceFile = ["LICENSE", "LICENSE.md", "LICENSE.txt", "license", "LICENCE"].map((f) => join(dir, f));
    let text: string | null = null;
    for (const file of licenceFile) {
      if (await Bun.file(file).exists()) {
        text = (await readFile(file, "utf8")).trim();
        break;
      }
    }
    if (text === null) throw new Error(`no licence file in the bundled package ${name}`);
    sections.push(`## ${name} ${meta.version}\n\nLicence: ${meta.license ?? "see below"}\n\n\`\`\`\n${text}\n\`\`\`\n`);
  }
  const tables: string[] = [];
  for (const table of GENERATED_TABLES) {
    const text = generatedLicence(await readFile(join(PACKAGE, table.module), "utf8"), table.module);
    tables.push(`## ${table.title}\n\n${table.source}\n\n\`\`\`\n${text}\n\`\`\`\n`);
  }
  return `# Third-party notices\n\nacp-tui's built program (\`dist/\`) includes the following packages, each under its own licence.\n\n${sections.join("\n")}\nIt also includes data tables generated from the following sources, each distributed under the licence of its source.\n\n${tables.join("\n")}`;
}

/** The generated data tables built into the program, whose licence texts live in their modules'
 *  header comments (which the build drops), so they are copied into the notices. */
export const GENERATED_TABLES = [
  {
    title: "Emoji names (Unicode emoji-test.txt, Emoji 18.0)",
    module: "src/render/emoji/emoji-names.ts",
    source: "Generated from Unicode's emoji-test.txt (https://www.unicode.org/Public/18.0.0/emoji/emoji-test.txt), under the Unicode License v3.",
  },
  {
    title: "LaTeX to Unicode symbols (unicode2latex 7.0.35)",
    module: "src/render/math/latex-symbols.ts",
    source: "Generated from the npm package unicode2latex 7.0.35 (https://github.com/retorquere/unicode2latex), under the ISC licence.",
  },
] as const;

/** The licence text in a generated module's header: the comment lines after "distributed under the
 *  licence of its source:", up to the end of the header comment. */
export function generatedLicence(moduleText: string, name: string): string {
  const lines = moduleText.split("\n");
  const at = lines.findIndex((l) => l.startsWith("// The generated data is distributed under the licence of its source:"));
  if (at === -1) throw new Error(`no licence text in the generated module ${name}`);
  const body: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.startsWith("//")) break;
    body.push(line.replace(/^\/\/ ?/, ""));
  }
  const text = body.join("\n").trim();
  if (text === "") throw new Error(`an empty licence text in the generated module ${name}`);
  return text;
}

export async function pack(argv: readonly string[] = process.argv.slice(2)): Promise<{ staging: string; tarball: string | null }> {
  const { out, tarball } = parseArgs(argv);
  const manifest = JSON.parse(await readFile(join(PACKAGE, "package.json"), "utf8")) as Manifest;
  const workspace = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as Manifest;
  const dependencies = externalDependencies(manifest);
  const external = Object.keys(dependencies).flatMap((name) => [name, `${name}/*`]);

  const staging = join(out, "acp-tui");
  await rm(staging, { recursive: true, force: true });
  await mkdir(join(staging, "bin"), { recursive: true });

  const result = await Bun.build({
    entrypoints: [join(PACKAGE, "src", "cli.ts")],
    outdir: join(staging, "dist"),
    target: "bun",
    format: "esm",
    plugins: [solidPlugin, noSolidPreload],
    external,
    // No minifying: stack traces in crash reports stay readable.
    // Code split, so the parts loaded on demand (the app, the subcommands) stay out of the start-up
    // path of `--version`, `--help` and `config`.
    splitting: true,
    minify: false,
    sourcemap: "none",
    metafile: true,
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error("build failed");
  }

  // Every package the bundle still imports must be a declared dependency, and no bundled one may
  // still be imported (a second Solid runtime would load beside the built-in one).
  const code = (await Promise.all(result.outputs.map((output) => output.text()))).join("\n");
  const imported = new Set([...bareSpecifiers(code)].map(packageOf));
  const missing = [...imported].filter((name) => !(name in dependencies));
  if (missing.length > 0) throw new Error(`the bundle imports undeclared packages: ${missing.join(", ")}`);
  // No path of this machine may end up in the package.
  if (code.includes(ROOT)) throw new Error(`the bundle contains the build directory ${ROOT}`);

  await cp(join(PACKAGE, "assets"), join(staging, "assets"), { recursive: true });
  await cp(join(PACKAGE, "schema"), join(staging, "schema"), { recursive: true });
  for (const file of ["README.md", "CHANGELOG.md", "LICENSE", "NOTICE"]) {
    if (!(await Bun.file(join(ROOT, file)).exists())) throw new Error(`${file} is missing from the repository root`);
    await cp(join(ROOT, file), join(staging, file));
  }
  const bundled = bundledPackages(Object.keys(result.metafile?.inputs ?? {}));
  await writeFile(join(staging, NOTICES_FILE), await thirdPartyNotices(bundled));
  await cp(join(ROOT, "scripts", "pack-bin.js"), join(staging, "bin", "acp-tui.js"));
  await chmod(join(staging, "bin", "acp-tui.js"), 0o755);

  const staged = {
    name: manifest.name,
    version: manifest.version,
    description: "A full-screen terminal client for the Agent Client Protocol (ACP): one interface for Claude Code, Codex, OpenCode, Auggie and any other ACP agent",
    keywords: ["acp", "agent-client-protocol", "tui", "terminal", "cli", "claude-code", "codex", "opencode", "auggie", "coding-agent", "opentui"],
    homepage: "https://github.com/FasterPHP/acp-tui#readme",
    bugs: { url: "https://github.com/FasterPHP/acp-tui/issues" },
    repository: workspace.repository,
    license: manifest.license ?? workspace.license,
    type: "module",
    engines: workspace.engines,
    bin: { "acp-tui": "bin/acp-tui.js" },
    files: ["bin/", "dist/", "assets/", "schema/", "README.md", "CHANGELOG.md", "LICENSE", "NOTICE", NOTICES_FILE],
    dependencies,
  };
  await writeFile(join(staging, "package.json"), `${JSON.stringify(staged, null, 2)}\n`);

  if (!tarball) return { staging, tarball: null };
  const packed = Bun.spawnSync(["bun", "pm", "pack", "--destination", out], { cwd: staging, stdout: "pipe", stderr: "pipe" });
  if (packed.exitCode !== 0) throw new Error(`bun pm pack failed: ${packed.stderr.toString()}`);
  const file = join(out, `${manifest.name}-${manifest.version}.tgz`);
  return { staging, tarball: file };
}

if (import.meta.main) {
  pack().then(
    ({ staging, tarball }) => console.log(tarball ?? staging),
    (error: unknown) => {
      console.error(`pack: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    },
  );
}
