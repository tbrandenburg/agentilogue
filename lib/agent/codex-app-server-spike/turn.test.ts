import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RpcClient } from "./client";
import { createApprovals } from "./approvals";
import { MAX_RESPONSE_BYTES } from "./policy";
import { DISCONNECTED, MAX_TURN_ITEMS, createTurn } from "./turn";

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
// State machine only: notifications are fed by hand. The same paths run against the real
// `codex app-server` in gateway.auth.test.ts (opt-in, needs model access).
const fake = (startDelayMs = 0) => {
  const calls: { method: string; params: unknown }[] = [];
  const rpc = {
    request: async (method: string, params: unknown) => {
      calls.push({ method, params });
      if (method === "turn/start" && startDelayMs) await tick(startDelayMs);
      return method === "turn/start" ? { turn: { id: "t1" } } : {};
    },
  } as unknown as RpcClient;
  return { rpc, calls };
};
const started = {
  threadId: "th",
  turnId: "t1",
  item: {
    type: "mcpToolCall",
    id: "i",
    server: "s",
    tool: "x",
    status: "inProgress",
    result: null,
  },
};
const done = (status: string) => ({
  threadId: "th",
  turn: { id: "t1", status },
});

describe("turn terminal outcomes", () => {
  it("interrupt without item/completed is 'interrupted - outcome unknown'", async () => {
    const { rpc, calls } = fake();
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
    await tick();
    turn.notify("item/started", started);
    await turn.interrupt();
    assert.deepEqual(calls.at(-1), {
      method: "turn/interrupt",
      params: { threadId: "th", turnId: "t1" },
    });
    turn.notify("turn/completed", done("interrupted"));
    const state = turn.state();
    assert.equal(state.status, "done");
    if (state.status !== "done") return;
    assert.equal(state.outcome.toolStatus, "unknown");
    assert.equal(state.outcome.toolError, "interrupted - outcome unknown");
    assert.deepEqual(state.items, []);
  });

  it("disconnect and timeout end the turn with unknown outcomes and deny open approvals", async () => {
    for (const [trigger, expected] of [
      ["disconnect", "disconnected - outcome unknown"],
      ["timeout", "timed-out - outcome unknown"],
    ] as const) {
      const { rpc, calls } = fake();
      const approvals = createApprovals(5000);
      const turn = createTurn(
        rpc,
        "th",
        approvals,
        "go",
        undefined,
        trigger === "timeout" ? 30 : 5000,
      );
      await tick();
      turn.notify("item/started", started);
      const elicitation = turn.elicit({
        threadId: "th",
        serverName: "s",
        turnId: "t1",
        message: "ok?",
      });
      if (trigger === "disconnect") turn.notify(DISCONNECTED, {});
      assert.deepEqual(await elicitation, {
        action: "decline",
        content: null,
        _meta: null,
      });
      await tick(50);
      const state = turn.state();
      assert.equal(state.status === "done" && state.outcome.toolError, expected);
      assert.deepEqual(approvals.list(), []);
      assert.equal(
        calls.some((c) => c.method === "turn/interrupt"),
        trigger === "timeout",
      );
    }
  });

  it("surfaces elicitations as pending approvals and never answers them itself", async () => {
    const { rpc } = fake();
    const approvals = createApprovals(5000);
    const turn = createTurn(rpc, "th", approvals, "go", undefined);
    let answered = false;
    const reply = turn
      .elicit({
        threadId: "th",
        serverName: "s",
        turnId: "t1",
        message: "Allow?",
        _meta: { codex_approval_kind: "mcp_tool_call", tool_name: "x" },
      })
      .then((value) => ((answered = true), value));
    await tick(50);
    assert.equal(answered, false);
    const [pending] = approvals.list();
    assert.equal(pending?.kind, "elicitation");
    assert.equal(pending?.tool, "x");
    approvals.resolve(pending?.id ?? "", "accept");
    assert.deepEqual(await reply, {
      action: "accept",
      content: null,
      _meta: null,
    });
    assert.throws(() => approvals.resolve(pending?.id ?? "", "decline"), /already resolved/);
  });

  it("completed item projects an app part", async () => {
    const { rpc } = fake();
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
    await tick();
    turn.notify("item/completed", {
      threadId: "th",
      turnId: "t1",
      item: {
        ...started.item,
        status: "completed",
        mcpAppResourceUri: "ui://s/a.html",
        result: { content: [], structuredContent: { n: 1 }, _meta: null },
      },
    });
    turn.notify("turn/completed", done("completed"));
    const state = turn.state();
    assert.equal(
      state.status === "done" && state.items[0]?.type === "app" && state.items[0].part.resourceUri,
      "ui://s/a.html",
    );
    assert.deepEqual(
      state.status === "done" && state.items[0]?.type === "app" && state.items[0].part.output,
      {
        content: [],
        structuredContent: { n: 1 },
      },
    );
  });
  it("preserves present result metadata", async () => {
    const { rpc } = fake();
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
    await tick();
    const result = {
      content: [],
      structuredContent: { n: 1 },
      _meta: { example: true },
    };
    turn.notify("item/completed", {
      threadId: "th",
      turnId: "t1",
      item: {
        ...started.item,
        status: "completed",
        mcpAppResourceUri: "ui://s/a.html",
        result,
      },
    });
    turn.notify("turn/completed", done("completed"));
    const state = turn.state();
    assert.deepEqual(
      state.status === "done" && state.items[0]?.type === "app" && state.items[0].part.output,
      result,
    );
  });
});

const interrupts = (calls: { method: string; params: unknown }[]) =>
  calls.filter((call) => call.method === "turn/interrupt");

describe("teardown before and after the turn id is known", () => {
  it("interrupt before turn/start answers is applied as soon as the id arrives", async () => {
    const { rpc, calls } = fake(60);
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
    await turn.interrupt();
    assert.equal(interrupts(calls).length, 0, "nothing to interrupt yet");
    await tick(120);
    assert.deepEqual(interrupts(calls), [
      { method: "turn/interrupt", params: { threadId: "th", turnId: "t1" } },
    ]);
  });

  it("release before the id ends the turn, interrupts on arrival and clears the timer", async () => {
    const { rpc, calls } = fake(60);
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined, 100);
    await turn.release();
    const state = turn.state();
    assert.equal(state.status === "done" && state.outcome.turnStatus, "interrupted");
    await tick(250); // past the 100ms turn timeout
    assert.equal(turn.state().status === "done" && turn.state(), state, "timer did not re-finish");
    assert.equal(interrupts(calls).length, 1);
    assert.deepEqual(interrupts(calls)[0]?.params, {
      threadId: "th",
      turnId: "t1",
    });
  });

  it("release after the id interrupts once and does not time out later", async () => {
    const { rpc, calls } = fake();
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined, 60);
    await tick();
    await turn.release();
    await tick(120);
    const state = turn.state();
    assert.equal(state.status === "done" && state.outcome.turnStatus, "interrupted");
    assert.equal(interrupts(calls).length, 1);
  });
});

describe("approvals across turn end", () => {
  it("turn end declines elicitations but leaves app-tool-call approvals pending", async () => {
    const { rpc } = fake();
    const approvals = createApprovals(5000);
    const turn = createTurn(rpc, "th", approvals, "go", undefined);
    const app = approvals.ask({
      kind: "app-tool-call",
      prompt: "p",
      server: "s",
      tool: "x",
    });
    const reply = turn.elicit({
      threadId: "th",
      serverName: "s",
      turnId: "t1",
      message: "ok?",
    });
    await tick();
    turn.notify("turn/completed", done("completed"));
    assert.equal((await reply).action, "decline");
    assert.deepEqual(
      approvals.list().map((entry) => entry.kind),
      ["app-tool-call"],
    );
    approvals.resolve(approvals.list()[0]?.id ?? "", "accept");
    assert.deepEqual(await app, { decision: "accept", by: "user" });
  });
});

describe("elicitation bounds", () => {
  it("rejects oversized tool_params without opening an approval", async () => {
    const { rpc } = fake();
    const approvals = createApprovals(5000);
    const turn = createTurn(rpc, "th", approvals, "go", undefined);
    await assert.rejects(
      turn.elicit({
        threadId: "th",
        serverName: "s",
        turnId: "t1",
        _meta: { tool_name: "x", tool_params: { blob: "a".repeat(5000) } },
      }),
      /too large/,
    );
    assert.deepEqual(approvals.list(), []);
    const small = turn.elicit({
      threadId: "th",
      serverName: "s",
      turnId: "t1",
      _meta: { tool_name: "x", tool_params: { n: 1 } },
    });
    await tick();
    assert.deepEqual(approvals.list()[0]?.arguments, { n: 1 });
    approvals.denyAll("session-ended");
    await small;
  });

  it("declines forms with required fields instead of accepting empty content", async () => {
    const { rpc } = fake();
    const approvals = createApprovals(5000);
    const turn = createTurn(rpc, "th", approvals, "go", undefined);
    const reply = await turn.elicit({
      threadId: "th",
      serverName: "s",
      turnId: "t1",
      requestedSchema: {
        type: "object",
        required: ["name"],
        properties: { name: {} },
      },
    });
    assert.deepEqual(reply, { action: "decline", content: null, _meta: null });
    assert.deepEqual(approvals.list(), []);
    turn.notify("turn/completed", done("completed"));
    const state = turn.state();
    assert.equal(state.status === "done" && state.outcome.approvals[0]?.by, "unsupported-form");
  });
});

describe("turn late and ambiguous events", () => {
  it("given a timeout before turn/start answers, then the turn is interrupted when the id arrives", async () => {
    const { rpc, calls } = fake(80);
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined, 20);
    await tick(40);
    assert.equal(turn.state().status, "done");
    await tick(100);
    assert.deepEqual(calls.at(-1), {
      method: "turn/interrupt",
      params: { threadId: "th", turnId: "t1" },
    });
    assert.equal(calls.filter((c) => c.method === "turn/start").length, 1);
  });

  it("given turn/start outcome unknown (disconnect/timeout), then the turn ends unknown; an RPC error is failed", async () => {
    for (const [message, status] of [
      ["x disconnected; outcome unknown", "unknown"],
      ["bad request", "failed"],
    ] as const) {
      const rpc = {
        request: async () => {
          throw new Error(message);
        },
      } as unknown as RpcClient;
      const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
      await tick();
      const state = turn.state();
      assert.equal(state.status === "done" && state.outcome.turnStatus, status);
    }
  });

  it("given a late elicitation after the turn ended, then it is declined and not queued", async () => {
    const { rpc } = fake();
    const approvals = createApprovals(1000);
    const turn = createTurn(rpc, "th", approvals, "go", undefined);
    await tick();
    turn.notify("turn/completed", done("completed"));
    const reply = await turn.elicit({
      threadId: "th",
      serverName: "s",
      turnId: "t1",
      message: "late?",
    });
    assert.equal((reply as { action: string }).action, "decline");
    assert.equal(approvals.list().length, 0);
  });
});

const text = (id: string, body: string, turnId = "t1") => ({
  threadId: "th",
  turnId,
  item: { type: "agentMessage", id, text: body },
});
const app = (id: string, turnId = "t1") => ({
  threadId: "th",
  turnId,
  item: {
    ...started.item,
    id,
    status: "completed",
    mcpAppResourceUri: "ui://s/a.html",
    result: { content: [], structuredContent: { id }, _meta: null },
  },
});

describe("turn correlation and ordered items", () => {
  it("given text and app items, then both are kept in native order by item id", async () => {
    const { rpc } = fake();
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
    await tick();
    turn.notify("item/completed", text("m1", "before"));
    turn.notify("item/completed", app("c1"));
    turn.notify("item/completed", text("m2", "after"));
    turn.notify("item/completed", text("m1", "before"));
    turn.notify("turn/completed", done("completed"));
    const state = turn.state();
    assert.equal(state.status, "done");
    if (state.status !== "done") return;
    assert.deepEqual(
      state.items.map((item) => (item.type === "text" ? item.text : item.part.toolCallId)),
      ["before", "c1", "after"],
    );
    assert.equal(state.outcome.toolStatus, "completed");
  });

  it("given a text-only turn, then the reply is an item and no tool outcome exists", async () => {
    const { rpc } = fake();
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
    await tick();
    turn.notify("item/completed", text("m1", "just words"));
    turn.notify("turn/completed", done("completed"));
    const state = turn.state();
    assert.equal(state.status === "done" && state.items.length, 1);
    assert.equal(state.status === "done" && state.outcome.toolStatus, undefined);
  });

  it("given events and a completion for another turn, then they are ignored", async () => {
    const { rpc } = fake();
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
    await tick();
    turn.notify("item/completed", text("old", "stale", "t0"));
    turn.notify("turn/completed", {
      threadId: "th",
      turn: { id: "t0", status: "completed" },
    });
    assert.equal(turn.state().status, "running");
    turn.notify("turn/completed", done("completed"));
    const state = turn.state();
    assert.deepEqual(state.status === "done" && state.items, []);
  });

  it("given notifications before turn/start answers, then they replay for the matching id only", async () => {
    const { rpc } = fake(40);
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
    turn.notify("item/completed", text("old", "stale", "t0"));
    turn.notify("turn/completed", {
      threadId: "th",
      turn: { id: "t0", status: "completed" },
    });
    turn.notify("item/completed", text("m1", "early"));
    turn.notify("turn/completed", done("completed"));
    assert.equal(turn.state().status, "running");
    await tick(80);
    const state = turn.state();
    assert.equal(state.status === "done" && state.outcome.turnStatus, "completed");
    assert.deepEqual(
      state.status === "done" && state.items.map((item) => item.type === "text" && item.text),
      ["early"],
    );
  });

  it("given deltas and token usage before turn/start answers, then they never fill the early buffer", async () => {
    const { rpc } = fake(500);
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
    for (let i = 0; i < 200; i++) turn.notify("item/agentMessage/delta", { delta: "x" });
    for (let i = 0; i < 200; i++) turn.notify("thread/tokenUsage/updated", {});
    assert.equal(turn.state().status, "running");
    await turn.release();
  });

  it("given an id that never arrives, then overflowing the early buffer fails closed as unknown", async () => {
    const { rpc } = fake(500);
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
    for (let i = 0; i < 65; i++) turn.notify("item/completed", text(`m${i}`, "x"));
    const state = turn.state();
    assert.equal(state.status === "done" && state.outcome.turnStatus, "unknown");
    await turn.release();
  });

  it("given an unbound (null or missing turnId) elicitation, then it is declined and never queued", async () => {
    const { rpc } = fake();
    const approvals = createApprovals(1000);
    const turn = createTurn(rpc, "th", approvals, "go", undefined);
    await tick();
    for (const turnId of [undefined, null]) {
      const reply = await turn.elicit({
        threadId: "th",
        serverName: "s",
        turnId,
      });
      assert.equal(reply.action, "decline");
    }
    assert.deepEqual(approvals.list(), []);
    await turn.release();
  });

  it("given a delayed null-turnId request arriving during a continuation turn, then it is declined", async () => {
    const approvals = createApprovals(1000);
    const first = createTurn(fake().rpc, "th", approvals, "one", undefined);
    await tick();
    first.notify("turn/completed", done("completed"));
    const second = createTurn(fake().rpc, "th", approvals, "two", undefined);
    await tick();
    const late = await second.elicit({
      threadId: "th",
      serverName: "s",
      turnId: null,
    });
    assert.equal(late.action, "decline");
    assert.deepEqual(approvals.list(), []);
    await second.release();
  });

  it("given an overflowing early buffer and then a valid start response, then exactly one interrupt and no replay", async () => {
    const { rpc, calls } = fake(60);
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
    for (let i = 0; i < 65; i++) turn.notify("item/completed", text(`m${i}`, "x"));
    turn.notify("turn/completed", done("completed"));
    await tick(120);
    const state = turn.state();
    assert.equal(state.status === "done" && state.outcome.turnStatus, "unknown");
    assert.deepEqual(state.status === "done" && state.items, []);
    assert.equal(calls.filter((call) => call.method === "turn/interrupt").length, 1);
    assert.equal(calls.filter((call) => call.method === "turn/start").length, 1);
    await turn.release();
    assert.equal(calls.filter((call) => call.method === "turn/interrupt").length, 1);
  });

  it("given more small items than the item cap before turn/start answers, then one interrupt and nothing published", async () => {
    const { rpc, calls } = fake(60);
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
    for (let i = 0; i <= MAX_TURN_ITEMS; i++) turn.notify("item/completed", text(`m${i}`, "x"));
    turn.notify("turn/completed", done("completed"));
    await tick(150);
    const state = turn.state();
    assert.equal(state.status === "done" && state.outcome.turnStatus, "unknown");
    assert.deepEqual(state.status === "done" && state.items, []);
    assert.equal(calls.filter((call) => call.method === "turn/interrupt").length, 1);
    await turn.release();
    assert.equal(calls.filter((call) => call.method === "turn/interrupt").length, 1);
  });

  it("given more items than the cap, or an oversized item, then the turn ends unknown and is interrupted once", async () => {
    for (const flood of ["count", "bytes"]) {
      const { rpc, calls } = fake();
      const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
      await tick();
      if (flood === "count")
        for (let i = 0; i <= MAX_TURN_ITEMS; i++) turn.notify("item/completed", text(`m${i}`, "x"));
      else turn.notify("item/completed", text("big", "x".repeat(MAX_RESPONSE_BYTES + 1)));
      turn.notify("turn/completed", done("completed"));
      await tick();
      const state = turn.state();
      assert.equal(state.status === "done" && state.outcome.turnStatus, "unknown");
      assert.deepEqual(state.status === "done" && state.items, []);
      assert.equal(calls.filter((call) => call.method === "turn/interrupt").length, 1);
    }
  });

  it("given elicitations for another turn, and this turn, then only the foreign one is declined", async () => {
    const { rpc } = fake();
    const approvals = createApprovals(1000);
    const turn = createTurn(rpc, "th", approvals, "go", undefined);
    await tick();
    const foreign = await turn.elicit({
      threadId: "th",
      serverName: "s",
      turnId: "t0",
    });
    assert.equal(foreign.action, "decline");
    assert.deepEqual(approvals.list(), []);
    const own = turn.elicit({ threadId: "th", serverName: "s", turnId: "t1" });
    await tick();
    const [pending] = approvals.list();
    assert.ok(pending);
    approvals.resolve(pending.id, "accept");
    assert.equal((await own).action, "accept");
    turn.notify("turn/completed", done("completed"));
  });
});

describe("turn live progress", () => {
  const delta = (delta: string, extra: Record<string, unknown> = {}) => ({
    threadId: "th",
    turnId: "t1",
    itemId: "m1",
    delta,
    ...extra,
  });
  const message = (text: string) => ({
    threadId: "th",
    turnId: "t1",
    item: { type: "agentMessage", id: "m1", text },
  });
  const liveText = (turn: ReturnType<typeof createTurn>) => {
    const state = turn.state();
    return state.status === "running" ? (state.text ?? []).map((entry) => entry.text) : [];
  };
  const open = async () => {
    const { rpc, calls } = fake();
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
    await tick();
    return { turn, calls };
  };

  it("given ordered deltas, then the running state shows them concatenated before completion", async () => {
    const { turn } = await open();
    turn.notify("item/agentMessage/delta", delta("Hel"));
    turn.notify("item/agentMessage/delta", delta("lo"));
    assert.deepEqual(liveText(turn), ["Hello"]);
    assert.equal(turn.state().status, "running");
  });

  it("given an authoritative item/completed, then the text is shown once and late deltas are ignored", async () => {
    const { turn } = await open();
    turn.notify("item/agentMessage/delta", delta("Hel"));
    turn.notify("item/completed", message("Hello"));
    turn.notify("item/agentMessage/delta", delta("lo"));
    assert.deepEqual(liveText(turn), ["Hello"]);
    turn.notify("turn/completed", done("completed"));
    const state = turn.state();
    assert.equal(state.status, "done");
    if (state.status !== "done") return;
    assert.deepEqual(state.items, [{ type: "text", id: "m1", text: "Hello" }]);
  });

  it("given deltas before turn/start answers, then they are dropped and the completed text stays authoritative", async () => {
    const { rpc } = fake(30);
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
    turn.notify("item/agentMessage/delta", delta("a"));
    turn.notify("item/completed", message("ab"));
    await tick(60);
    assert.deepEqual(liveText(turn), ["ab"]);
    turn.notify("turn/completed", done("completed"));
    const state = turn.state();
    assert.deepEqual(state.status === "done" && state.items, [
      { type: "text", id: "m1", text: "ab" },
    ]);
  });

  it("given foreign turn ids, malformed or reasoning events, then nothing is retained", async () => {
    const { turn } = await open();
    turn.notify("item/agentMessage/delta", delta("x", { turnId: "other" }));
    turn.notify("item/agentMessage/delta", {
      turnId: "t1",
      itemId: "m1",
      delta: 7,
    });
    turn.notify("item/reasoning/textDelta", delta("secret"));
    turn.notify("item/mcpToolCall/progress", {
      turnId: "t1",
      itemId: "unknown",
      message: "m",
    });
    assert.deepEqual(turn.state(), { status: "running", text: [], tools: [] });
  });

  it("given an oversize delta stream, then the turn fails closed with an interrupt", async () => {
    const { turn, calls } = await open();
    turn.notify("item/agentMessage/delta", delta("x".repeat(MAX_RESPONSE_BYTES + 1)));
    const state = turn.state();
    assert.equal(state.status, "done");
    if (state.status !== "done") return;
    assert.equal(state.outcome.turnStatus, "unknown");
    assert.deepEqual(state.items, []);
    await tick();
    assert.equal(calls.filter((call) => call.method === "turn/interrupt").length, 1);
  });

  it("given two ~600 KB completed messages in one turn, then the turn is not aborted", async () => {
    const { turn } = await open();
    const big = (id: string) => ({
      threadId: "th",
      turnId: "t1",
      item: { type: "agentMessage", id, text: "x".repeat(600_000) },
    });
    turn.notify("item/completed", big("a"));
    turn.notify("item/completed", big("b"));
    assert.equal(turn.state().status, "running");
    turn.notify("turn/completed", done("completed"));
    const state = turn.state();
    assert.equal(state.status === "done" && state.items.length, 2);
  });

  it("given a late item/started after item/completed, then the tool stays completed", async () => {
    const { turn } = await open();
    turn.notify("item/completed", { ...started, item: { ...started.item, status: "completed" } });
    turn.notify("item/started", started);
    assert.deepEqual(turn.state(), {
      status: "running",
      text: [],
      tools: [{ id: "i", tool: "x", status: "completed" }],
    });
  });

  it("given a tool start and repeated progress, then only the latest message is shown and it clears on completion", async () => {
    const { turn } = await open();
    turn.notify("item/started", started);
    const progress = (message: string) => ({
      threadId: "th",
      turnId: "t1",
      itemId: "i",
      message,
    });
    turn.notify("item/mcpToolCall/progress", progress("one"));
    turn.notify("item/mcpToolCall/progress", progress("two"));
    assert.deepEqual(turn.state(), {
      status: "running",
      text: [],
      tools: [{ id: "i", tool: "x", status: "running", message: "two" }],
    });
    turn.notify("item/completed", {
      ...started,
      item: { ...started.item, status: "completed" },
    });
    turn.notify("item/mcpToolCall/progress", progress("late"));
    assert.deepEqual(turn.state(), {
      status: "running",
      text: [],
      tools: [{ id: "i", tool: "x", status: "completed" }],
    });
  });

  it("given a settled turn, then live text is gone and late deltas change nothing", async () => {
    const { turn } = await open();
    turn.notify("item/agentMessage/delta", delta("partial"));
    turn.notify("turn/completed", done("interrupted"));
    turn.notify("item/agentMessage/delta", delta("more"));
    const state = turn.state();
    assert.equal(state.status, "done");
    if (state.status !== "done") return;
    assert.deepEqual(state.items, []);
  });
});
