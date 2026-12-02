// A stub ACP agent for paseo-errors.test.ts: it answers `initialize` and `session/new` and then
// answers `session/prompt` with a JSON-RPC error whose data is the bridge's `{ paseo: { error,
// target } }`. Usage: `bun paseo-error-agent.ts <kind> <message>`.
const [kind = "turn_running", message = "refused"] = process.argv.slice(2);
const send = (value: unknown): void => void process.stdout.write(`${JSON.stringify(value)}\n`);
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let at: number;
  while ((at = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    if (line.trim() === "") continue;
    const request = JSON.parse(line) as { id?: number; method?: string };
    if (request.id === undefined) continue;
    if (request.method === "initialize") {
      send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: "paseo-acp-bridge", version: "0.0.0" } } });
    } else if (request.method === "session/new") {
      send({ jsonrpc: "2.0", id: request.id, result: { sessionId: "s1" } });
    } else {
      send({ jsonrpc: "2.0", id: request.id, error: { code: -32603, message, data: { paseo: { error: kind, target: "127.0.0.1:6767" } } } });
    }
  }
});
