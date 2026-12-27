import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RpcClient } from "./client";
import { createApprovals } from "./approvals";
import { DISCONNECTED, createTurn } from "./turn";

// State machine only: notifications are fed by hand. The same paths run against the real
// `codex app-server` in gateway.auth.test.ts (opt-in, needs model access).
const fake = () => {
  const calls: { method: string; params: unknown }[] = [];
  const rpc = {
    request: async (method: string, params: unknown) => {
      calls.push({ method, params });
      return method === "turn/start" ? { turn: { id: "t1" } } : {};
    },
  } as unknown as RpcClient;
  return { rpc, calls };
};
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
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
  });
});
