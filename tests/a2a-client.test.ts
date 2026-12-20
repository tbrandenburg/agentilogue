import assert from "node:assert/strict";
import {
  createServer,
  type IncomingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import { after, before, describe, it } from "node:test";
import type { A2AAgentCard, A2AMessage, A2AStreamEvent, A2ATask } from "@assistant-ui/react-a2a";
import { A2AInterfaceClient, fetchA2ACard } from "@/lib/a2a-client";
import { withResultArtifacts } from "@/lib/a2a-artifact-text";

type Body = {
  method: string;
  id: string;
  params: {
    id?: string;
    message?: A2AMessage & { role: string };
    configuration?: { returnImmediately?: boolean };
  };
};
type Seen = { path: string; headers: IncomingHttpHeaders; body: Body };

describe("A2A JSON-RPC client against a real server", () => {
  const seen: Seen[] = [];
  let server: Server;
  let base = "";
  const task = (state: string, extra = {}) => ({
    id: "task-1",
    contextId: "ctx",
    status: { state },
    ...extra,
  });
  before(async () => {
    server = createServer(async (request, response) => {
      const path = request.url ?? "";
      const send = (value: unknown) => {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(value));
      };
      if (path === "/a2a/foo/agent-card.json")
        return send({
          name: "Foo",
          supportedInterfaces: [
            { url: `${base}/a2a/foo/rpc`, protocolBinding: "JSONRPC", protocolVersion: "1.0" },
          ],
          capabilities: { streaming: true },
        });
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body: Body = JSON.parse(Buffer.concat(chunks).toString());
      seen.push({ path, headers: request.headers, body });
      if (body.params.message?.parts[0]?.text === "boom")
        return send({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "exploded" } });
      if (body.method === "CancelTask")
        return send({ jsonrpc: "2.0", id: body.id, result: task("TASK_STATE_CANCELED") });
      send({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          task: task("TASK_STATE_COMPLETED", {
            artifacts: [
              { artifactId: "a", parts: [{ text: "hello" }] },
              { artifactId: "b", parts: [{ data: { answer: 42 } }] },
            ],
          }),
        },
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });
  after(() => server.close());

  const message: A2AMessage = {
    messageId: "m1",
    role: "user",
    parts: [{ text: "hi" }],
  };
  const iface = () => ({ binding: "JSONRPC" as const, url: `${base}/a2a/foo/rpc` });

  it("reads the card from a path URL and keeps the advertised streaming for JSON-RPC", async () => {
    const card = await fetchA2ACard(
      `${base}/a2a/foo/agent-card.json`,
      "tok",
      AbortSignal.timeout(5000),
    );
    assert.equal(card.name, "Foo");
    assert.equal(card.supportedInterfaces[0]?.protocolBinding, "JSONRPC");
    const client = new A2AInterfaceClient(iface(), card, undefined);
    assert.equal((await client.getAgentCard()).capabilities.streaming, true);
    const silent = new A2AInterfaceClient(iface(), { ...card, capabilities: {} }, undefined);
    assert.equal((await silent.getAgentCard()).capabilities.streaming, false);
  });

  it("sends SendMessage with version and bearer headers and renders artifacts", async () => {
    const card: A2AAgentCard = await fetchA2ACard(
      `${base}/a2a/foo/agent-card.json`,
      undefined,
      AbortSignal.timeout(5000),
    );
    const client = new A2AInterfaceClient(iface(), card, "secret");
    const result = await client.sendMessage(message, { returnImmediately: false });
    const call = seen.at(-1);
    assert.equal(call?.path, "/a2a/foo/rpc");
    assert.equal(call?.body.method, "SendMessage");
    assert.equal(call?.headers["a2a-version"], "1.0");
    assert.equal(call?.headers.authorization, "Bearer secret");
    assert.match(call?.headers["content-type"] ?? "", /^application\/json/);
    assert.equal(call?.body.params.message?.role, "ROLE_USER");
    assert.equal(call?.body.params.configuration?.returnImmediately, false);
    assert.ok(call?.body.id);
    assert.ok("status" in result);
    if (!("status" in result)) return;
    assert.equal(result.status.state, "completed");
    const text = result.status.message?.parts.map((part) => part.text).join("");
    assert.match(text ?? "", /hello/);
    assert.match(text ?? "", /"answer": 42/);
  });

  it("issues CancelTask and maps JSON-RPC errors", async () => {
    const card = await fetchA2ACard(
      `${base}/a2a/foo/agent-card.json`,
      undefined,
      AbortSignal.timeout(5000),
    );
    const client = new A2AInterfaceClient(iface(), card, undefined);
    const cancelled = await client.cancelTask("task-1");
    assert.equal(cancelled.status.state, "canceled");
    assert.equal(seen.at(-1)?.body.method, "CancelTask");
    assert.equal(seen.at(-1)?.body.params.id, "task-1");
    assert.equal(seen.at(-1)?.headers.authorization, undefined);
    await assert.rejects(
      client.sendMessage({ ...message, parts: [{ text: "boom" }] }),
      (error: Error & { code?: number }) => error.message === "exploded" && error.code === -32000,
    );
  });
});

describe("A2A JSON-RPC streaming against a real server", () => {
  const seen: Seen[] = [];
  const open: ServerResponse[] = [];
  let gate: Promise<void> = Promise.resolve();
  let release = () => {};
  let closed: Promise<void> = Promise.resolve();
  let server: Server;
  let url = "";
  const frame = (result: unknown) =>
    `data: ${JSON.stringify({ jsonrpc: "2.0", id: "1", result })}\n\n`;
  const status = (state: string) => ({
    statusUpdate: { taskId: "t1", contextId: "c", status: { state } },
  });
  const working = {
    statusUpdate: { taskId: "t1", contextId: "c", status: { state: "TASK_STATE_WORKING" } },
  };
  before(async () => {
    server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body: Body = JSON.parse(Buffer.concat(chunks).toString());
      seen.push({ path: request.url ?? "", headers: request.headers, body });
      const prompt = body.params.message?.parts[0]?.text;
      if (body.method === "CancelTask") {
        response.setHeader("Content-Type", "application/json");
        return response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { id: "t1", contextId: "c", status: { state: "TASK_STATE_CANCELED" } },
          }),
        );
      }
      if (body.method === "SendMessage") {
        response.setHeader("Content-Type", "application/json");
        return response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { message: { messageId: "r", role: "ROLE_AGENT", parts: [{ text: "sync" }] } },
          }),
        );
      }
      if (prompt === "jsonerror") {
        response.writeHead(200, { "Content-Type": "application/json" });
        return response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            error: { code: -32000, message: "exploded" },
          }),
        );
      }
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      open.push(response);
      if (prompt === "msgonly")
        return response.end(
          frame({ message: { messageId: "m", role: "ROLE_AGENT", parts: [{ text: "hi" }] } }),
        );
      if (prompt === "rpcerror")
        return response.end(
          `data: ${JSON.stringify({ jsonrpc: "2.0", id: "1", error: { code: -32001, message: "nope" } })}\n\n`,
        );
      response.write(
        frame({ task: { id: "t1", contextId: "c", status: { state: "TASK_STATE_SUBMITTED" } } }),
      );
      response.write(frame(working));
      if (prompt === "drop") return response.end();
      if (prompt === "msgdrop")
        return response.end(
          frame({ message: { messageId: "m", role: "ROLE_AGENT", parts: [{ text: "hi" }] } }),
        );
      if (prompt === "hold") return;
      if (prompt === "split") {
        const text = frame({
          message: { messageId: "m", role: "ROLE_AGENT", parts: [{ text: "ok" }] },
        });
        response.write(text.slice(0, 20));
        await gate;
        response.write(text.slice(20));
        return response.end();
      }
      await gate;
      response.write(
        frame({
          artifactUpdate: {
            taskId: "t1",
            contextId: "c",
            artifact: { artifactId: "a", parts: [{ text: "art" }] },
          },
        }),
      );
      response.write(
        frame({ message: { messageId: "m", role: "ROLE_AGENT", parts: [{ text: "done" }] } }),
      );
      response.end(frame(status("TASK_STATE_COMPLETED")));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/rpc`;
  });
  after(() => {
    for (const response of open) response.destroy();
    server.close();
  });

  const card: A2AAgentCard = {
    name: "S",
    description: "",
    version: "1",
    defaultInputModes: [],
    defaultOutputModes: [],
    skills: [],
    supportedInterfaces: [{ url: "", protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
    capabilities: { streaming: true },
  };
  const client = (token?: string, streaming = true) =>
    new A2AInterfaceClient(
      { binding: "JSONRPC", url },
      { ...card, capabilities: { streaming } },
      token,
    );
  const prompt = (text: string): A2AMessage => ({
    messageId: "m1",
    role: "user",
    parts: [{ text }],
  });
  const streamed = (text: string) =>
    seen.filter((call) => call.body.params.message?.parts[0]?.text === text);
  const arm = () => {
    gate = new Promise<void>((resolve) => (release = resolve));
  };

  it("delivers events before the terminal event, in order, with headers", async () => {
    arm();
    const events: A2AStreamEvent[] = [];
    const iterator = client("secret").streamMessage(prompt("order"), { returnImmediately: false });
    const first = await iterator.next();
    const second = await iterator.next();
    assert.equal(first.done === false && first.value.type, "task");
    assert.equal(second.done === false && second.value.type, "statusUpdate");
    const call = streamed("order")[0];
    assert.equal(call?.body.method, "SendStreamingMessage");
    assert.equal(call?.body.params.message?.role, "ROLE_USER");
    assert.equal(call?.body.params.configuration?.returnImmediately, false);
    assert.equal(call?.headers["a2a-version"], "1.0");
    assert.equal(call?.headers.authorization, "Bearer secret");
    assert.equal(call?.headers.accept, "text/event-stream");
    release();
    for await (const event of iterator) events.push(event);
    assert.deepEqual(
      events.map((event) => event.type),
      ["artifactUpdate", "message", "message", "statusUpdate"],
    );
  });

  it("reassembles an SSE frame split across chunks", async () => {
    arm();
    const iterator = client().streamMessage(prompt("split"));
    await iterator.next();
    await iterator.next();
    const pending = iterator.next();
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    const next = await pending;
    assert.equal(next.done === false && next.value.type, "message");
  });

  it("surfaces a JSON-RPC error frame", async () => {
    await assert.rejects(
      client().streamMessage(prompt("rpcerror")).next(),
      (error: Error & { code?: number }) => error.message === "nope" && error.code === -32001,
    );
  });

  it("surfaces a JSON-RPC error returned with a non-SSE content type", async () => {
    await assert.rejects(
      client().streamMessage(prompt("jsonerror")).next(),
      (error: Error & { code?: number }) => error.message === "exploded" && error.code === -32000,
    );
  });

  it("treats a message after a task event as non-terminal", async () => {
    await assert.rejects(
      (async () => {
        for await (const _event of client().streamMessage(prompt("msgdrop")));
      })(),
      /premature disconnect/,
    );
  });

  it("accepts a message-only reply followed by a clean close", async () => {
    const types: string[] = [];
    for await (const event of client().streamMessage(prompt("msgonly"))) types.push(event.type);
    assert.deepEqual(types, ["message"]);
  });

  it("fails a premature disconnect and sends the prompt exactly once", async () => {
    await assert.rejects(
      (async () => {
        for await (const _event of client().streamMessage(prompt("drop")));
      })(),
      /premature disconnect/,
    );
    assert.equal(streamed("drop").length, 1);
  });

  it("closes the connection on abort and cancels via CancelTask", async () => {
    const abort = new AbortController();
    const iterator = client().streamMessage(prompt("hold"), undefined, undefined, abort.signal);
    await iterator.next();
    await iterator.next();
    const response = open.at(-1);
    closed = new Promise<void>((resolve) => response?.on("close", () => resolve()));
    abort.abort();
    await assert.rejects(iterator.next());
    await closed;
    assert.equal(streamed("hold").length, 1);
    const cancelled = await client().cancelTask("t1");
    assert.equal(cancelled.status.state, "canceled");
    assert.equal(seen.at(-1)?.body.method, "CancelTask");
    assert.equal(seen.at(-1)?.body.params.id, "t1");
  });

  it("uses SendMessage when the card does not advertise streaming", async () => {
    const result = await client(undefined, false).sendMessage(prompt("plain"));
    assert.equal(streamed("plain")[0]?.body.method, "SendMessage");
    assert.ok("messageId" in result);
  });
});

describe("withResultArtifacts", () => {
  const base: A2ATask = { id: "t", contextId: "c", status: { state: "completed" } };
  it("renders text and pretty JSON data parts as an agent message", () => {
    const out = withResultArtifacts({
      ...base,
      artifacts: [{ artifactId: "a", parts: [{ text: "hi" }, { data: { k: [1] } }] }],
    });
    const text = out.status.message?.parts[0]?.text ?? "";
    assert.equal(out.status.message?.role, "agent");
    assert.ok(text.startsWith('hi\n\n```json\n{\n  "k": [\n    1\n  ]\n}\n```'));
  });
  it("leaves tasks without artifacts and messages untouched", () => {
    const plain = { ...base };
    assert.equal(withResultArtifacts(plain), plain);
    const msg: A2AMessage = { messageId: "m", role: "agent", parts: [{ text: "x" }] };
    assert.equal(withResultArtifacts(msg), msg);
  });
});

describe("structured search presentation", () => {
  const message: A2AMessage = { messageId: "search", role: "agent", parts: [] };
  it("renders a zero-result message without raw JSON and preserves identity", () => {
    const original = {
      ...message,
      parts: [{ text: "Search results" }, { data: { query: "unknown", count: 0, results: [] } }],
    };
    const out = withResultArtifacts(original);
    assert.equal(out.messageId, original.messageId);
    assert.equal(out.parts[0], original.parts[0]);
    assert.match(out.parts[1]?.text ?? "", /No results found/);
    assert.equal(out.parts[1]?.data, undefined);
    assert.deepEqual(original.parts[1]?.data, { query: "unknown", count: 0, results: [] });
  });

  it("renders link and snippet for a recognized result, escaping untrusted markup", () => {
    const data = {
      query: "agent",
      count: 1,
      results: [
        {
          title: "Agent [guide]",
          url: "https://example.com/guide",
          snippet: "Read ![img](https://bad.example/x)",
        },
      ],
    };
    const out = withResultArtifacts<A2AMessage>({ ...message, parts: [{ data }] });
    const text = out.parts[0]?.text ?? "";
    assert.match(text, /\*\*1 result\*\*/);
    assert.ok(text.includes(String.raw`[Agent \[guide\]](https://example.com/guide)`));
    assert.ok(text.includes(String.raw`\!\[img\]`));
  });

  it("does not construct unsafe links and preserves unsupported envelopes", () => {
    const data = {
      query: "x",
      count: 1,
      results: [{ title: "Unsafe", url: "javascript:alert(1)" }],
    };
    const out = withResultArtifacts({ ...message, parts: [{ text: JSON.stringify(data) }] });
    assert.match(out.parts[0]?.text ?? "", /\*\*Unsafe\*\*/);
    assert.doesNotMatch(out.parts[0]?.text ?? "", /javascript:/);
    const unknown = {
      ...message,
      parts: [{ data: { query: "x", count: 1, results: [{ id: 1 }] } }],
    };
    assert.equal(withResultArtifacts(unknown), unknown);
  });
});
