// The ACP SDK's own incoming order, with none of acp-tui's intake (no `stampMessages`, no
// `OrderedQueue`): what the pinned SDK guarantees and what the intake still has to guard
// (technical design 5.1). A future SDK that changes either fails here first.
//
// - Several messages in one write reach their handlers' synchronous starts in wire order,
//   whatever order the handlers were registered in.
// - `$/cancel_request` is applied the moment it is read: its request's abort fires while an
//   earlier, awaiting handler has not settled (the case the intake's `afterCancel` exists for).
import { describe, expect, test } from "bun:test";
import { client as clientApp, ndJsonStream, RequestError } from "@agentclientprotocol/sdk";

const SESSION = "s1";

function update(text: string): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: SESSION, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
  };
}

function extension(method: string, label: string): Record<string, unknown> {
  return { jsonrpc: "2.0", method, params: { sessionId: SESSION, label } };
}

function permission(id: number): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    method: "session/request_permission",
    params: {
      sessionId: SESSION,
      toolCall: { toolCallId: `t${id}`, title: "Run a command" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    },
  };
}

function cancel(id: number): Record<string, unknown> {
  return { jsonrpc: "2.0", method: "$/cancel_request", params: { requestId: id } };
}

/** An ndjson stream whose agent side writes `messages` as one chunk, then stays open. */
function oneWrite(messages: readonly Record<string, unknown>[]) {
  const bytes = new TextEncoder().encode(messages.map((message) => `${JSON.stringify(message)}\n`).join(""));
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
    },
  });
  const written: unknown[] = [];
  const output = new WritableStream<Uint8Array>({
    write(chunk) {
      for (const line of new TextDecoder().decode(chunk).split("\n")) if (line.trim()) written.push(JSON.parse(line));
    },
  });
  return { stream: ndJsonStream(output, input), written };
}

const raw = (params: unknown): Record<string, unknown> => params as Record<string, unknown>;

async function until(done: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(1);
  }
}

describe("the SDK's incoming order without acp-tui's intake", () => {
  test("one write of updates, extension notifications, a request and its cancel starts the handlers in wire order", async () => {
    const starts: string[] = [];
    // `session/update` is registered first, the extension notifications after it: an SDK that
    // walks its handlers in registration order would let both updates overtake them.
    const app = clientApp()
      .onNotification("session/update", (ctx) => {
        const update = ctx.params.update;
        starts.push(`update:${update.sessionUpdate === "agent_message_chunk" && update.content.type === "text" ? update.content.text : update.sessionUpdate}`);
      })
      .onNotification("_paseo/turn", raw, (ctx) => {
        starts.push(`_paseo/turn:${String(ctx.params.label)}`);
      })
      .onNotification("_paseo/connection", raw, (ctx) => {
        starts.push(`_paseo/connection:${String(ctx.params.label)}`);
      })
      .onRequest("session/request_permission", (ctx) => {
        starts.push(`permission:${String(ctx.requestId)}`);
        return new Promise((_resolve, reject) => {
          const abort = () => {
            starts.push(`abort:${String(ctx.requestId)}`);
            reject(RequestError.requestCancelled());
          };
          if (ctx.signal.aborted) abort();
          else ctx.signal.addEventListener("abort", abort, { once: true });
        });
      });
    const { stream } = oneWrite([
      update("one"),
      extension("_paseo/turn", "a"),
      extension("_paseo/connection", "b"),
      update("two"),
      permission(1),
      cancel(1),
    ]);
    const connection = app.connect(stream);
    try {
      await until(() => starts.length >= 6, "every handler to start and the request to be aborted");
      expect(starts).toEqual(["update:one", "_paseo/turn:a", "_paseo/connection:b", "update:two", "permission:1", "abort:1"]);
    } finally {
      connection.close();
    }
  });

  test("a cancel aborts its request while an earlier update is still awaiting", async () => {
    const events: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let aborted = false;
    const app = clientApp()
      .onNotification("session/update", async () => {
        events.push("update:start");
        await gate;
        events.push("update:settled");
      })
      .onRequest("session/request_permission", (ctx) => {
        events.push("permission:start");
        return new Promise((_resolve, reject) => {
          const abort = () => {
            aborted = true;
            events.push("permission:abort");
            reject(RequestError.requestCancelled());
          };
          if (ctx.signal.aborted) abort();
          else ctx.signal.addEventListener("abort", abort, { once: true });
        });
      });
    const { stream } = oneWrite([update("slow"), permission(2), cancel(2)]);
    const connection = app.connect(stream);
    try {
      await until(() => aborted, "the request's abort");
      // The update read before the cancel is still awaiting its gate.
      expect(events).toEqual(["update:start", "permission:start", "permission:abort"]);
      release();
      await until(() => events.includes("update:settled"), "the slow update to settle");
    } finally {
      release();
      connection.close();
    }
  });
});
