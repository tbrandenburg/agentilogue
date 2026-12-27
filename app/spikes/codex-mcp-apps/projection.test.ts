import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRunning, project, type View } from "./projection";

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
    assert.deepEqual(assistant?.status, { type: "requires-action", reason: "tool-calls" });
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
    assert.deepEqual(first?.mcp, { app: { resourceUri: "ui://x", serverId: "fixture" } });
    assert.deepEqual(first?.result, { content: [] });
  });

  it("says so when no tool and no app appeared", () => {
    const text = parts(project({ ...base, prompt: "x", ...finished(undefined) })[1])[0]?.text;
    assert.match(String(text), /no MCP App was shown/);
  });
});
