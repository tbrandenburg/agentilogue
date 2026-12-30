import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RpcClient } from "./client";
import {
  Denied,
  MAX_CONVERSATION_TURNS,
  createMcpAppsGateway,
  type GatewayOptions,
} from "./gateway";
import { APP_MIME, MAX_ARGUMENT_BYTES, MAX_RESPONSE_BYTES } from "./policy";

const O = "http://127.0.0.1:8143";
const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
const URI = "ui://fixture/app";

// Fake RPC (no Codex binary): thread/start can be held open to model concurrent starts.
const fake = (
  options: {
    hold?: Promise<void>;
    failStart?: boolean;
    ui?: unknown;
    read?: Promise<void>;
    lostTurnStart?: boolean;
    malformedTurnStart?: unknown;
  } = {},
) => {
  const calls: string[] = [];
  const listeners: ((method: string, params: unknown) => void)[] = [];
  let n = 0;
  let turns = 0;
  const rpc = {
    request: async (method: string) => {
      calls.push(method);
      if (method === "thread/start") {
        await options.hold;
        if (options.failStart) throw new Error("start failed");
        return { thread: { id: `th${++n}` } };
      }
      if (method === "mcpServerStatus/list")
        return {
          data: [
            {
              name: "fixture",
              tools: {
                t: {
                  name: "t",
                  _meta: { ui: { resourceUri: URI, visibility: ["app"] } },
                },
              },
            },
          ],
        };
      if (method === "mcpServer/resource/read") {
        await options.read;
        return {
          contents: [
            {
              uri: URI,
              mimeType: APP_MIME,
              text: "<p/>",
              _meta: { ui: options.ui ?? {} },
            },
          ],
        };
      }
      if (method === "turn/start" && options.lostTurnStart)
        throw new Error("codex request timed out; outcome unknown");
      if (method === "turn/start" && "malformedTurnStart" in options)
        return options.malformedTurnStart;
      if (method === "turn/start") return { turn: { id: `t${++turns}` } };
      return {};
    },
    subscribe: (listener: (method: string, params: unknown) => void) => {
      listeners.push(listener);
      return () => undefined;
    },
    setServerRequestHandler: () => undefined,
  } as unknown as RpcClient;
  const emit = (method: string, params: unknown) => listeners.forEach((l) => l(method, params));
  return { rpc, calls, emit };
};
const appItem = {
  type: "mcpToolCall",
  id: "c1",
  server: "fixture",
  tool: "t",
  status: "completed",
  mcpAppResourceUri: URI,
  result: { content: [], structuredContent: { n: 1 }, _meta: null },
};
// A model turn that delivered the fixture app to the browser (the poll is what serves the result).
const delivering = async (setup: ReturnType<typeof fake>, options?: GatewayOptions) => {
  const gateway = createMcpAppsGateway(setup.rpc, "/w", options);
  const { token } = await gateway.beginTurn(O, "p");
  await tick();
  setup.emit("item/completed", { threadId: "th1", turnId: "t1", item: appItem });
  setup.emit("turn/completed", { threadId: "th1", turn: { id: "t1", status: "completed" } });
  gateway.poll(token, O);
  return { gateway, token };
};
const denied = (status: number) => (error: unknown) =>
  error instanceof Denied && error.status === status;

describe("gateway session admission (fake RPC)", () => {
  it("given simultaneous starts at the cap, then in-flight opens count and only the cap succeeds", async () => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => (release = resolve));
    const gateway = createMcpAppsGateway(fake({ hold }).rpc, "/w", {
      maxSessions: 2,
    });
    const starts = [1, 2, 3, 4].map(() =>
      gateway.beginTurn(O, "p").then(
        () => "ok",
        (e: unknown) => e,
      ),
    );
    await tick();
    release();
    const results = await Promise.all(starts);
    assert.equal(results.filter((r) => r === "ok").length, 2);
    assert.equal(results.filter((r) => denied(429)(r)).length, 2);
  });

  it("given a rejected thread/start, then the slot is released for a retry", async () => {
    const failing = createMcpAppsGateway(fake({ failStart: true }).rpc, "/w", {
      maxSessions: 1,
    });
    await assert.rejects(failing.beginTurn(O, "p"), /start failed/);
    await assert.rejects(failing.beginTurn(O, "p"), /start failed/); // not 429: nothing leaked
  });

  it("given an expired token, then it is dead, approvals are denied and the thread is unsubscribed", async () => {
    const setup = fake();
    const { calls } = setup;
    const { gateway, token } = await delivering(setup, { ttlMs: 20, approvalTimeoutMs: 5000 });
    const call = gateway.handle(token, O, {
      method: "tools/call",
      params: { name: "t", serverId: "fixture", arguments: {} },
    });
    const outcome = call.then(
      () => "ok",
      (e: unknown) => e,
    );
    await tick(5);
    await tick(40);
    assert.throws(() => gateway.poll(token, O), denied(403));
    assert.ok(denied(403)(await outcome));
    await tick();
    assert.ok(calls.includes("thread/unsubscribe"));
  });
});

describe("gateway request policy (fake RPC)", () => {
  it("given multibyte arguments over the byte cap but under the UTF-16 length cap, then 413", async () => {
    const { gateway, token } = await delivering(fake());
    const text = "€".repeat(Math.ceil(MAX_ARGUMENT_BYTES / 3) + 10);
    assert.ok(text.length < MAX_ARGUMENT_BYTES);
    await assert.rejects(
      gateway.handle(token, O, {
        method: "tools/call",
        params: { name: "t", serverId: "fixture", arguments: { text } },
      }),
      denied(413),
    );
  });

  it("given invalid CSP metadata, then both read paths reject it", async () => {
    const { gateway, token } = await delivering(
      fake({ ui: { csp: { connectDomains: ["http://x"] } } }),
    );
    for (const method of ["resources/read", "mcp-apps/read-resource"])
      await assert.rejects(
        gateway.handle(token, O, {
          method,
          params: { uri: URI, serverId: "fixture" },
        }),
        denied(403),
      );
  });

  it("given an alternate URI or server, then both read paths reject it", async () => {
    const { gateway, token } = await delivering(fake());
    for (const method of ["resources/read", "mcp-apps/read-resource"]) {
      await assert.rejects(
        gateway.handle(token, O, {
          method,
          params: { uri: "ui://fixture/other", serverId: "fixture" },
        }),
        denied(403),
      );
      await assert.rejects(
        gateway.handle(token, O, {
          method,
          params: { uri: URI, serverId: "other" },
        }),
        denied(403),
      );
    }
  });

  it("given the session ends during resources/read, then no content is returned", async () => {
    let finish = () => {};
    const read = new Promise<void>((resolve) => (finish = resolve));
    const { gateway, token } = await delivering(fake({ read }));
    const pending = gateway.handle(token, O, {
      method: "resources/read",
      params: { uri: URI, serverId: "fixture" },
    });
    const outcome = pending.then(
      () => "ok",
      (e: unknown) => e,
    );
    await tick();
    await gateway.end(token, O);
    finish();
    assert.ok(denied(403)(await outcome));
  });
});

const finishTurn = (emit: ReturnType<typeof fake>["emit"], id: string, body: string) => {
  emit("item/completed", {
    threadId: "th1",
    turnId: id,
    item: { type: "agentMessage", id: `m-${id}`, text: body },
  });
  emit("turn/completed", { threadId: "th1", turn: { id, status: "completed" } });
};
const count = (calls: string[], method: string) => calls.filter((c) => c === method).length;

describe("gateway session continuation (fake RPC)", () => {
  it("given two accepted prompts, then one thread/start, one turn/start each and a monotonic sequence", async () => {
    const { rpc, calls, emit } = fake();
    const gateway = createMcpAppsGateway(rpc, "/w");
    const { token, seq } = await gateway.beginTurn(O, "one");
    assert.equal(seq, 1);
    await tick();
    finishTurn(emit, "t1", "first");
    const first = gateway.poll(token, O);
    assert.deepEqual([first.seq, first.canContinue], [1, true]);
    assert.deepEqual(gateway.continueTurn(token, O, "two", 1), { seq: 2 });
    assert.equal(gateway.poll(token, O).turn?.status, "running");
    assert.equal(gateway.poll(token, O).canContinue, false);
    await tick();
    finishTurn(emit, "t2", "second");
    const second = gateway.poll(token, O);
    const texts = second.turn?.status === "done" ? second.turn.items : [];
    assert.deepEqual(texts, [{ type: "text", id: "m-t2", text: "second" }]);
    assert.equal(count(calls, "thread/start"), 1);
    assert.equal(count(calls, "turn/start"), 2);
  });

  it("given duplicate, concurrent, stale and foreign continuations, then none starts another turn", async () => {
    const { rpc, calls, emit } = fake();
    const gateway = createMcpAppsGateway(rpc, "/w");
    const { token } = await gateway.beginTurn(O, "one");
    await tick();
    assert.throws(() => gateway.continueTurn(token, O, "early", 1), denied(409));
    finishTurn(emit, "t1", "first");
    assert.throws(() => gateway.continueTurn(token, O, "stale", 0), denied(409));
    assert.throws(() => gateway.continueTurn(token, O, "future", 2), denied(409));
    assert.throws(() => gateway.continueTurn(token, "http://evil.test", "x", 1), denied(403));
    assert.throws(() => gateway.continueTurn("nope", O, "x", 1), denied(403));
    assert.throws(() => gateway.continueTurn(null, O, "x", 1), denied(403));
    gateway.continueTurn(token, O, "two", 1);
    assert.throws(() => gateway.continueTurn(token, O, "two", 1), denied(409)); // duplicate
    assert.throws(() => gateway.continueTurn(token, O, "three", 2), denied(409)); // concurrent
    await tick();
    assert.equal(count(calls, "turn/start"), 2);
  });

  it("given a late completion of the previous turn, then the new turn stays running", async () => {
    const { rpc, emit } = fake();
    const gateway = createMcpAppsGateway(rpc, "/w");
    const { token } = await gateway.beginTurn(O, "one");
    await tick();
    finishTurn(emit, "t1", "first");
    gateway.continueTurn(token, O, "two", 1);
    await tick();
    finishTurn(emit, "t1", "replayed old event");
    const poll = gateway.poll(token, O);
    assert.equal(poll.turn?.status, "running");
    assert.equal(poll.seq, 2);
  });

  it("given a timed-out turn, then the outcome is unknown and no further turn/start is made", async () => {
    const { rpc, calls } = fake();
    const gateway = createMcpAppsGateway(rpc, "/w", { turnTimeoutMs: 20 });
    const { token } = await gateway.beginTurn(O, "one");
    await tick(60);
    const poll = gateway.poll(token, O);
    assert.deepEqual([poll.turn?.status, poll.canContinue], ["done", false]);
    assert.throws(() => gateway.continueTurn(token, O, "two", 1), denied(409));
    assert.equal(count(calls, "turn/start"), 1);
  });

  it("given a lost turn/start response, then the session fails closed instead of retrying", async () => {
    const { rpc, calls } = fake({ lostTurnStart: true });
    const gateway = createMcpAppsGateway(rpc, "/w");
    const { token } = await gateway.beginTurn(O, "one");
    await tick();
    const poll = gateway.poll(token, O);
    assert.equal(poll.turn?.status === "done" && poll.turn.outcome.turnStatus, "unknown");
    assert.equal(poll.canContinue, false);
    assert.throws(() => gateway.continueTurn(token, O, "two", 1), denied(409));
    assert.equal(count(calls, "turn/start"), 1);
  });

  it("given a malformed turn/start response, then the outcome is unknown and no second turn/start is possible", async () => {
    for (const malformedTurnStart of [{}, { turn: {} }, null]) {
      const { rpc, calls } = fake({ malformedTurnStart });
      const gateway = createMcpAppsGateway(rpc, "/w");
      const { token } = await gateway.beginTurn(O, "one");
      await tick();
      const poll = gateway.poll(token, O);
      assert.equal(poll.turn?.status === "done" && poll.turn.outcome.turnStatus, "unknown");
      assert.equal(poll.canContinue, false);
      assert.throws(() => gateway.continueTurn(token, O, "two", 1), denied(409));
      assert.equal(count(calls, "turn/start"), 1);
    }
  });

  it("given an expired session, then continuing is rejected like any unknown session", async () => {
    const { rpc } = fake();
    const gateway = createMcpAppsGateway(rpc, "/w", { ttlMs: 20 });
    const { token } = await gateway.beginTurn(O, "one");
    await tick(50);
    assert.throws(() => gateway.continueTurn(token, O, "two", 1), denied(403));
  });
});

describe("gateway resource binding (fake RPC)", () => {
  it("given no delivered app result, then reads and calls are denied even for a declared resource", async () => {
    const gateway = createMcpAppsGateway(fake().rpc, "/w");
    const { token } = await gateway.beginTurn(O, "p");
    await tick();
    for (const method of ["resources/read", "mcp-apps/read-resource"])
      await assert.rejects(
        gateway.handle(token, O, { method, params: { uri: URI, serverId: "fixture" } }),
        denied(403),
      );
    await assert.rejects(
      gateway.handle(token, O, {
        method: "tools/call",
        params: { name: "t", serverId: "fixture", arguments: {} },
      }),
      denied(403),
    );
  });

  it("given a delivered result, then only its own server/resource pair is readable and sessions do not share it", async () => {
    const setup = fake();
    const { gateway, token } = await delivering(setup);
    const read = (uri: string, serverId = "fixture", as = token) =>
      gateway.handle(as, O, { method: "resources/read", params: { uri, serverId } });
    assert.ok(await read(URI));
    await assert.rejects(read("ui://fixture/other"), denied(403));
    await assert.rejects(read(URI, "other"), denied(403));
    const other = await gateway.beginTurn(O, "q");
    await assert.rejects(read(URI, "fixture", other.token), denied(403));
  });
});

const appOf = (id: string, server: string, uri: string) => ({
  ...appItem,
  id,
  server,
  mcpAppResourceUri: uri,
});
const deliver = (
  emit: ReturnType<typeof fake>["emit"],
  turnId: string,
  items: unknown[],
  status = "completed",
) => {
  items.forEach((item) => emit("item/completed", { threadId: "th1", turnId, item }));
  emit("turn/completed", { threadId: "th1", turn: { id: turnId, status } });
};
const shown = (poll: ReturnType<ReturnType<typeof createMcpAppsGateway>["poll"]>) =>
  poll.turn?.status === "done" ? poll.turn.items.map((item) => item.type) : [];

describe("gateway single registration scope and bounds (fake RPC)", () => {
  it("given a second server in the same conversation, then it is shown as a note and never granted", async () => {
    const { rpc, emit } = fake();
    const gateway = createMcpAppsGateway(rpc, "/w");
    const { token } = await gateway.beginTurn(O, "one");
    await tick();
    deliver(emit, "t1", [appOf("c1", "fixture", URI)]);
    assert.deepEqual(shown(gateway.poll(token, O)), ["app"]);
    gateway.continueTurn(token, O, "two", 1);
    await tick();
    deliver(emit, "t2", [appOf("c2", "other", "ui://other/app")]);
    assert.deepEqual(shown(gateway.poll(token, O)), ["text"]);
    for (const method of ["resources/read", "mcp-apps/read-resource"])
      await assert.rejects(
        gateway.handle(token, O, {
          method,
          params: { uri: "ui://other/app", serverId: "other" },
        }),
        denied(403),
      );
    await assert.rejects(
      gateway.handle(token, O, {
        method: "tools/call",
        params: { name: "t", serverId: "other", arguments: {} },
      }),
      denied(403),
    );
  });

  it("given sequential instances of the same registration, then each stays rendered and readable", async () => {
    const { rpc, emit } = fake();
    const gateway = createMcpAppsGateway(rpc, "/w");
    const { token } = await gateway.beginTurn(O, "one");
    await tick();
    deliver(emit, "t1", [appOf("c1", "fixture", URI)]);
    gateway.poll(token, O);
    gateway.continueTurn(token, O, "two", 1);
    await tick();
    deliver(emit, "t2", [appOf("c2", "fixture", URI)]);
    assert.deepEqual(shown(gateway.poll(token, O)), ["app"]);
    const read = await gateway.handle(token, O, {
      method: "resources/read",
      params: { uri: URI, serverId: "fixture" },
    });
    assert.ok(read);
  });

  it("given a disconnect after a completed turn, then the session cannot continue and history is unchanged", async () => {
    const { rpc, calls, emit } = fake();
    const gateway = createMcpAppsGateway(rpc, "/w");
    const { token } = await gateway.beginTurn(O, "one");
    await tick();
    finishTurn(emit, "t1", "first");
    assert.equal(gateway.poll(token, O).canContinue, true);
    emit("app-server/disconnected", {});
    const poll = gateway.poll(token, O);
    assert.equal(poll.canContinue, false);
    assert.equal(poll.turn?.status === "done" && poll.turn.outcome.turnStatus, "completed");
    assert.throws(() => gateway.continueTurn(token, O, "two", 1), denied(409));
    assert.equal(count(calls, "turn/start"), 1);
  });

  it("given an interrupted turn with an MCP call that never completed, then continuation is refused", async () => {
    const { rpc, calls, emit } = fake();
    const gateway = createMcpAppsGateway(rpc, "/w");
    const { token } = await gateway.beginTurn(O, "one");
    await tick();
    emit("item/started", {
      threadId: "th1",
      turnId: "t1",
      item: { ...appItem, status: "inProgress", result: null },
    });
    emit("turn/completed", { threadId: "th1", turn: { id: "t1", status: "interrupted" } });
    const poll = gateway.poll(token, O);
    assert.equal(poll.turn?.status === "done" && poll.turn.outcome.toolStatus, "unknown");
    assert.equal(poll.canContinue, false);
    assert.throws(() => gateway.continueTurn(token, O, "two", 1), denied(409));
    assert.equal(count(calls, "turn/start"), 1);
  });

  it("given an oversized app result, then the turn ends unknown with nothing published or granted", async () => {
    const { rpc, emit } = fake();
    const gateway = createMcpAppsGateway(rpc, "/w");
    const { token } = await gateway.beginTurn(O, "one");
    await tick();
    const big = {
      ...appItem,
      result: { content: ["x".repeat(MAX_RESPONSE_BYTES)], structuredContent: null, _meta: null },
    };
    deliver(emit, "t1", [big]);
    const poll = gateway.poll(token, O);
    assert.deepEqual(shown(poll), []);
    assert.equal(poll.canContinue, false);
    await assert.rejects(
      gateway.handle(token, O, {
        method: "resources/read",
        params: { uri: URI, serverId: "fixture" },
      }),
      denied(403),
    );
  });

  it("given a different resource on the same server, then it is a note and its reads and the pair's calls stay scoped", async () => {
    const { rpc, emit } = fake();
    const gateway = createMcpAppsGateway(rpc, "/w");
    const { token } = await gateway.beginTurn(O, "one");
    await tick();
    deliver(emit, "t1", [appOf("c1", "fixture", URI)]);
    assert.deepEqual(shown(gateway.poll(token, O)), ["app"]);
    gateway.continueTurn(token, O, "two", 1);
    await tick();
    deliver(emit, "t2", [appOf("c2", "fixture", "ui://fixture/other")]);
    assert.deepEqual(shown(gateway.poll(token, O)), ["text"]);
    for (const method of ["resources/read", "mcp-apps/read-resource"])
      await assert.rejects(
        gateway.handle(token, O, {
          method,
          params: { uri: "ui://fixture/other", serverId: "fixture" },
        }),
        denied(403),
      );
    const again = await gateway.handle(token, O, {
      method: "resources/read",
      params: { uri: URI, serverId: "fixture" },
    });
    assert.ok(again);
  });

  it("given a failed call and an unfinished call in one turn, then the outcome is unknown and no second turn starts", async () => {
    const { rpc, calls, emit } = fake();
    const gateway = createMcpAppsGateway(rpc, "/w");
    const { token } = await gateway.beginTurn(O, "one");
    await tick();
    const failed = { ...appItem, id: "a", status: "failed", result: null, error: { message: "x" } };
    emit("item/completed", { threadId: "th1", turnId: "t1", item: failed });
    emit("item/started", {
      threadId: "th1",
      turnId: "t1",
      item: { ...appItem, id: "b", status: "inProgress", result: null },
    });
    emit("turn/completed", { threadId: "th1", turn: { id: "t1", status: "completed" } });
    const poll = gateway.poll(token, O);
    assert.equal(poll.turn?.status === "done" && poll.turn.outcome.toolStatus, "unknown");
    assert.equal(poll.canContinue, false);
    assert.throws(() => gateway.continueTurn(token, O, "two", 1), denied(409));
    assert.equal(count(calls, "turn/start"), 1);
  });

  it("given the conversation turn limit, then continuation stops and earlier results are kept", async () => {
    const { rpc, calls, emit } = fake();
    const gateway = createMcpAppsGateway(rpc, "/w");
    const { token } = await gateway.beginTurn(O, "one");
    for (let turn = 1; turn <= MAX_CONVERSATION_TURNS; turn++) {
      if (turn > 1) gateway.continueTurn(token, O, "next", turn - 1);
      await tick();
      finishTurn(emit, `t${turn}`, `r${turn}`);
    }
    const poll = gateway.poll(token, O);
    assert.deepEqual([poll.seq, poll.canContinue, poll.maxTurns], [8, false, 8]);
    assert.throws(
      () => gateway.continueTurn(token, O, "more", MAX_CONVERSATION_TURNS),
      denied(409),
    );
    assert.equal(count(calls, "turn/start"), MAX_CONVERSATION_TURNS);
  });
});

describe("gateway live progress trace (fake RPC)", () => {
  it("given a fixture trace, then progress is polled before the widget and a completed tool is visible while the turn still runs", async () => {
    const setup = fake();
    const gateway = createMcpAppsGateway(setup.rpc, "/w");
    const { token } = await gateway.beginTurn(O, "p");
    await tick();
    const base = { threadId: "th1", turnId: "t1" };
    const live = () => {
      const turn = gateway.poll(token, O).turn;
      return turn?.status === "running" ? turn : undefined;
    };
    setup.emit("item/agentMessage/delta", { ...base, itemId: "m1", delta: "Preparing" });
    assert.deepEqual(live()?.text, [{ id: "m1", text: "Preparing" }]);
    setup.emit("item/agentMessage/delta", { ...base, itemId: "m1", delta: " chart" });
    setup.emit("item/started", {
      ...base,
      item: { ...appItem, status: "inProgress", result: null },
    });
    setup.emit("item/mcpToolCall/progress", { ...base, itemId: "c1", message: "building" });
    setup.emit("item/mcpToolCall/progress", { ...base, itemId: "other", message: "foreign" });
    assert.deepEqual(live()?.text, [{ id: "m1", text: "Preparing chart" }]);
    assert.deepEqual(live()?.tools, [
      { id: "c1", tool: "t", status: "running", message: "building" },
    ]);
    setup.emit("item/completed", { ...base, item: appItem });
    assert.deepEqual(live()?.tools, [{ id: "c1", tool: "t", status: "completed" }]);
    setup.emit("turn/completed", { threadId: "th1", turn: { id: "t1", status: "completed" } });
    const poll = gateway.poll(token, O);
    assert.equal(poll.turn?.status, "done");
    assert.equal(poll.turn?.status === "done" && poll.turn.items.length, 1);
    // late progress after settlement cannot reopen anything
    setup.emit("item/agentMessage/delta", { ...base, itemId: "m1", delta: "late" });
    assert.equal(gateway.poll(token, O).turn?.status, "done");
  });
});
