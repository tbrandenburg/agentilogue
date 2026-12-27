import type { ThreadMessageLike } from "@assistant-ui/react";
import type { Approval } from "@/lib/agent/codex-app-server-spike/approvals";
import type { Poll } from "@/lib/agent/codex-app-server-spike/gateway";
import type { Part } from "@/lib/agent/codex-app-server-spike/turn";

type Content = Exclude<ThreadMessageLike["content"], string>[number];

export type View = {
  prompt?: string | undefined;
  /** Fixture mode returns the finished part directly instead of through a turn. */
  part?: Part | undefined;
  poll?: Poll | undefined;
  /** Every approval ever polled, in arrival order, so a resolved one stays visible as a receipt. */
  seen: readonly Approval[];
  /** Local user decisions by approval id; a vanished approval without one timed out or was cancelled. */
  answers: ReadonlyMap<string, boolean>;
  error?: string | undefined;
};

const approvalPart = (approval: Approval, view: View): Content => {
  const pending = view.poll?.approvals.some((open) => open.id === approval.id) ?? false;
  const answer = view.answers.get(approval.id);
  const args =
    typeof approval.arguments === "object" && approval.arguments !== null
      ? (approval.arguments as Record<string, never>)
      : {};
  return {
    type: "tool-call",
    toolCallId: approval.id,
    toolName: approval.tool ?? approval.server,
    args,
    argsText: JSON.stringify(args),
    approval: {
      id: approval.id,
      prompt: approval.prompt,
      ...(pending
        ? {}
        : answer === undefined
          ? { resolution: "expired" as const }
          : { approved: answer }),
    },
    ...(pending ? {} : { result: answer ? "Approved" : "Not approved" }),
  };
};

const outcomePart = (view: View): Content[] => {
  const turn = view.poll?.turn;
  if (turn?.status !== "done" || turn.part) return [];
  const outcome = turn.outcome;
  if (!outcome.toolStatus)
    return [
      {
        type: "text",
        text: `Codex turn ${outcome.turnStatus}: no MCP App was shown.`,
      },
    ];
  return [
    {
      type: "tool-call",
      toolCallId: "outcome",
      toolName: "MCP tool",
      args: {},
      result: outcome.toolError ?? `tool ${outcome.toolStatus}`,
      isError: true,
    },
  ];
};

const appPart = (part: Part): Content => ({
  type: "tool-call",
  toolCallId: part.toolCallId,
  toolName: part.toolName,
  args: {},
  result: part.output,
  mcp: { app: { resourceUri: part.resourceUri, serverId: part.serverId } },
});

// A pending approval must mark the message requires-action, or the Thread keeps its tool group collapsed.
const status = (view: View): NonNullable<ThreadMessageLike["status"]> =>
  (view.poll?.approvals.length ?? 0) > 0
    ? { type: "requires-action", reason: "tool-calls" }
    : isRunning(view)
      ? { type: "running" }
      : { type: "complete", reason: "stop" };

// Each poll is freshly parsed JSON. The app part is adopted once and then kept by reference: the MCP App
// bridge re-sends the tool result to the iframe whenever the result's identity changes, which would
// overwrite the app's own state on every poll.
export const applyPoll = (prev: View, poll: Poll): View => ({
  ...prev,
  poll,
  part: prev.part ?? (poll.turn?.status === "done" ? poll.turn.part : undefined),
  seen: [...prev.seen, ...poll.approvals.filter((a) => !prev.seen.some((s) => s.id === a.id))],
});

// Model-initiated approvals come before the app they gate; app-initiated ones come after it.
export const project = (view: View): ThreadMessageLike[] => {
  const part = view.part;
  const before = view.seen.filter((item) => item.kind === "elicitation");
  const after = view.seen.filter((item) => item.kind !== "elicitation");
  const content: Content[] = [
    ...before.map((item) => approvalPart(item, view)),
    ...(part ? [appPart(part)] : outcomePart(view)),
    ...after.map((item) => approvalPart(item, view)),
    ...(view.error ? [{ type: "text" as const, text: view.error }] : []),
  ];
  return [
    ...(view.prompt ? [{ id: "user", role: "user" as const, content: view.prompt }] : []),
    ...(content.length > 0
      ? [
          {
            id: "assistant",
            role: "assistant" as const,
            content,
            status: status(view),
          },
        ]
      : []),
  ];
};

export const isRunning = (view: View): boolean =>
  view.prompt !== undefined && view.poll?.turn?.status !== "done" && !view.error;
