// Writing the user's configuration file for harness setup (spec tui-harness-setup "Setup writes
// safely", "Backup before setup changes a file" and "Setup on Windows"; design D7 and D7a).
//
// - A new file is created as install-cli always has (`createConfiguration`): an exclusive create
//   (nothing already at the path is replaced, not even a dangling link), the directory 0700 and
//   the file 0600, since an entry's `env` may hold a key.
// - An existing file is replaced through its real path, so a dotfiles symbolic link stays a link
//   and its target changes. Refused, with nothing written: a path that is not a regular file or a
//   link to one, and a file whose harnesses acp-tui would refuse (writers.ts). Before the
//   replacement its current bytes are copied, unchanged, to `<target>.<YYYYMMDD-HHMMSS>.bak` beside
//   the target (local time; `-2`, `-3` and so on when that name is taken), created exclusively with
//   the target's mode; when that fails nothing is changed. Then the new text goes to a temporary
//   file in the same directory with the target's mode, renamed over the target with `renameOver`,
//   which retries on Windows while another process briefly holds the file. Backups are never
//   deleted.
//
// Nothing here loads OpenTUI or Solid.
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ownClaudeAdapter } from "./detect.ts";
import { commentedDefault } from "../config/default-file.ts";
import type { HarnessChoice } from "../config/harness-choice.ts";
import { userConfigFile } from "../config/sources.ts";
import { writersProblem, type WriterCheckOptions } from "../config/writers.ts";
import type { Env, Platform } from "../platform/paths.ts";
import { renameOver, type RenameOptions } from "../platform/replace-file.ts";
import { posixWord, powershellWord } from "../platform/shell-quote.ts";

export type ConfigOutcome = { created: true; file: string } | { created: false; file: string };

function lstatOrNull(path: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/**
 * Creates the user's configuration file with the commented default (with `choice` in effect when
 * given) unless something is already at its path. The directories it makes are owner-only (0700)
 * and so is the file (0600), as for acp-tui's session index: an agent entry's `env` may hold a
 * key, and acp-tui refuses the file's agents when it or its directory is writable by group or
 * others.
 */
export function createConfiguration(env: Env, choice?: HarnessChoice, platform: Platform = process.platform): ConfigOutcome {
  const file = userConfigFile(env, platform);
  if (lstatOrNull(file)) return { created: false, file };
  const dir = dirname(file);
  if (!lstatOrNull(dir)) {
    mkdirSync(dirname(dir), { recursive: true });
    mkdirSync(dir, { mode: 0o700 });
  }
  try {
    // "wx": create only, failing on anything already there (a file, a directory, or a symlink,
    // dangling or not), so a configuration that appears in the meantime is not replaced either.
    writeFileSync(file, commentedDefault(platform, choice, ownClaudeAdapter({ env, platform })), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return { created: false, file };
    throw error;
  }
  return { created: true, file };
}

/** The existing file setup changes: the real path behind a link, and its mode. */
export interface SetupTarget {
  readonly ok: true;
  /** The path the user's file is read from (a link stays at this path). */
  readonly path: string;
  /** What is written: the real path. */
  readonly target: string;
  /** The target's permission bits. */
  readonly mode: number;
}

/** Why the file is not written. */
export interface WriteRefusal {
  readonly ok: false;
  readonly message: string;
}

export interface TargetOptions extends WriterCheckOptions {}

const messageOf = (error: unknown): string => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code ?? (error instanceof Error ? error.message : String(error));
};

/**
 * The file at `path` as setup may change it, or why not: it must be a regular file or a link to
 * one, and one whose harnesses acp-tui reads (the writer check on `path`, as the loader makes it).
 */
export function setupTarget(path: string, options: TargetOptions = {}): SetupTarget | WriteRefusal {
  let target: string;
  try {
    target = realpathSync(path);
  } catch (error) {
    return { ok: false, message: `${path} cannot be read (${messageOf(error)})` };
  }
  const stat = statSync(target);
  if (!stat.isFile()) return { ok: false, message: `${path} is not a regular file${target === path ? "" : ` (it leads to ${target})`}` };
  const problem = writersProblem(path, options);
  if (problem !== null) return { ok: false, message: `${problem}, so acp-tui does not read harnesses from it: fix that first` };
  return { ok: true, path, target, mode: stat.mode & 0o777 };
}

/** `YYYYMMDD-HHMMSS` in local time. */
export function backupStamp(date: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

export interface WriteOptions extends TargetOptions, Pick<RenameOptions, "rename" | "sleep"> {
  /** The clock for the backup's name; default the current time. */
  readonly now?: () => Date;
  /** The text setup read and planned from: when the file no longer holds it, nothing is written. */
  readonly expected?: string;
  /** The process ID in the temporary file's name; default `process.pid`. */
  readonly pid?: number;
}

export interface Written {
  readonly ok: true;
  /** The file written: the real path. */
  readonly target: string;
  /** The backup of its previous bytes. */
  readonly backup: string;
}

/** Copies `bytes` to a new backup beside `target`, created exclusively with `mode`; its path. */
function writeBackup(target: string, bytes: Buffer, mode: number, now: Date): string {
  const base = `${target}.${backupStamp(now)}`;
  for (let n = 1; ; n++) {
    const path = n === 1 ? `${base}.bak` : `${base}-${n}.bak`;
    let fd: number;
    try {
      fd = openSync(path, "wx", mode);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    try {
      writeSync(fd, bytes);
    } finally {
      closeSync(fd);
    }
    // The umask may have taken bits from the mode `open` was given.
    chmodSync(path, mode);
    return path;
  }
}

/**
 * Replaces the existing configuration file at `path` with `text`: through its real path, after a
 * backup of its current bytes, by a temporary file with its mode renamed over it. Returns the
 * target and the backup, or why nothing was written. A caller with nothing to change does not
 * call this, so no backup is made then.
 */
export function writeSetup(path: string, text: string, options: WriteOptions = {}): Written | WriteRefusal {
  const checked = setupTarget(path, options);
  if (!checked.ok) return checked;
  const { target, mode } = checked;
  let bytes: Buffer;
  try {
    bytes = readFileSync(target);
  } catch (error) {
    return { ok: false, message: `${target} cannot be read (${messageOf(error)})` };
  }
  if (options.expected !== undefined && bytes.toString("utf8") !== options.expected) return { ok: false, message: `${path} changed while setup was running; run setup again` };

  let backup: string;
  try {
    backup = writeBackup(target, bytes, mode, (options.now ?? (() => new Date()))());
  } catch (error) {
    return { ok: false, message: `the backup of ${target} could not be written in ${dirname(target)} (${messageOf(error)}), so nothing was changed` };
  }

  const temporary = join(dirname(target), `.${basename(target)}.${options.pid ?? process.pid}.tmp`);
  try {
    writeFileSync(temporary, text, { mode });
    chmodSync(temporary, mode);
    renameOver(temporary, target, { ...(options.rename ? { rename: options.rename } : {}), ...(options.sleep ? { sleep: options.sleep } : {}), ...(options.platform ? { platform: options.platform } : {}) });
  } catch (error) {
    rmSync(temporary, { force: true });
    return { ok: false, message: `${target} could not be written (${messageOf(error)}); it is unchanged, and its backup is ${backup}` };
  }
  return { ok: true, target, backup };
}

/** The command that undoes a change by putting the backup back (design D7a): `mv` on Linux and
 *  macOS, PowerShell's `Move-Item -Force` on Windows. */
export function undoCommand(backup: string, target: string, platform: Platform = process.platform): string {
  if (platform === "win32") return `Move-Item -Force ${powershellWord(backup)} ${powershellWord(target)}`;
  return `mv ${posixWord(backup)} ${posixWord(target)}`;
}
