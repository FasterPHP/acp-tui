#!/usr/bin/env bun
// The `acp-tui` command of the npm package (`bin/acp-tui.js`; `scripts/pack.ts` copies it there).
//
// Under Bun, `solid-js` resolves to its server build, which renders once and has no reactivity.
// The checkout's `bunfig.toml` preloads OpenTUI's Solid plugin, which redirects it to the client
// build; a package has no such preload, so this registers the same redirect (without the JSX
// transform, which the built bundle no longer needs, and so without loading Babel) before the
// bundle and its dependencies load. Hence the dynamic import of the bundle.
import { plugin } from "bun";

plugin({
  name: "acp-tui-solid-client",
  setup(build) {
    build.onLoad({ filter: /[/\\]node_modules[/\\]solid-js[/\\]dist[/\\]server\.js$/ }, async (args) => ({
      contents: await Bun.file(args.path.replace(/server\.js$/, "solid.js")).text(),
      loader: "js",
    }));
    build.onLoad({ filter: /[/\\]node_modules[/\\]solid-js[/\\]store[/\\]dist[/\\]server\.js$/ }, async (args) => ({
      contents: await Bun.file(args.path.replace(/server\.js$/, "store.js")).text(),
      loader: "js",
    }));
  },
});

const { main } = await import("../dist/cli.js");
main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`acp-tui: unexpected error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  },
);
