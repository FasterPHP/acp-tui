// When a new session through Paseo asks for its provider (src/session/provider-choice.ts; spec
// tui-paseo "Provider chosen before the first prompt").
import { describe, expect, test } from "bun:test";
import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import { createSession, type Session } from "acp-model";
import { needsProviderPicker, noProviderMessage } from "../../src/session/provider-choice.ts";

const provider = (currentValue: string): SessionConfigOption =>
  ({ id: "provider", name: "Provider", type: "select", currentValue, options: [{ value: "", name: "No provider chosen" }, { value: "fake", name: "Fake" }] }) as SessionConfigOption;
const paseo = { agent: { version: "0.1.0", extensions: [], provider: null, serverId: "s", daemon: null }, session: null, connection: null, reset: null };
const session = (options: SessionConfigOption[], through = true) => ({ ...createSession(), configOptions: options, paseo: through ? paseo : null }) as unknown as Session;

describe("needsProviderPicker", () => {
  test("a Paseo session whose provider option has no value", () => {
    expect(needsProviderPicker(session([provider("")]))).toBe(true);
  });
  test("never with a value, without the option, or for a direct harness", () => {
    expect(needsProviderPicker(session([provider("fake")]))).toBe(false);
    expect(needsProviderPicker(session([]))).toBe(false);
    expect(needsProviderPicker(session([provider("")], false))).toBe(false);
  });
  test("the message after Esc names the entry", () => {
    expect(noProviderMessage("paseo")).toBe("no provider chosen for paseo");
  });
});
