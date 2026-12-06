// Publishing by the maintainer (spec tui-package "Publishing by the maintainer", scenario "No token
// in the repository"): no npm token in any file git tracks, and the publishing workflow runs only
// when started by hand, through npm's trusted publishing (the OIDC permission).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../../..");
const WORKFLOW = join(ROOT, ".github", "workflows", "publish.yml");

// Built by concatenation, so this file does not match itself.
const NEEDLES = ["NPM" + "_TOKEN", "_auth" + "Token", "NODE_AUTH" + "_TOKEN:", "npm" + "_[A-Za-z0-9]{36}"];

/** The files git tracks (and those added but not yet committed), as paths from the root. */
function trackedFiles(): string[] {
  const result = Bun.spawnSync(["git", "-C", ROOT, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().split("\0").filter((f) => f !== "");
}

describe("Publishing by the maintainer (tui-package)", () => {
  test("No token in the repository: no file git tracks holds an npm token or its variable", () => {
    const files = trackedFiles();
    expect(files).toContain(".github/workflows/publish.yml");
    const found: string[] = [];
    for (const file of files) {
      if (/\.(wasm|png|jpg|gif|ico)$/.test(file)) continue;
      let text: string;
      try {
        text = readFileSync(join(ROOT, file), "utf8");
      } catch {
        continue; // deleted in the work tree
      }
      for (const needle of NEEDLES) if (new RegExp(needle).test(text)) found.push(`${file}: ${needle}`);
    }
    expect(found).toEqual([]);
  });

  test("No token in the repository: the publishing workflow has only the manual trigger and the OIDC permission, and publishes the packed tarball with provenance", () => {
    const text = readFileSync(WORKFLOW, "utf8").replace(/\r\n/g, "\n");
    const lines = text.split(/\r?\n/).filter((l) => !l.trimStart().startsWith("#"));
    const on = lines.findIndex((l) => /^on:\s*$/.test(l));
    expect(on).toBeGreaterThanOrEqual(0);
    // The trigger block: every indented key under `on:` up to the next top-level key.
    const triggers: string[] = [];
    for (let i = on + 1; i < lines.length && !/^\S/.test(lines[i]!); i++) {
      const key = lines[i]!.match(/^ {2}([\w-]+):/)?.[1];
      if (key) triggers.push(key);
    }
    expect(triggers).toEqual(["workflow_dispatch"]);
    expect(text).toMatch(/^permissions:\n {2}id-token: write\n {2}contents: read\n/m);
    expect(text).not.toMatch(/\$\{\{\s*secrets\./);
    expect(text).toContain("bun install --frozen-lockfile");
    expect(text).toContain("bun run --silent pack");
    expect(text).toMatch(/npm publish --provenance --access public "\$\{\{ steps\.pack\.outputs\.tarball \}\}"/);
  });
});
