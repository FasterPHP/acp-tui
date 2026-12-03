// The safe write of harness setup (spec tui-harness-setup "Setup writes safely", "Backup before
// setup changes a file", "Setup on Windows"; design D7 and D7a) and the shared createConfiguration.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commentedDefault } from "../../src/config/default-file.ts";
import { harnessChoice } from "../../src/config/harness-choice.ts";
import { planSetup, type SetupPlan } from "../../src/setup/edit.ts";
import { backupStamp, createConfiguration, setupTarget, undoCommand, writeSetup, type WriteRefusal, type Written } from "../../src/setup/write.ts";
import { WINDOWS } from "../windows.ts";

let dir: string;
beforeEach(() => {
  // The real path, as writeSetup names files by it (a runner's temporary path may not be canonical).
  dir = realpathSync(mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "acp-tui-setup-write-")));
  chmodSync(dir, 0o700);
});
afterEach(() => {
  chmodSync(dir, 0o700);
  rmSync(dir, { recursive: true, force: true });
});

const AT = new Date(2026, 11, 2, 15, 30, 12);
const now = () => AT;
const OLD = '{\n  "mouse": "off"\n}\n';
const mode = (path: string) => statSync(path).mode & 0o777;
const backups = (where: string) => readdirSync(where).filter((n) => n.endsWith(".bak")).sort();

/** The Windows writer check with the file in the profile and owned by the user. */
const windowsOptions = () => ({
  platform: "win32" as const,
  env: { USERPROFILE: dir, APPDATA: join(dir, "AppData", "Roaming") },
  ownerLookup: () => ({ currentUserSid: () => "S-1-5-21-1", ownerSid: () => "S-1-5-21-1", accountName: () => null }),
});

/** The writer check of the platform the tests run on (on Windows every file reports mode 0666, so
 *  the POSIX rule would refuse it). */
const hostOptions = () => (WINDOWS ? windowsOptions() : { platform: "linux" as const });

function planned(text: string, names: string[], platform: NodeJS.Platform = "linux"): string {
  const plan = planSetup(text, harnessChoice(names), platform) as SetupPlan;
  if (!plan.ok) throw new Error("refused");
  return plan.text;
}

function written(result: Written | WriteRefusal): Written {
  if (!result.ok) throw new Error(result.message);
  return result;
}

describe("Backup before setup changes a file", () => {
  // Skipped on Windows: mode bits.
  test.skipIf(WINDOWS)("Backup before a change", () => {
    const file = join(dir, "config.jsonc");
    writeFileSync(file, OLD, { mode: 0o600 });
    const text = planned(OLD, ["claude"]);
    const result = written(writeSetup(file, text, { now, platform: "linux" }));
    expect(result.backup).toBe(join(dir, "config.jsonc.20261202-153012.bak"));
    expect(readFileSync(result.backup, "utf8")).toBe(OLD);
    expect(mode(result.backup)).toBe(0o600);
    expect(readFileSync(file, "utf8")).toBe(text);
    expect(undoCommand(result.backup, file, "linux")).toBe(`mv ${result.backup} ${file}`);
    expect(undoCommand("C:\\Users\\me\\AppData\\Roaming\\acp-tui\\config.jsonc.20261202-153012.bak", "C:\\Users\\me\\AppData\\Roaming\\acp-tui\\config.jsonc", "win32")).toBe(
      "Move-Item -Force C:\\Users\\me\\AppData\\Roaming\\acp-tui\\config.jsonc.20261202-153012.bak C:\\Users\\me\\AppData\\Roaming\\acp-tui\\config.jsonc",
    );
    expect(undoCommand("/home/a b/x.bak", "/home/a b/x", "linux")).toBe("mv '/home/a b/x.bak' '/home/a b/x'");
  });

  test("an earlier backup of the same second is never overwritten", () => {
    const file = join(dir, "config.jsonc");
    writeFileSync(file, OLD, { mode: 0o600 });
    const first = written(writeSetup(file, planned(OLD, ["claude"]), { ...hostOptions(), now }));
    const second = written(writeSetup(file, planned(readFileSync(file, "utf8"), ["opencode"]), { ...hostOptions(), now }));
    expect(first.backup).toBe(join(dir, "config.jsonc.20261202-153012.bak"));
    expect(second.backup).toBe(join(dir, "config.jsonc.20261202-153012-2.bak"));
    expect(readFileSync(first.backup, "utf8")).toBe(OLD);
    expect(readFileSync(second.backup, "utf8")).toContain('"claude"');
  });

  test("the backup holds the previous bytes unchanged, byte order mark and CRLF included", () => {
    const file = join(dir, "config.jsonc");
    const old = `\uFEFF${OLD.replace(/\n/g, "\r\n")}`;
    writeFileSync(file, old, { mode: 0o600 });
    const result = written(writeSetup(file, planned(old, ["claude"]), { ...hostOptions(), now }));
    expect(readFileSync(result.backup)).toEqual(readFileSync(join(dir, "config.jsonc.20261202-153012.bak")));
    expect(readFileSync(result.backup)).toEqual(Buffer.from(old, "utf8"));
  });

  test("No backup for a new file or no change", () => {
    const env = { XDG_CONFIG_HOME: join(dir, "xdg"), HOME: dir };
    const outcome = createConfiguration(env, harnessChoice(["claude"]));
    expect(outcome.created).toBe(true);
    const where = dirname(outcome.file);
    expect(backups(where)).toEqual([]);
    // The file it created already has claude and its default: nothing to change, so nothing is
    // written and no backup made.
    const plan = planSetup(readFileSync(outcome.file, "utf8"), harnessChoice(["claude"])) as SetupPlan;
    expect(plan.changes).toEqual([]);
    expect(backups(where)).toEqual([]);
  });

  // Skipped on Windows: mode bits.
  test.skipIf(WINDOWS)("Backup cannot be written", () => {
    const file = join(dir, "config.jsonc");
    writeFileSync(file, OLD, { mode: 0o600 });
    chmodSync(dir, 0o500);
    const result = writeSetup(file, planned(OLD, ["claude"]), { now, platform: "linux" });
    chmodSync(dir, 0o700);
    expect(result.ok).toBe(false);
    expect((result as WriteRefusal).message).toContain("the backup of");
    expect((result as WriteRefusal).message).toContain("EACCES");
    expect((result as WriteRefusal).message).toContain("nothing was changed");
    expect(readFileSync(file, "utf8")).toBe(OLD);
    expect(readdirSync(dir)).toEqual(["config.jsonc"]);
  });

  test("backupStamp is local time, YYYYMMDD-HHMMSS", () => {
    expect(backupStamp(new Date(2026, 0, 5, 7, 8, 9))).toBe("20260105-070809");
  });
});

describe("Setup writes safely", () => {
  // Skipped on Windows: symbolic links need a privilege there.
  test.skipIf(WINDOWS)("Symbolic link kept", () => {
    const dotfiles = join(dir, "dotfiles");
    const config = join(dir, "config");
    mkdirSync(dotfiles, { mode: 0o700 });
    mkdirSync(config, { mode: 0o700 });
    const target = join(dotfiles, "acp-tui.jsonc");
    writeFileSync(target, OLD, { mode: 0o600 });
    const link = join(config, "config.jsonc");
    symlinkSync(target, link);
    const result = written(writeSetup(link, planned(OLD, ["claude"]), { now, platform: "linux" }));
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(result.target).toBe(target);
    expect(readFileSync(target, "utf8")).toContain('"claude": {');
    expect(result.backup).toBe(join(dotfiles, "acp-tui.jsonc.20261202-153012.bak"));
    expect(readdirSync(config)).toEqual(["config.jsonc"]);
  });

  // Skipped on Windows: mode bits.
  test.skipIf(WINDOWS)("Refused file", () => {
    const file = join(dir, "config.jsonc");
    writeFileSync(file, OLD);
    chmodSync(file, 0o666);
    const result = writeSetup(file, planned(OLD, ["claude"]), { now, platform: "linux" });
    expect(result.ok).toBe(false);
    expect((result as WriteRefusal).message).toContain("writable by other users");
    expect(readFileSync(file, "utf8")).toBe(OLD);
    expect(backups(dir)).toEqual([]);
  });

  // Skipped on Windows: mode bits.
  test.skipIf(WINDOWS)("the file's mode is kept: 0600, and 0640", () => {
    for (const bits of [0o600, 0o640]) {
      const file = join(dir, `config-${bits.toString(8)}.jsonc`);
      writeFileSync(file, OLD);
      chmodSync(file, bits);
      const result = written(writeSetup(file, planned(OLD, ["claude"]), { now, platform: "linux" }));
      expect(mode(file)).toBe(bits);
      expect(mode(result.backup)).toBe(bits);
    }
    expect(readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  test("a directory at the path is refused", () => {
    const path = join(dir, "config.jsonc");
    mkdirSync(path);
    const result = writeSetup(path, "{}", { now, platform: "linux" });
    expect(result).toEqual({ ok: false, message: `${path} is not a regular file` });
    expect(setupTarget(join(dir, "missing.jsonc")).ok).toBe(false);
  });

  test("a file changed since it was read is not written", () => {
    const file = join(dir, "config.jsonc");
    writeFileSync(file, OLD, { mode: 0o600 });
    const result = writeSetup(file, planned(OLD, ["claude"]), { ...hostOptions(), now, expected: "{}" });
    expect(result.ok).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(OLD);
    expect(backups(dir)).toEqual([]);
  });

  test("a failed rename leaves the file and no temporary file, and names the backup", () => {
    const file = join(dir, "config.jsonc");
    writeFileSync(file, OLD, { mode: 0o600 });
    const fail = () => {
      throw Object.assign(new Error("no"), { code: "EIO" });
    };
    const result = writeSetup(file, planned(OLD, ["claude"]), { ...hostOptions(), now, rename: fail });
    expect(result.ok).toBe(false);
    expect((result as WriteRefusal).message).toContain("config.jsonc.20261202-153012.bak");
    expect(readFileSync(file, "utf8")).toBe(OLD);
    expect(readdirSync(dir).sort()).toEqual(["config.jsonc", "config.jsonc.20261202-153012.bak"]);
  });
});

describe("createConfiguration", () => {
  // Skipped on Windows: mode bits.
  test.skipIf(WINDOWS)("creates the commented default with the choice, owner-only, and keeps anything already there", () => {
    const env = { XDG_CONFIG_HOME: join(dir, "xdg"), HOME: dir };
    const choice = harnessChoice(["claude", "codex"]);
    const outcome = createConfiguration(env, choice, "linux");
    expect(outcome).toEqual({ created: true, file: join(dir, "xdg", "acp-tui", "config.jsonc") });
    expect(readFileSync(outcome.file, "utf8")).toBe(commentedDefault("linux", choice, "setup"));
    expect(mode(outcome.file)).toBe(0o600);
    expect(mode(join(dir, "xdg", "acp-tui"))).toBe(0o700);
    writeFileSync(outcome.file, "{}");
    expect(createConfiguration(env, undefined, "linux")).toEqual({ created: false, file: outcome.file });
    expect(readFileSync(outcome.file, "utf8")).toBe("{}");
  });
});

describe("Setup on Windows", () => {
  test("the file's line endings are kept", () => {
    const file = join(dir, "config.jsonc");
    const old = commentedDefault("win32").replace(/\n/g, "\r\n");
    writeFileSync(file, old, { mode: 0o600 });
    written(writeSetup(file, planned(old, ["claude"], "win32"), { ...windowsOptions(), now }));
    const text = readFileSync(file, "utf8");
    expect(text.replace(/\r\n/g, "")).not.toContain("\n");
    expect(text).toContain('"claude": {');
  });

  test("the rename is retried while another process holds the file", () => {
    const file = join(dir, "config.jsonc");
    writeFileSync(file, OLD, { mode: 0o600 });
    let attempts = 0;
    const waits: number[] = [];
    const rename = (from: string, to: string) => {
      attempts++;
      if (attempts <= 2) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      renameSync(from, to);
    };
    const text = planned(OLD, ["claude"], "win32");
    written(writeSetup(file, text, { ...windowsOptions(), now, rename, sleep: (ms) => waits.push(ms) }));
    expect(attempts).toBe(3);
    expect(waits).toEqual([50, 50]);
    expect(readFileSync(file, "utf8")).toBe(text);
  });

  test("a file owned by another account is refused", () => {
    const file = join(dir, "config.jsonc");
    writeFileSync(file, OLD, { mode: 0o600 });
    const options = { ...windowsOptions(), ownerLookup: () => ({ currentUserSid: () => "S-1-5-21-1", ownerSid: () => "S-1-5-21-2", accountName: () => "PC\\other" }) };
    const result = writeSetup(file, planned(OLD, ["claude"], "win32"), { ...options, now });
    expect(result.ok).toBe(false);
    expect((result as WriteRefusal).message).toContain("owned by PC\\other");
    expect(readFileSync(file, "utf8")).toBe(OLD);
  });
});
