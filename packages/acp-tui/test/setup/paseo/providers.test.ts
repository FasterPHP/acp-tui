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
});
