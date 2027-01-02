// Notices shown at most once a day, whatever the number of starts: `notices.json` in acp-tui's state
// directory holds, per notice, the local day it was last shown. The file is not trusted and never in
// the way: unreadable, it reads as empty; unwritable, the notice is only shown again.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stateDirectory } from "../platform/paths.ts";

const FILE = "notices.json";

export interface DailyNoticeOptions {
  /** Default: `notices.json` in acp-tui's state directory. */
  readonly file?: string;
  readonly now?: () => number;
}

/** The local calendar day, `2027-01-02`. */
function dayOf(time: number): string {
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function read(file: string): Record<string, string> {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return {};
  }
}

/** Whether `notice` has not been shown today; true records it as shown. */
export function firstToday(notice: string, options: DailyNoticeOptions = {}): boolean {
  const file = options.file ?? join(stateDirectory(), FILE);
  const today = dayOf((options.now ?? Date.now)());
  const shown = read(file);
  if (shown[notice] === today) return false;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, `${JSON.stringify({ ...shown, [notice]: today })}\n`, { mode: 0o600 });
  } catch {
    // Not recorded: shown again at the next start.
  }
  return true;
}
