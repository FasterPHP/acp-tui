#!/usr/bin/env bun
// The `acp-tui` command of the npm package (`bin/acp-tui.js`; `scripts/pack.ts` copies it there).
//
// The bundle carries its own Solid runtime (the client build) and its views already transformed,
// so nothing needs registering first, unlike a checkout, whose `bunfig.toml` preloads OpenTUI's
// Solid plugin. The bundle's `import.meta.main` is false when it is imported, so its `main` is
// called from here.
//
// Bun drops a `--` that directly follows the script, so `acp-tui -- <command>` arrives without
// it; the directory form `acp-tui . -- <command>` keeps it, and acp-tui says so when it refuses
// the word that arrives instead.
const { main } = await import("../dist/cli.js");
main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`acp-tui: unexpected error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  },
);
