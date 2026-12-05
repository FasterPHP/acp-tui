// The Paseo provider of each harness (setup-paseo-and-npm, task 5.1; spec tui-paseo-setup "Provider
// of each harness").
import { describe, expect, test } from "bun:test";
import { harnessProviders, PASEO_PROVIDER_MAP } from "../../../src/setup/paseo/providers.ts";

const names = (...list: string[]) => list.map((name) => ({ name }));
const ready = (...ids: string[]) => ids.map((id) => ({ id, label: id, status: "ready" }));

describe("harnessProviders", () => {
  test("the built-in map holds only Paseo's built-in IDs: claude, codex, opencode, copilot, pi, and agy as antigravity; none for auggie, cursor, goose or qwen", () => {
    expect(PASEO_PROVIDER_MAP).toEqual({ claude: "claude", codex: "codex", opencode: "opencode", copilot: "copilot", pi: "pi", agy: "antigravity" });
    const offered = harnessProviders(names("auggie", "cursor", "goose", "qwen"), null);
    expect(offered.map((p) => p.provider)).toEqual([null, null, null, null]);
  });

  test("Antigravity's provider name: with the daemon not answering, the agy row offers antigravity", () => {
    expect(harnessProviders(names("agy"), null)).toEqual([{ name: "agy", provider: "antigravity", source: "map", label: null, unavailable: false, offer: "available" }]);
  });

  test("No provider for Auggie: the daemon lists only claude, so only claude has one", () => {
    const offered = harnessProviders(names("auggie", "claude"), [{ id: "claude", label: "Claude", status: "ready" }]);
    expect(offered.map((p) => [p.name, p.provider, p.label])).toEqual([["auggie", null, null], ["claude", "claude", "Claude"]]);
  });

  test("Own provider kept: an entry's paseo_provider claude-alt is offered even when the daemon does not list it", () => {
    const offered = harnessProviders([{ name: "claude", paseoProvider: "claude-alt" }], ready("claude"));
    expect(offered[0]).toMatchObject({ provider: "claude-alt", source: "entry" });
  });

  test("with the daemon answering: a mapped provider it does not list is not offered; a listed provider named like the entry is", () => {
    const offered = harnessProviders(names("codex", "muse"), ready("claude", "muse"));
    expect(offered.map((p) => [p.name, p.provider, p.source])).toEqual([["codex", null, null], ["muse", "muse", "name"]]);
  });

  test("a provider the daemon lists as unavailable or in error is marked; one still loading is not", () => {
    const offered = harnessProviders(names("claude", "codex", "pi"), [
      { id: "claude", label: "Claude", status: "unavailable" },
      { id: "codex", label: "Codex", status: "error" },
      { id: "pi", label: "Pi", status: "loading" },
    ]);
    expect(offered.map((p) => p.unavailable)).toEqual([true, true, false]);
    expect(offered.map((p) => p.offer)).toEqual(["none", "none", "available"]);
  });

  test("Paseo entry with an unavailable provider stays selectable: its own paseo_provider unavailable or not listed is offered as unavailable in Paseo; without a list it is available", () => {
    const listed = [{ id: "claude", label: "Claude", status: "unavailable" }, ...ready("codex")];
    const offered = harnessProviders([{ name: "claude", paseoProvider: "claude" }, { name: "x", paseoProvider: "gone" }, { name: "codex", paseoProvider: "codex" }, { name: "auggie" }], listed);
    expect(offered.map((p) => [p.name, p.offer])).toEqual([["claude", "unavailable-in-paseo"], ["x", "unavailable-in-paseo"], ["codex", "available"], ["auggie", "none"]]);
    expect(harnessProviders([{ name: "x", paseoProvider: "gone" }], null)[0]!.offer).toBe("available");
  });

  test("Provider matched by name: with no map entry and no provider named auggie, the one available provider auggie-acp is auggie's, by prefix", () => {
    const offered = harnessProviders(names("auggie"), [{ id: "auggie-acp", label: "Auggie", status: "ready" }, ...ready("claude")]);
    expect(offered[0]).toEqual({ name: "auggie", provider: "auggie-acp", source: "prefix", label: "Auggie", unavailable: false, offer: "available" });
    // Not without the daemon's list, and not from an unavailable provider.
    expect(harnessProviders(names("auggie"), null)[0]!.provider).toBeNull();
    expect(harnessProviders(names("auggie"), [{ id: "auggie-acp", label: "Auggie", status: "unavailable" }])[0]!.provider).toBeNull();
    // A provider that only contains the name, or starts with it without the hyphen, is not matched.
    expect(harnessProviders(names("auggie"), ready("my-auggie", "auggiex"))[0]!.provider).toBeNull();
  });

  test("Two prefix matches give none: auggie-acp and auggie-beta both listed and available, so auggie has no provider", () => {
    expect(harnessProviders(names("auggie"), ready("auggie-acp", "auggie-beta"))[0]).toMatchObject({ provider: null, source: null, offer: "none" });
    // An unavailable second one does not count.
    expect(harnessProviders(names("auggie"), [...ready("auggie-acp"), { id: "auggie-beta", label: "B", status: "unavailable" }])[0]).toMatchObject({ provider: "auggie-acp", source: "prefix" });
  });

  test("Map wins over prefix: claude with claude and claude-acp listed keeps claude; a provider named like the entry also wins", () => {
    expect(harnessProviders(names("claude"), ready("claude", "claude-acp"))[0]).toMatchObject({ provider: "claude", source: "map" });
    expect(harnessProviders(names("muse"), ready("muse", "muse-acp"))[0]).toMatchObject({ provider: "muse", source: "name" });
  });

  test("Commented provider line: used after the entry's own and before the map; with the daemon's list only when listed, else the next rule", () => {
    const listed = ready("auggie-acp", "claude", "claude-alt");
    expect(harnessProviders([{ name: "auggie", commentedProvider: "auggie-acp" }], listed)[0]).toMatchObject({ provider: "auggie-acp", source: "comment", offer: "available" });
    expect(harnessProviders([{ name: "claude", commentedProvider: "claude-alt" }], listed)[0]).toMatchObject({ provider: "claude-alt", source: "comment" });
    expect(harnessProviders([{ name: "claude", paseoProvider: "claude", commentedProvider: "claude-alt" }], listed)[0]).toMatchObject({ provider: "claude", source: "entry" });
    expect(harnessProviders([{ name: "claude", commentedProvider: "gone" }], listed)[0]).toMatchObject({ provider: "claude", source: "map" });
    expect(harnessProviders([{ name: "auggie", commentedProvider: "gone" }], null)[0]).toMatchObject({ provider: "gone", source: "comment", offer: "available" });
    expect(harnessProviders([{ name: "auggie", commentedProvider: "auggie-acp" }], [{ id: "auggie-acp", label: "A", status: "unavailable" }])[0]).toMatchObject({ provider: "auggie-acp", offer: "none" });
  });

  test("Unavailable map provider does not block prefix: with a daemon listing claude unavailable and claude-acp available, the claude row offers claude-acp, auggie its commented auggie-acp, opencode none", () => {
    const listed = [
      { id: "claude", label: "Claude", status: "unavailable" },
      { id: "codex", label: "Codex", status: "unavailable" },
      { id: "opencode", label: "OpenCode", status: "unavailable" },
      { id: "pi", label: "Pi", status: "unavailable" },
      { id: "muse", label: "Muse", status: "unavailable" },
      { id: "auggie-acp", label: "Auggie (ACP)", status: "ready" },
      { id: "claude-acp", label: "Claude (ACP)", status: "ready" },
    ];
    const offered = harnessProviders([{ name: "auggie", commentedProvider: "auggie-acp" }, { name: "claude" }, { name: "opencode" }], listed);
    expect(offered.map((p) => [p.name, p.provider, p.source, p.offer])).toEqual([
      ["auggie", "auggie-acp", "comment", "available"],
      ["claude", "claude-acp", "prefix", "available"],
      ["opencode", "opencode", "map", "none"],
    ]);
    // An unavailable commented provider does not block the map's available one either, nor the name.
    expect(harnessProviders([{ name: "claude", commentedProvider: "claude" }], [{ id: "claude", label: "C", status: "unavailable" }, ...ready("claude-acp")])[0]).toMatchObject({ provider: "claude-acp", source: "prefix" });
    expect(harnessProviders([{ name: "muse", commentedProvider: "gone" }], [{ id: "muse-x", label: "M", status: "ready" }, { id: "muse", label: "M", status: "unavailable" }])[0]).toMatchObject({ provider: "muse-x", source: "prefix", offer: "available" });
    // The entry's own paseo_provider is still kept as it is.
    expect(harnessProviders([{ name: "claude", paseoProvider: "claude" }], listed)[0]).toMatchObject({ provider: "claude", source: "entry", offer: "unavailable-in-paseo" });
  });
});
