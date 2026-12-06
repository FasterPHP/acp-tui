// A temporary world for `setup paseo` tests: a home with XDG directories of its own (so the host's
// Paseo Desktop, `paseo` and bridge are never seen), a bin directory as the only `PATH` entry, stub
// programs that record being run, and a stub `paseo-acp-bridge` that runs fake-agent's `paseo`
// scenario (so no real bridge or daemon is ever started) and writes its process ID.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "../../../../..");
export const CLI = join(ROOT, "packages/acp-tui/src/cli.ts");
export const FAKE_AGENT = join(ROOT, "packages/fake-agent/src/main.ts");
export const BUN = process.execPath;

const quote = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

export interface PaseoWorld {
  readonly home: string;
  readonly bin: string;
  /** The configuration file (written by `file`). */
  readonly file: string;
  readonly dir: string;
  readonly env: Record<string, string>;
  /** The bridge stub's log (fake-agent `--log`) and its process ID file. */
  readonly bridgeLog: string;
  readonly pidFile: string;
  /** Writes `paseo-acp-bridge` into `dir` (default the bin directory) running fake-agent `paseo`
   *  with `args`; `hang` makes it a bridge that never answers. Returns its path. */
  bridge(args?: readonly string[], options?: { readonly hang?: boolean; readonly dir?: string }): string;
  /** Writes a stub program that only records that it ran. */
  stub(name: string): string;
  /** Whether any stub ran. */
  ran(): boolean;
  /** The methods the bridge stub was asked, in order. */
  methods(): string[];
  /** Whether the bridge stub's process is still alive. */
  bridgeAlive(): boolean;
  /** Writes the user's configuration file. */
  writeConfig(text: string): void;
}

export function paseoWorld(prefix = "acp-tui-paseo-"): PaseoWorld {
  const home = realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), prefix)));
  const bin = join(home, "bin");
  mkdirSync(bin);
  const config = join(home, "config");
  const dir = join(config, "acp-tui");
  const file = join(dir, "config.jsonc");
  const marker = join(home, "ran");
  const bridgeLog = join(home, "bridge.log");
  const pidFile = join(home, "bridge.pid");
  const env = {
    HOME: home,
    USERPROFILE: home,
    PATH: bin,
    XDG_CONFIG_HOME: config,
    XDG_STATE_HOME: join(home, "state"),
    XDG_DATA_HOME: join(home, "data"),
    XDG_DATA_DIRS: join(home, "no-data"),
    APPDATA: join(home, "AppData", "Roaming"),
  };
  return {
    home,
    bin,
    file,
    dir,
    env,
    bridgeLog,
    pidFile,
    bridge(args = [], options = {}) {
      const target = join(options.dir ?? bin, "paseo-acp-bridge");
      const run = options.hang ? "exec sleep 60" : `exec ${[BUN, FAKE_AGENT, "--scenario", "paseo", "--delay-scale", "0", "--log", bridgeLog, ...args].map(quote).join(" ")} "$@"`;
      writeFileSync(target, `#!/bin/sh\necho $$ > ${quote(pidFile)}\n${run}\n`);
      chmodSync(target, 0o755);
      return target;
    },
    stub(name) {
      const target = join(bin, name);
      writeFileSync(target, `#!/bin/sh\ntouch ${quote(marker)}\n`);
      chmodSync(target, 0o755);
      return target;
    },
    ran: () => existsSync(marker),
    methods: () =>
      existsSync(bridgeLog)
        ? readFileSync(bridgeLog, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((l) => (JSON.parse(l) as { method?: string }).method ?? "")
        : [],
    bridgeAlive() {
      if (!existsSync(pidFile)) return false;
      try {
        process.kill(Number(readFileSync(pidFile, "utf8").trim()), 0);
        return true;
      } catch {
        return false;
      }
    },
    writeConfig(text) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(config, 0o700);
      writeFileSync(file, text, { mode: 0o600 });
    },
  };
}
