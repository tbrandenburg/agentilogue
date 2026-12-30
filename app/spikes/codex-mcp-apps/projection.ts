import type { ThreadMessageLike } from "@assistant-ui/react";
import type { Approval } from "@/lib/agent/codex-app-server-spike/approvals";
import type { Poll } from "@/lib/agent/codex-app-server-spike/gateway";
import type { Item, Live, TurnOutcome } from "@/lib/agent/codex-app-server-spike/turn";

type Content = Exclude<ThreadMessageLike["content"], string>[number];

export type TurnView = {
  /** Server-owned turn sequence; 0 is the fixture session. */
  seq: number;
  prompt?: string | undefined;
  /** Frozen with `outcome` when the turn settles, so widget identity never changes afterwards. */
  items: readonly Item[];
  outcome?: TurnOutcome | undefined;
  /** Latest bounded progress of the running turn; dropped when the turn settles. */
  live?: Live | undefined;
  /** Approvals first seen while this turn was current, in arrival order, so a resolved one stays visible. */
  seen: readonly Approval[];
};
export type View = {
  turns: readonly TurnView[];
  poll?: Poll | undefined;
  /** App-initiated approvals: the stock renderer gives no widget origin, so they belong to the session. */
  ops: readonly Approval[];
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

const outcomePart = (turn: TurnView): Content[] => {
  const outcome = turn.outcome;
  if (!outcome || turn.items.some((item) => item.type === "app")) return [];
  if (outcome.toolStatus)
    return [
      {
        type: "tool-call",
        toolCallId: `outcome-${turn.seq}`,
        toolName: "MCP tool",
        args: {},
        result: outcome.toolError ?? `tool ${outcome.toolStatus}`,
        isError: true,
      },
    ];
  return turn.items.length > 0
    ? []
    : [
        {
          type: "text",
          text: `Codex turn ${outcome.turnStatus}: no MCP App was shown.`,
        },
      ];
};

const itemPart = (item: Item): Content =>
  item.type === "text"
    ? { type: "text", text: item.text }
    : {
        type: "tool-call",
        toolCallId: item.part.toolCallId,
        toolName: item.part.toolName,
        args: {},
        result: item.part.output,
        mcp: {
          app: {
            resourceUri: item.part.resourceUri,
            serverId: item.part.serverId,
          },
        },
      };

const livePart = (live: Live): Content[] => [
  ...live.text.map((entry): Content => ({ type: "text", text: entry.text })),
  ...live.tools.map((tool): Content => ({
    type: "tool-call",
    toolCallId: tool.id,
    toolName: tool.tool,
    args: {},
    ...(tool.status === "running"
      ? {}
      : { result: tool.status, isError: tool.status === "failed" }),
    ...(tool.message ? { argsText: tool.message } : {}),
  })),
];

const limitReached = (view: View) =>
  view.poll !== undefined &&
  view.poll.maxTurns > 0 &&
  view.poll.seq >= view.poll.maxTurns &&
  !isRunning(view);

const settledTurn = (turn: TurnView | undefined) => turn?.outcome !== undefined || turn?.seq === 0;

// A deterministic rejection (nothing started) removes the optimistic turn so the composer is usable again.
export const rollbackTurn = (view: View, seq: number): View => ({
  ...view,
  turns: view.turns.filter((turn) => turn.seq !== seq || turn.prompt === undefined),
});

export const isRunning = (view: View): boolean => {
  const last = view.turns.at(-1);
  return last?.prompt !== undefined && !settledTurn(last) && !view.error;
};

// The next prompt is allowed only after the server reports a trustworthy terminal state for exactly the
// turn this view has settled; an error, expiry or unknown outcome never re-enables the composer.
export const canSendNext = (view: View): boolean => {
  const last = view.turns.at(-1);
  if (view.error) return false;
  if (!last) return true;
  return (
    last.seq > 0 &&
    last.outcome !== undefined &&
    view.poll?.canContinue === true &&
    view.poll.seq === last.seq &&
    view.poll.seq < view.poll.maxTurns
  );
};

// Each poll is freshly parsed JSON. A turn is settled once and then kept by reference: the MCP App
// bridge re-sends the tool result to the iframe whenever the result's identity changes, which would
// overwrite the app's own state on every poll. Polls older than the current turn are ignored.
export const applyPoll = (prev: View, poll: Poll): View => {
  const last = prev.turns.at(-1);
  if (last && poll.seq < last.seq) return prev;
  const known = new Set([...prev.turns.flatMap((turn) => turn.seen), ...prev.ops].map((a) => a.id));
  const fresh = poll.approvals.filter((a) => !known.has(a.id));
  // Only a model elicitation is bound (by native turn id) to the current turn; an app call may come from
  // any earlier widget, so it is never attributed to whichever turn happens to be latest.
  const ops = fresh.filter((a) => a.kind !== "elicitation");
  const turns: TurnView[] =
    last && last.seq === poll.seq
      ? [...prev.turns]
      : [...prev.turns, { seq: poll.seq, items: [], seen: [] }];
  const current = turns.at(-1);
  if (!current) return prev;
  const open = current.outcome === undefined ? poll.turn : undefined;
  const done = open?.status === "done" ? open : undefined;
  const live =
    open?.status === "running" ? { text: open.text ?? [], tools: open.tools ?? [] } : undefined;
  turns[turns.length - 1] = {
    ...current,
    seen: [...current.seen, ...fresh.filter((a) => a.kind === "elicitation")],
    ...(done ? { items: done.items, outcome: done.outcome, live: undefined } : {}),
    ...(live
      ? {
          live: JSON.stringify(live) === JSON.stringify(current.live) ? current.live : live,
        }
      : {}),
  };
  return { ...prev, poll, turns, ops: [...prev.ops, ...ops] };
};

const turnMessages = (turn: TurnView, view: View, isLast: boolean): ThreadMessageLike[] => {
  const content: Content[] = [
    ...turn.seen.map((item) => approvalPart(item, view)),
    ...turn.items.map(itemPart),
    ...(turn.live && !turn.outcome ? livePart(turn.live) : []),
    ...outcomePart(turn),
    ...(isLast && view.error ? [{ type: "text" as const, text: view.error }] : []),
    ...(isLast && limitReached(view)
      ? [
          {
            type: "text" as const,
            text: `Conversation limit reached (${view.poll?.maxTurns} turns). Start a new chat to continue.`,
          },
        ]
      : []),
  ];
  const requiresAction = turn.seen.some((a) =>
    view.poll?.approvals.some((open) => open.id === a.id),
  );
  const status: NonNullable<ThreadMessageLike["status"]> = requiresAction
    ? { type: "requires-action", reason: "tool-calls" }
    : isLast && isRunning(view)
      ? { type: "running" }
      : { type: "complete", reason: "stop" };
  return [
    ...(turn.prompt
      ? [
          {
            id: `user-${turn.seq}`,
            role: "user" as const,
            content: turn.prompt,
          },
        ]
      : []),
    ...(content.length > 0
      ? [
          {
            id: `assistant-${turn.seq}`,
            role: "assistant" as const,
            content,
            status,
          },
        ]
      : []),
  ];
};

const opsMessage = (view: View): ThreadMessageLike[] =>
  view.ops.length === 0
    ? []
    : [
        {
          id: "session-approvals",
          role: "assistant",
          content: view.ops.map((item) => approvalPart(item, view)),
          status: view.ops.some((a) => view.poll?.approvals.some((open) => open.id === a.id))
            ? { type: "requires-action", reason: "tool-calls" }
            : { type: "complete", reason: "stop" },
        },
      ];

export const project = (view: View): ThreadMessageLike[] => [
  ...view.turns.flatMap((turn, index) => turnMessages(turn, view, index === view.turns.length - 1)),
  ...opsMessage(view),
];
