// The Paseo provider of each harness (setup-paseo-and-npm, design D7; spec tui-paseo-setup "Provider
// of each harness"). For each `agent_servers` entry, in order:
//
// 1. the entry's own `paseo_provider`, kept as it is even when the daemon does not list it (a custom
//    provider is the user's business);
// 2. with the daemon answering, the first of these candidates that the daemon lists as available: a
//    commented-out `// "paseo_provider": "<id>"` line in the entry (edit.ts `commentedKeys`), the
//    built-in map's provider, the entry's own name, the one available provider whose ID starts with
//    the entry's name and a hyphen (`auggie` and `auggie-acp`; two such providers give none). A
//    candidate listed as unavailable never blocks a later one that is available (`claude` listed as
//    unavailable, `claude-acp` available: `claude-acp`). With none available, the first listed
//    candidate, marked unavailable, else none;
// 3. without the daemon, the commented line's provider, else the built-in map's.
//
// The map holds only Paseo's built-in provider IDs (checked against a scratch daemon of the bridge's
// pinned Paseo version, 0.18.1): Auggie, Cursor, Goose and Qwen have none. A provider the daemon
// lists as unavailable is marked so.
//
// What the question offers (`offer`): a harness whose provider is available (or any provider, when
// the daemon gave no list) is a row to choose; one that has no provider, or whose built-in or named
// provider the daemon lists as unavailable, is listed as unavailable only. An entry that already
// names its own `paseo_provider` stays a row to choose even when the daemon lists that provider as
// unavailable or not at all, so it can be set back to `direct only`.
//
// Nothing here loads OpenTUI or Solid.
import { providerAvailable, type DaemonProvider } from "./check.ts";

/** acp-tui's example harness names and Paseo's built-in provider for each. */
export const PASEO_PROVIDER_MAP: Readonly<Record<string, string>> = {
  claude: "claude",
  codex: "codex",
  opencode: "opencode",
  copilot: "copilot",
  pi: "pi",
  agy: "antigravity",
};

/** An entry as the provider rules read it. */
export interface ProviderEntry {
  readonly name: string;
  /** The entry's own `paseo_provider`, when it is a non-empty string. */
  readonly paseoProvider?: string | null;
  /** The provider of a commented-out `paseo_provider` line in the entry, when it has one. */
  readonly commentedProvider?: string | null;
}

/** The provider offered for one entry. */
export interface HarnessProvider {
  readonly name: string;
  /** The provider's ID; null when the entry has none. */
  readonly provider: string | null;
  /** Where it came from: the entry, a commented line in it, the built-in map, a listed provider of
   *  the entry's name, the one listed provider whose ID starts with the entry's name and a hyphen. */
  readonly source: "entry" | "comment" | "map" | "name" | "prefix" | null;
  /** The provider's label from the daemon, when it listed it. */
  readonly label: string | null;
  /** The daemon lists it as unavailable. */
  readonly unavailable: boolean;
  /** What `setup paseo` offers: `available` a row to choose; `unavailable-in-paseo` a row to choose
   *  for an entry with its own `paseo_provider` that the daemon lists as unavailable or not at all;
   *  `none` a row listed only (no provider, or one the daemon lists as unavailable). */
  readonly offer: "available" | "unavailable-in-paseo" | "none";
}

/**
 * The provider of each entry, in the entries' order. `listed` is the daemon's providers when it
 * answered, else null.
 */
export function harnessProviders(entries: readonly ProviderEntry[], listed: readonly DaemonProvider[] | null): HarnessProvider[] {
  return entries.map((entry) => {
    const own = typeof entry.paseoProvider === "string" && entry.paseoProvider !== "" ? entry.paseoProvider : null;
    const mapped = Object.hasOwn(PASEO_PROVIDER_MAP, entry.name) ? PASEO_PROVIDER_MAP[entry.name]! : null;
    const commented = typeof entry.commentedProvider === "string" && entry.commentedProvider !== "" ? entry.commentedProvider : null;
    let provider: string | null;
    let source: HarnessProvider["source"];
    if (own !== null) [provider, source] = [own, "entry"];
    else if (listed !== null) {
      // The candidates in order; the first the daemon lists as available wins, so a listed but
      // unavailable one never blocks a later one that is available.
      const prefixed = listed.filter((p) => p.id.startsWith(`${entry.name}-`) && providerAvailable(p));
      const candidates: [string, NonNullable<HarnessProvider["source"]>][] = [];
      if (commented !== null) candidates.push([commented, "comment"]);
      if (mapped !== null) candidates.push([mapped, "map"]);
      candidates.push([entry.name, "name"]);
      if (prefixed.length === 1) candidates.push([prefixed[0]!.id, "prefix"]);
      const status = (id: string) => listed.find((p) => p.id === id);
      const available = candidates.find(([id]) => {
        const known = status(id);
        return known !== undefined && providerAvailable(known);
      });
      // None available: the first one listed (unavailable), so the row can say so, else none.
      const chosen = available ?? candidates.find(([id]) => status(id) !== undefined);
      [provider, source] = chosen ?? [null, null];
    } else if (commented !== null) [provider, source] = [commented, "comment"];
    else if (mapped !== null) [provider, source] = [mapped, "map"];
    else [provider, source] = [null, null];
    const known = provider === null ? undefined : listed?.find((p) => p.id === provider);
    const unavailable = known !== undefined && !providerAvailable(known);
    let offer: HarnessProvider["offer"];
    if (provider === null) offer = "none";
    else if (source === "entry") offer = listed !== null && (known === undefined || unavailable) ? "unavailable-in-paseo" : "available";
    else offer = unavailable ? "none" : "available";
    return { name: entry.name, provider, source, label: known?.label ?? null, unavailable, offer };
  });
}
