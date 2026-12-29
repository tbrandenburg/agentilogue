import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RpcClient } from "./client";
import { createApprovals } from "./approvals";
import { DISCONNECTED, createTurn } from "./turn";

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
  item: {
    type: "mcpToolCall",
    id: "i",
    server: "s",
    tool: "x",
    status: "inProgress",
    result: null,
  },
};
const done = (status: string) => ({ threadId: "th", turn: { status } });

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
    assert.equal(state.part, undefined);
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
      turn.notify("item/started", started);
      const elicitation = turn.elicit({
        threadId: "th",
        serverName: "s",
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
    turn.notify("item/completed", {
      threadId: "th",
      item: {
        ...started.item,
        status: "completed",
        mcpAppResourceUri: "ui://s/a.html",
        result: { content: [], structuredContent: { n: 1 }, _meta: null },
      },
    });
    turn.notify("turn/completed", done("completed"));
    const state = turn.state();
    assert.equal(state.status === "done" && state.part?.resourceUri, "ui://s/a.html");
    assert.deepEqual(state.status === "done" && state.part?.output, {
      content: [],
      structuredContent: { n: 1 },
    });
  });
  it("preserves present result metadata", () => {
    const { rpc } = fake();
    const turn = createTurn(rpc, "th", createApprovals(1000), "go", undefined);
    const result = { content: [], structuredContent: { n: 1 }, _meta: { example: true } };
    turn.notify("item/completed", {
      threadId: "th",
      item: {
        ...started.item,
        status: "completed",
        mcpAppResourceUri: "ui://s/a.html",
        result,
      },
    });
    turn.notify("turn/completed", done("completed"));
    const state = turn.state();
    assert.deepEqual(state.status === "done" && state.part?.output, result);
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
        _meta: { tool_name: "x", tool_params: { blob: "a".repeat(5000) } },
      }),
      /too large/,
    );
    assert.deepEqual(approvals.list(), []);
    const small = turn.elicit({
      threadId: "th",
      serverName: "s",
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
      message: "late?",
    });
    assert.equal((reply as { action: string }).action, "decline");
    assert.equal(approvals.list().length, 0);
  });
});
