// Packs acp-tui as an npm package.
//
//   bun scripts/pack.ts [--out <directory>] [--no-tarball]
//
// `packages/acp-tui/src/cli.ts` is built with `Bun.build` (target `bun`, OpenTUI's Solid
// transform) into `<out>/acp-tui/dist/cli.js`. acp-tui's own code and the workspace's
// `acp-model` are bundled in; the packages in acp-tui's `dependencies` stay external and become
// the package's dependencies at the versions pinned in the workspace. `assets/` (the
// tree-sitter grammars) and `schema/` are copied beside `dist/`, so the bundle finds them through
// `src/package-dir.ts` exactly as the checkout does. Then `bun pm pack` in the staging directory
// writes the tarball into `<out>`.
//
// Why the dependencies stay external:
//   - `@opentui/core` loads its native library from the platform package installed beside it
//     (its own optional dependencies) and starts workers by path; bundling it breaks both.
//   - `@opentui/solid`, `@opentui/keymap` and `solid-js` must share one copy of the Solid
//     runtime with each other and with the bundled views.
//   - `@agentclientprotocol/sdk`, `marked`, `jsonc-parser` and `zod` could be bundled, but as
//     dependencies they stay visible, deduplicated and replaceable by a security update.
//
// `bin/acp-tui.js` (from `scripts/pack-bin.js`) redirects `solid-js` to its client build before it
// imports the bundle, as the checkout's `bunfig.toml` preload does (see that file).
import { cp, mkdir, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { builtinModules } from "node:module";
import { join, resolve } from "node:path";
import solidPlugin from "@opentui/solid/bun-plugin";

const ROOT = resolve(import.meta.dir, "..");
const PACKAGE = join(ROOT, "packages", "acp-tui");

interface Manifest {
  name: string;
  version: string;
  license?: string;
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

/** The external dependencies with their exact versions; anything not exact is refused. */
function externalDependencies(manifest: Manifest): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
    if (version.startsWith("workspace:")) continue; // bundled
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
    plugins: [solidPlugin],
    external,
    // No minifying: stack traces in crash reports stay readable.
    minify: false,
    sourcemap: "none",
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error("build failed");
  }

  // Every package the bundle still imports must be a declared dependency.
  const code = await readFile(join(staging, "dist", "cli.js"), "utf8");
  const missing = [...bareSpecifiers(code)].map(packageOf).filter((name) => !(name in dependencies));
  if (missing.length > 0) throw new Error(`the bundle imports undeclared packages: ${[...new Set(missing)].join(", ")}`);
  // No path of this machine may end up in the package.
  if (code.includes(ROOT)) throw new Error(`the bundle contains the build directory ${ROOT}`);

  await cp(join(PACKAGE, "assets"), join(staging, "assets"), { recursive: true });
  await cp(join(PACKAGE, "schema"), join(staging, "schema"), { recursive: true });
  for (const file of ["README.md", "CHANGELOG.md", "LICENSE", "NOTICE"]) {
    if (await Bun.file(join(ROOT, file)).exists()) await cp(join(ROOT, file), join(staging, file));
  }
  await cp(join(ROOT, "scripts", "pack-bin.js"), join(staging, "bin", "acp-tui.js"));
  await chmod(join(staging, "bin", "acp-tui.js"), 0o755);

  const staged = {
    name: manifest.name,
    version: manifest.version,
    description: "A full-screen terminal client for the Agent Client Protocol (ACP)",
    type: "module",
    license: manifest.license ?? workspace.license,
    repository: workspace.repository,
    engines: workspace.engines,
    bin: { "acp-tui": "bin/acp-tui.js" },
    files: ["bin/", "dist/", "assets/", "schema/", "README.md", "CHANGELOG.md", "LICENSE", "NOTICE"],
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
