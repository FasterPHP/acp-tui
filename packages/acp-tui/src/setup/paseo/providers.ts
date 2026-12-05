// The Paseo provider of each harness (setup-paseo-and-npm, design D7; spec tui-paseo-setup "Provider
// of each harness"). For each `agent_servers` entry, in order:
//
// 1. the entry's own `paseo_provider`, kept as it is even when the daemon does not list it (a custom
//    provider is the user's business);
// 2. a commented-out `// "paseo_provider": "<id>"` line in the entry (edit.ts `commentedKeys`), when
//    the daemon lists that provider or gave no list;
// 3. with the daemon answering, the built-in map's provider when the daemon lists it, else a listed
//    provider whose ID is the entry's name, else the one listed, available provider whose ID starts
//    with the entry's name and a hyphen (`auggie` and `auggie-acp`; two such providers give none);
// 4. without the daemon, the built-in map's provider.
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
    else if (commented !== null && (listed === null || listed.some((p) => p.id === commented))) [provider, source] = [commented, "comment"];
    else if (listed !== null) {
      const prefixed = listed.filter((p) => p.id.startsWith(`${entry.name}-`) && providerAvailable(p));
      if (mapped !== null && listed.some((p) => p.id === mapped)) [provider, source] = [mapped, "map"];
      else if (listed.some((p) => p.id === entry.name)) [provider, source] = [entry.name, "name"];
      else if (prefixed.length === 1) [provider, source] = [prefixed[0]!.id, "prefix"];
      else [provider, source] = [null, null];
    } else if (mapped !== null) [provider, source] = [mapped, "map"];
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
