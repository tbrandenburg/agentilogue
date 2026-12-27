import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyPoll, isRunning, project, type View } from "./projection";

type Loose = {
  approval?: { id?: string; approved?: boolean; resolution?: string };
  result?: unknown;
  isError?: boolean;
  mcp?: unknown;
  text?: string;
};
const parts = (message: ReturnType<typeof project>[number] | undefined): Loose[] =>
  Array.isArray(message?.content) ? (message.content as unknown as Loose[]) : [];

const base: View = { seen: [], answers: new Map() };
const elicitation = {
  id: "a1",
  kind: "elicitation" as const,
  prompt: "Allow?",
  server: "fixture",
  tool: "show_counter",
};
const finished = (toolStatus: "unknown" | "failed" | undefined, toolError?: string) => ({
  poll: {
    approvals: [],
    turn: {
      status: "done" as const,
      outcome: {
        turnStatus: "interrupted",
        toolStatus,
        toolError,
        approvals: [],
        uriSource: undefined,
      },
    },
  },
});

describe("codex thread projection", () => {
  it("marks a pending approval requires-action with no result", () => {
    const view: View = {
      ...base,
      prompt: "go",
      seen: [elicitation],
      poll: { approvals: [elicitation], turn: { status: "running" } },
    };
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
    const answered = project({
      ...base,
      seen: [elicitation],
      answers: new Map([["a1", false]]),
      poll: { approvals: [], turn: { status: "running" } },
    });
    assert.equal(parts(answered[0])[0]?.approval?.approved, false);
    assert.equal(parts(answered[0])[0]?.result, "Not approved");
    const expired = project({
      ...base,
      seen: [elicitation],
      poll: { approvals: [], turn: undefined },
    });
    assert.equal(parts(expired[0])[0]?.approval?.resolution, "expired");
  });

  it("renders an unknown tool outcome as an error, not success", () => {
    const view: View = {
      ...base,
      prompt: "go",
      ...finished("unknown", "interrupted - outcome unknown"),
    };
    const part = parts(project(view)[1])[0];
    assert.equal(part?.isError, true);
    assert.match(String(part?.result), /outcome unknown/);
    assert.equal(isRunning(view), false);
  });

  it("renders a finished part as an mcp app carrying the tool result", () => {
    const part = {
      toolCallId: "t",
      toolName: "show_counter",
      serverId: "fixture",
      resourceUri: "ui://x",
      text: "[]",
      output: { content: [] },
    };
    const first = parts(project({ ...base, part })[0])[0];
    assert.deepEqual(first?.mcp, {
      app: { resourceUri: "ui://x", serverId: "fixture" },
    });
    assert.deepEqual(first?.result, { content: [] });
  });

  it("says so when no tool and no app appeared", () => {
    const text = parts(project({ ...base, prompt: "x", ...finished(undefined) })[1])[0]?.text;
    assert.match(String(text), /no MCP App was shown/);
  });

  it("keeps the app part's identity across later polls so the iframe is not re-notified", () => {
    const part = {
      toolCallId: "t",
      toolName: "show_counter",
      serverId: "fixture",
      resourceUri: "ui://x",
      text: "[]",
      output: { content: [] },
    };
    const poll = () => ({
      approvals: [],
      turn: { ...finished(undefined).poll.turn, part: structuredClone(part) },
    });
    const first = applyPoll(base, poll());
    const second = applyPoll(first, poll());
    assert.equal(first.part?.toolCallId, "t");
    assert.equal(second.part, first.part);
    const output = parts(project({ ...second, prompt: "x" })[1])[0]?.result;
    assert.equal(output, first.part?.output);
    assert.equal(parts(project(applyPoll(base, { approvals: [], turn: undefined }))[0]).length, 0);
  });

  it("accumulates seen approvals once, in arrival order", () => {
    const next = applyPoll(applyPoll(base, { approvals: [elicitation], turn: undefined }), {
      approvals: [elicitation],
      turn: undefined,
    });
    assert.deepEqual(
      next.seen.map((a) => a.id),
      ["a1"],
    );
    assert.equal(next.part, undefined);
  });

  it("keeps the user's answer as the receipt when a later poll omits the approval", () => {
    const pending = applyPoll(base, { approvals: [elicitation], turn: undefined });
    const answered = { ...pending, answers: new Map([["a1", false]]) };
    const after = applyPoll(answered, { approvals: [], turn: undefined });
    const content = parts(project(after)[0])[0];
    assert.equal(content?.approval?.approved, false);
    assert.equal(content?.approval?.resolution, undefined);
    assert.equal(content?.result, "Not approved");
    assert.deepEqual(
      after.seen.map((a) => a.id),
      ["a1"],
    );
    const approved = applyPoll(
      { ...pending, answers: new Map([["a1", true]]) },
      {
        approvals: [],
        turn: undefined,
      },
    );
    assert.equal(parts(project(approved)[0])[0]?.result, "Approved");
  });

  it("reports expired only when an approval vanishes without a user answer", () => {
    const pending = applyPoll(base, { approvals: [elicitation], turn: undefined });
    const gone = parts(project(applyPoll(pending, { approvals: [], turn: undefined }))[0])[0];
    assert.equal(gone?.approval?.resolution, "expired");
    assert.equal(gone?.approval?.approved, undefined);
    assert.equal(gone?.approval?.id, "a1");
  });
});
