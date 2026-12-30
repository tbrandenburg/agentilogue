import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Poll } from "@/lib/agent/codex-app-server-spike/gateway";
import type { Item, TurnOutcome } from "@/lib/agent/codex-app-server-spike/turn";
import {
  applyPoll,
  canSendNext,
  isRunning,
  project,
  rollbackTurn,
  type TurnView,
  type View,
} from "./projection";

type Loose = {
  approval?: { id?: string; approved?: boolean; resolution?: string };
  result?: unknown;
  isError?: boolean;
  mcp?: unknown;
  text?: string;
};
const parts = (message: ReturnType<typeof project>[number] | undefined): Loose[] =>
  Array.isArray(message?.content) ? (message.content as unknown as Loose[]) : [];

const turn = (seq: number, extra: Partial<TurnView> = {}): TurnView => ({
  seq,
  prompt: `q${seq}`,
  items: [],
  seen: [],
  ...extra,
});
const base: View = { turns: [turn(1)], ops: [], answers: new Map() };
const elicitation = {
  id: "a1",
  kind: "elicitation" as const,
  prompt: "Allow?",
  server: "fixture",
  tool: "show_counter",
};
const outcome = (
  toolStatus?: "unknown" | "failed" | "completed",
  toolError?: string,
  turnStatus = "completed",
): TurnOutcome => ({
  turnStatus,
  toolStatus,
  toolError,
  approvals: [],
  uriSource: undefined,
});
const running = (seq: number, approvals: Poll["approvals"] = []): Poll => ({
  approvals,
  turn: { status: "running" },
  seq,
  canContinue: false,
  maxTurns: 8,
});
const doneAt = (seq: number, items: Item[], out = outcome()): Poll => ({
  approvals: [],
  turn: { status: "done", outcome: out, items },
  seq,
  canContinue: true,
  maxTurns: 8,
});
const app = (id: string): Item => ({
  type: "app",
  part: {
    toolCallId: id,
    toolName: "show_counter",
    serverId: "fixture",
    resourceUri: "ui://x",
    text: "[]",
    output: { content: [], id },
  },
});
const reply = (id: string, text: string): Item => ({ type: "text", id, text });

describe("codex thread projection", () => {
  it("marks a pending approval requires-action with no result", () => {
    const view = applyPoll(base, running(1, [elicitation]));
    const assistant = project(view)[1];
    assert.deepEqual(assistant?.status, {
      type: "requires-action",
      reason: "tool-calls",
    });
    assert.equal(parts(assistant)[0]?.approval?.id, "a1");
    assert.equal(parts(assistant)[0]?.result, undefined);
    assert.equal(isRunning(view), true);
  });

  it("keeps answered and vanished approvals as receipts", () => {
    const pending = applyPoll(base, running(1, [elicitation]));
    const answered = applyPoll({ ...pending, answers: new Map([["a1", false]]) }, running(1));
    assert.equal(parts(project(answered)[1])[0]?.approval?.approved, false);
    assert.equal(parts(project(answered)[1])[0]?.result, "Not approved");
    const gone = parts(project(applyPoll(pending, running(1)))[1])[0];
    assert.equal(gone?.approval?.resolution, "expired");
    assert.equal(gone?.approval?.id, "a1");
  });

  it("renders an unknown tool outcome as an error, not success", () => {
    const view = applyPoll(
      base,
      doneAt(1, [], outcome("unknown", "interrupted - outcome unknown", "interrupted")),
    );
    const part = parts(project(view)[1])[0];
    assert.equal(part?.isError, true);
    assert.match(String(part?.result), /outcome unknown/);
    assert.equal(isRunning(view), false);
  });

  it("says so when no tool, no app and no text appeared", () => {
    const view = applyPoll(base, doneAt(1, [], outcome(undefined, undefined, "interrupted")));
    assert.match(String(parts(project(view)[1])[0]?.text), /no MCP App was shown/);
  });

  it("renders a text-only reply as the assistant's text, not as an app or an error", () => {
    const view = applyPoll(base, doneAt(1, [reply("m", "forty-two")]));
    assert.deepEqual(parts(project(view)[1]), [{ type: "text", text: "forty-two" }]);
  });

  it("renders text and app items in native order, apps as mcp parts carrying the result", () => {
    const view = applyPoll(base, doneAt(1, [reply("m1", "see"), app("c1"), reply("m2", "done")]));
    const content = parts(project(view)[1]);
    assert.equal(content[0]?.text, "see");
    assert.deepEqual(content[1]?.mcp, {
      app: { resourceUri: "ui://x", serverId: "fixture" },
    });
    assert.equal(content[2]?.text, "done");
  });
});

describe("codex multi-turn projection", () => {
  const settled = applyPoll(base, doneAt(1, [app("c1")]));
  const second: View = { ...settled, turns: [...settled.turns, turn(2)] };

  it("given a rejected continue, when the optimistic turn is rolled back, then the composer is usable again", () => {
    assert.equal(canSendNext(second), false);
    const rolled = rollbackTurn(second, 2);
    assert.deepEqual(
      rolled.turns.map((t) => t.seq),
      [1],
    );
    assert.equal(canSendNext(rolled), true);
    assert.equal(rollbackTurn(settled, 1).turns.length, 0);
  });

  it("uses stable per-turn message ids and keeps earlier turns when a follow-up appends", () => {
    const first = project(settled).map((m) => m.id);
    const after = project(applyPoll(second, running(2)));
    assert.deepEqual(first, ["user-1", "assistant-1"]);
    assert.deepEqual(
      after.map((m) => m.id),
      ["user-1", "assistant-1", "user-2"],
    );
    const next = project(applyPoll(second, doneAt(2, [reply("m", "more"), app("c2")])));
    assert.deepEqual(
      next.map((m) => m.id),
      ["user-1", "assistant-1", "user-2", "assistant-2"],
    );
  });

  it("keeps the first widget's result identity and ignores rolled-back polls", () => {
    const before = project(settled)[1];
    const resultBefore = parts(before)[0]?.result;
    const forward = applyPoll(second, doneAt(2, [app("c2")]));
    const rolledBack = applyPoll(forward, doneAt(1, [app("c1-again")]));
    assert.equal(rolledBack, forward);
    assert.equal(parts(project(forward)[1])[0]?.result, resultBefore);
    const replay = applyPoll(forward, doneAt(2, [app("c2-different")]));
    assert.equal(replay.turns[1]?.items, forward.turns[1]?.items);
    assert.notEqual(parts(project(forward)[3])[0]?.result, resultBefore);
  });

  it("does not resurrect an approval or attach it to a later turn", () => {
    const pending = applyPoll(base, running(1, [elicitation]));
    const answered = applyPoll(
      { ...pending, answers: new Map([["a1", true]]) },
      doneAt(1, [app("c1")]),
    );
    const next = applyPoll({ ...answered, turns: [...answered.turns, turn(2)] }, running(2));
    assert.deepEqual(
      next.turns.map((t) => t.seen.length),
      [1, 0],
    );
    assert.equal(parts(project(next)[1])[0]?.approval?.approved, true);
    assert.equal(
      project(next).some((m) => m.id === "assistant-2" && parts(m).some((p) => p.approval)),
      false,
    );
  });

  it("enables the composer only after the exact current turn settled and the server says continue", () => {
    assert.equal(canSendNext({ turns: [], ops: [], answers: new Map() }), true);
    assert.equal(canSendNext(base), false);
    assert.equal(canSendNext(applyPoll(base, running(1))), false);
    assert.equal(canSendNext(settled), true);
    assert.equal(canSendNext(second), false);
    assert.equal(canSendNext(applyPoll(second, doneAt(1, []))), false);
    assert.equal(canSendNext({ ...settled, error: "Codex session ended" }), false);
    const unsafe = applyPoll(base, {
      ...doneAt(1, [], outcome(undefined, undefined, "timed-out")),
      canContinue: false,
      maxTurns: 8,
    });
    assert.equal(canSendNext(unsafe), false);
  });

  it("given an app approval first seen after a newer turn started, then it is session-level, not that turn's", () => {
    const appCall = {
      ...elicitation,
      id: "op1",
      kind: "app-tool-call" as const,
    };
    const view = applyPoll(second, running(2, [appCall]));
    assert.deepEqual(view.turns[1]?.seen, []);
    assert.deepEqual(
      view.ops.map((a) => a.id),
      ["op1"],
    );
    assert.equal(view.turns[0], second.turns[0]);
    const messages = project(view);
    assert.deepEqual(
      messages.map((m) => m.id),
      ["user-1", "assistant-1", "user-2", "session-approvals"],
    );
    assert.equal(parts(messages.at(-1))[0]?.approval?.id, "op1");
  });

  it("given the conversation limit, then the composer stays off and the thread says why without evicting widgets", () => {
    const full = applyPoll(settled, {
      ...doneAt(1, [app("c1")]),
      seq: 1,
      maxTurns: 1,
    });
    assert.equal(canSendNext(full), false);
    const messages = project(full);
    assert.deepEqual(
      messages.map((m) => m.id),
      ["user-1", "assistant-1"],
    );
    const content = parts(messages[1]);
    assert.ok(content.some((part) => part.mcp));
    assert.match(String(content.at(-1)?.text), /Conversation limit reached \(1 turns\)/);
  });

  it("adopts a turn the server reports beyond the optimistic one instead of dropping it", () => {
    const view = applyPoll(settled, doneAt(2, [reply("m", "late")]));
    assert.deepEqual(
      view.turns.map((t) => t.seq),
      [1, 2],
    );
    assert.equal(parts(project(view).at(-1))[0]?.text, "late");
  });

  it("accumulates seen approvals once, in arrival order", () => {
    const next = applyPoll(applyPoll(base, running(1, [elicitation])), running(1, [elicitation]));
    assert.deepEqual(
      next.turns[0]?.seen.map((a) => a.id),
      ["a1"],
    );
  });

  describe("live progress", () => {
    const live = (
      seq: number,
      text: string[] = [],
      tools: { id: string; status: "running" | "completed" }[] = [],
    ): Poll => ({
      ...running(seq),
      turn: {
        status: "running",
        text: text.map((t, i) => ({ id: `m${i}`, text: t })),
        tools: tools.map((t) => ({ ...t, tool: "show_counter" })),
      },
    });

    it("given deltas in running polls, then the same assistant message grows while still running", () => {
      const first = applyPoll(base, live(1, ["Hel"]));
      const second = applyPoll(first, live(1, ["Hello"]));
      assert.equal(project(first)[1]?.id, "assistant-1");
      assert.equal(project(second)[1]?.id, "assistant-1");
      assert.deepEqual(parts(project(second)[1]), [{ type: "text", text: "Hello" }]);
      assert.deepEqual(project(second)[1]?.status, { type: "running" });
    });

    it("given an unchanged poll, then the live object keeps its identity", () => {
      const first = applyPoll(base, live(1, ["Hel"]));
      assert.equal(applyPoll(first, live(1, ["Hel"])).turns[0]?.live, first.turns[0]?.live);
    });

    it("given the final poll, then the authoritative text is shown once with no live residue", () => {
      const view = applyPoll(applyPoll(base, live(1, ["Hel"])), doneAt(1, [reply("m0", "Hello")]));
      assert.deepEqual(parts(project(view)[1]), [{ type: "text", text: "Hello" }]);
      assert.equal(view.turns[0]?.live, undefined);
      assert.equal(applyPoll(view, live(1, ["stale"])).turns[0]?.live, undefined);
    });

    it("given a running tool then completion, then the call is pending first and never stale after settling", () => {
      const running1 = applyPoll(base, live(1, [], [{ id: "c1", status: "running" }]));
      assert.equal(parts(project(running1)[1])[0]?.result, undefined);
      const settled = applyPoll(running1, doneAt(1, [app("c1")]));
      assert.equal(parts(project(settled)[1]).length, 1);
      assert.notEqual(parts(project(settled)[1])[0]?.mcp, undefined);
    });

    it("given a next turn with progress, then the previous turn and its widget keep identity", () => {
      const first = applyPoll(base, doneAt(1, [app("c1")]));
      const before = project(first)[1];
      const next = applyPoll(
        { ...first, turns: [...first.turns, turn(2)] },
        live(2, ["thinking aloud"]),
      );
      assert.equal(next.turns[0], first.turns[0]);
      assert.equal(parts(project(next)[1])[0]?.result, parts(before)[0]?.result);
      assert.deepEqual(parts(project(next)[3]), [{ type: "text", text: "thinking aloud" }]);
    });

    it("given a stale poll from an earlier turn, then it cannot mutate the view", () => {
      const view = applyPoll(applyPoll(base, doneAt(1, [])), live(2, ["new"]));
      assert.equal(applyPoll(view, live(1, ["old"])), view);
    });

    it("given live progress, then no approval is created or resurrected", () => {
      const view = applyPoll(base, live(1, ["Allow? yes"], [{ id: "c1", status: "running" }]));
      assert.deepEqual(view.turns[0]?.seen, []);
      assert.deepEqual(view.ops, []);
      assert.equal(
        parts(project(view)[1]).some((part) => part.approval),
        false,
      );
    });
  });
});
