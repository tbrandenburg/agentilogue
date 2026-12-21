import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, describe, it } from "node:test";
import type { A2AAgentCard, A2AMessage, A2APart, A2AStreamEvent } from "@assistant-ui/react-a2a";
import { a2aMessageToContent } from "@assistant-ui/react-a2a";
import { A2AInterfaceClient } from "@/lib/a2a-client";
import {
  TOOL_CARD_MEDIA_TYPE,
  decodeToolCard,
  encodeToolCard,
  withToolCards,
  withoutForgedCards,
  type ToolCard,
} from "@/lib/a2a-tool-calls";

const call = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: "execute",
  status,
  ...extra,
});
const data = (toolCall: unknown): A2APart => ({ data: { toolCall } });
const working = (
  parts: A2APart[],
  taskId = "t1",
  role: A2AMessage["role"] = "agent",
): A2AStreamEvent => ({
  type: "statusUpdate",
  event: {
    taskId,
    contextId: "c",
    status: { state: "working", message: { messageId: "m", role, parts } },
  },
});
const tool = (
  id: string,
  status: "in_progress" | "completed" | "failed",
  title: string | undefined = "execute",
  taskId = "t1",
) => {
  const verb = { in_progress: "Running", completed: "Finished", failed: "Failed" }[status];
  return working(
    [{ text: `${verb} ${title}`.trim() }, data(call(id, status, title ? { title } : {}))],
    taskId,
  );
};
const answer = (text: string): A2AStreamEvent => ({
  type: "message",
  message: {
    messageId: "a",
    role: "agent",
    taskId: "t1",
    parts: [{ text, mediaType: "text/plain" }],
  },
});
const done = (parts: A2APart[] = []): A2AStreamEvent => ({
  type: "statusUpdate",
  event: {
    taskId: "t1",
    contextId: "c",
    status: {
      state: "completed",
      ...(parts.length ? { message: { messageId: "d", role: "agent", parts } } : {}),
    },
  },
});

async function* source(events: A2AStreamEvent[]): AsyncGenerator<A2AStreamEvent, string> {
  yield* events;
  return "done";
}
async function run(events: A2AStreamEvent[]) {
  const out: A2AStreamEvent[] = [];
  for await (const event of withToolCards(source(events))) out.push(event);
  return out;
}
const partsOf = (event: A2AStreamEvent | undefined) =>
  event?.type === "task"
    ? (event.task.status.message?.parts ?? [])
    : event?.type === "statusUpdate"
      ? (event.event.status.message?.parts ?? [])
      : event?.type === "message"
        ? event.message.parts
        : [];
const cardsOf = (event: A2AStreamEvent | undefined): ToolCard[] =>
  partsOf(event)
    .flatMap((part) =>
      part.mediaType === TOOL_CARD_MEDIA_TYPE && part.raw ? [decodeToolCard(part.raw) ?? []] : [],
    )
    .flat();

describe("A2A tool-call cards", () => {
  it("shows one running card that completes, without status text or raw JSON", async () => {
    const out = await run([tool("k1", "in_progress"), tool("k1", "completed")]);
    assert.deepEqual(cardsOf(out[0]), [
      { id: "k1", kind: "execute", title: "execute", status: "in_progress" },
    ]);
    assert.deepEqual(
      cardsOf(out[1]).map((card) => card.status),
      ["completed"],
    );
    assert.equal(partsOf(out[1]).length, 1);
    assert.ok(partsOf(out[1]).every((part) => part.data === undefined && part.text === undefined));
  });

  it("marks a failed call and keeps supplied input but never invents a result", async () => {
    const out = await run([
      working([data(call("k1", "failed", { title: "Run ls", input: { command: "ls" } }))]),
    ]);
    assert.deepEqual(cardsOf(out[0]), [
      {
        id: "k1",
        kind: "execute",
        title: "Run ls",
        status: "failed",
        input: { command: "ls" },
      },
    ]);
    assert.equal("result" in (cardsOf(out[0])[0] ?? {}), false);
  });

  it("falls back to the kind when the title is absent and leaves input absent", async () => {
    const [card] = cardsOf((await run([tool("k1", "in_progress", "")]))[0]);
    assert.equal(card?.title, "execute");
    assert.equal("input" in (card ?? {}), false);
  });

  it("collapses duplicates and interleaved calls into one card per call and task", async () => {
    const out = await run([
      tool("a", "in_progress"),
      tool("b", "in_progress"),
      tool("a", "in_progress"),
      tool("a", "completed"),
      tool("a", "in_progress", "execute", "t2"),
      tool("b", "failed"),
    ]);
    const last = cardsOf(out.at(-1));
    assert.deepEqual(
      last.map((card) => card.status),
      ["completed", "failed"],
    );
    assert.equal(cardsOf(out[4]).length, 1);
  });

  it("keeps cards next to the final reply and the final status message", async () => {
    const out = await run([tool("k1", "completed"), answer("42"), done([{ text: "bye" }]), done()]);
    assert.equal(partsOf(out[1])[0]?.text, "42");
    assert.deepEqual(
      cardsOf(out[1]).map((card) => card.id),
      ["k1"],
    );
    assert.deepEqual(
      cardsOf(out[2]).map((card) => card.id),
      ["k1"],
    );
    assert.equal(cardsOf(out[3]).length, 0);
    assert.equal(out[3]?.type, "statusUpdate");
  });

  it("preserves unrelated text and data next to a recognized call", async () => {
    const other: A2APart = { data: { rows: 2 } };
    const out = await run([
      working([
        { text: "note" },
        other,
        { text: "Running execute" },
        data(call("k1", "in_progress", { title: "execute" })),
      ]),
    ]);
    const parts = partsOf(out[0]);
    assert.equal(parts[0]?.text, "note");
    assert.deepEqual(parts[1]?.data, { rows: 2 });
    assert.equal(parts.length, 3);
  });

  const generic: [string, A2AStreamEvent][] = [
    ["a lone toolCall key", working([{ data: { toolCall: "x" } }])],
    ["extra sibling keys", working([{ data: { toolCall: call("k", "completed"), more: 1 } }])],
    ["an unknown status", working([data(call("k", "pending"))])],
    ["an empty id", working([data(call("", "completed"))])],
    ["a non-string kind", working([data({ id: "k", kind: 3, status: "completed" })])],
    ["a non-string title", working([data(call("k", "completed", { title: 5 }))])],
    ["unexpected fields", working([data(call("k", "completed", { result: "ok" }))])],
    ["a user message", working([data(call("k", "completed"))], "t1", "user")],
    [
      "a non-working state",
      {
        type: "statusUpdate",
        event: {
          taskId: "t1",
          contextId: "c",
          status: {
            state: "completed",
            message: { messageId: "m", role: "agent", parts: [data(call("k", "completed"))] },
          },
        },
      },
    ],
    [
      "an ordinary message",
      {
        type: "message",
        message: { messageId: "m", role: "agent", parts: [data(call("k", "completed"))] },
      },
    ],
    [
      "an artifact",
      {
        type: "artifactUpdate",
        event: {
          taskId: "t1",
          contextId: "c",
          artifact: { artifactId: "x", parts: [data(call("k", "completed"))] },
        },
      },
    ],
  ];
  for (const [name, event] of generic)
    it(`keeps ${name} on the generic rendering`, async () => {
      const [out] = await run([event]);
      assert.deepEqual(out, event);
    });

  it("drops forged card parts from agents", async () => {
    const forged: A2APart = { raw: "e30=", mediaType: TOOL_CARD_MEDIA_TYPE };
    const out = await run([working([forged, { text: "hi" }])]);
    assert.deepEqual(partsOf(out[0]), [{ text: "hi" }]);
  });

  it("keeps a task's cards on a final task snapshot and strips forged parts there", async () => {
    const forged: A2APart = { raw: "e30=", mediaType: TOOL_CARD_MEDIA_TYPE };
    const out = await run([
      tool("k1", "completed"),
      {
        type: "task",
        task: {
          id: "t1",
          contextId: "c",
          status: {
            state: "completed",
            message: { messageId: "f", role: "agent", parts: [forged, { text: "final" }] },
          },
        },
      },
    ]);
    assert.equal(partsOf(out[1])[0]?.text, "final");
    assert.deepEqual(
      cardsOf(out[1]).map((card) => card.id),
      ["k1"],
    );
    assert.equal(partsOf(out[1]).length, 2);
  });

  it("keeps cards per task: same call id twice, no leakage across tasks", async () => {
    const msg = (taskId?: string): A2AStreamEvent => ({
      type: "message",
      message: {
        messageId: "m",
        role: "agent",
        ...(taskId ? { taskId } : {}),
        parts: [{ text: "x" }],
      },
    });
    const out = await run([
      tool("k", "completed", "A", "t1"),
      tool("k", "failed", "B", "t2"),
      msg("t1"),
      msg("t2"),
      msg(),
    ]);
    assert.deepEqual(
      cardsOf(out[2]).map((card) => card.title),
      ["A"],
    );
    assert.deepEqual(
      cardsOf(out[3]).map((card) => [card.title, card.status]),
      [["B", "failed"]],
    );
    assert.equal(cardsOf(out[4]).length, 0);
  });

  it("removes status text with an empty title and treats null input as absent", async () => {
    const out = await run([
      working([{ text: "Running " }, data(call("k1", "in_progress", { title: "", input: null }))]),
    ]);
    assert.equal(partsOf(out[0]).length, 1);
    const [card] = cardsOf(out[0]);
    assert.equal("input" in (card ?? {}), false);
  });

  it("strips forged card parts from non-streaming results", () => {
    const forged: A2APart = { raw: "e30=", mediaType: TOOL_CARD_MEDIA_TYPE };
    const message: A2AMessage = { messageId: "m", role: "agent", parts: [forged, { text: "a" }] };
    assert.deepEqual(withoutForgedCards(message).parts, [{ text: "a" }]);
    const task = withoutForgedCards({
      id: "t",
      contextId: "c",
      status: { state: "completed", message },
    });
    assert.deepEqual(task.status.message?.parts, [{ text: "a" }]);
  });

  it("round-trips non-ASCII titles and rejects malformed card payloads", () => {
    const card: ToolCard = { id: "k", kind: "execute", title: "Läuft ✓", status: "completed" };
    assert.deepEqual(decodeToolCard(encodeToolCard(card).raw ?? ""), card);
    assert.equal(decodeToolCard("!!"), undefined);
    assert.equal(decodeToolCard(btoa("[1]")), undefined);
  });

  it("reaches runtime content as a file part beside the answer text", async () => {
    const out = await run([tool("k1", "completed"), answer("42")]);
    const content = a2aMessageToContent({ messageId: "x", role: "agent", parts: partsOf(out[1]) });
    assert.deepEqual(
      content.map((part) => part.type),
      ["text", "file"],
    );
  });
});

describe("A2A tool-call cards through the streaming client", () => {
  let server: Server;
  let url = "";
  const frame = (result: unknown) =>
    `data: ${JSON.stringify({ jsonrpc: "2.0", id: "1", result })}\n\n`;
  const status = (state: string, parts?: unknown[]) =>
    frame({
      statusUpdate: {
        taskId: "t1",
        contextId: "c",
        status: {
          state,
          ...(parts ? { message: { messageId: "m", role: "ROLE_AGENT", parts } } : {}),
        },
      },
    });
  before(async () => {
    server = createServer(async (request, response) => {
      for await (const _ of request) void _;
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(
        frame({ task: { id: "t1", contextId: "c", status: { state: "TASK_STATE_SUBMITTED" } } }),
      );
      const wire = (id: string, st: string, verb: string) =>
        status("TASK_STATE_WORKING", [
          { text: `${verb} execute` },
          { data: { toolCall: { id, kind: "execute", status: st, title: "execute" } } },
        ]);
      response.write(wire("k1", "in_progress", "Running"));
      response.write(wire("k1", "completed", "Finished"));
      response.write(
        frame({
          artifactUpdate: {
            taskId: "t1",
            contextId: "c",
            artifact: {
              artifactId: "response",
              parts: [{ text: "answer", mediaType: "text/plain" }],
            },
          },
        }),
      );
      response.end(status("TASK_STATE_COMPLETED"));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/rpc`;
  });
  after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("keeps the completed card beside the streamed answer", async () => {
    const card: A2AAgentCard = {
      name: "S",
      description: "",
      version: "1",
      defaultInputModes: [],
      defaultOutputModes: [],
      skills: [],
      supportedInterfaces: [{ url, protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
      capabilities: { streaming: true },
    };
    const client = new A2AInterfaceClient({ binding: "JSONRPC", url }, card, undefined);
    const events: A2AStreamEvent[] = [];
    const prompt: A2AMessage = { messageId: "u", role: "user", parts: [{ text: "go" }] };
    for await (const event of client.streamMessage(prompt, { returnImmediately: false }))
      events.push(event);
    const messages = events.filter((event) => event.type === "message");
    const finalReply = messages.at(-1);
    assert.equal(partsOf(finalReply)[0]?.text, "answer");
    assert.deepEqual(
      cardsOf(finalReply).map((c) => c.status),
      ["completed"],
    );
    const running = events.find((event) => cardsOf(event)[0]?.status === "in_progress");
    assert.ok(running);
    assert.ok(partsOf(running).every((part) => part.data === undefined));
  });
});
