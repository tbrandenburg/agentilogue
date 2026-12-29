import { z } from "zod";
import type { RpcClient } from "./client";
import type { Approvals, DecidedBy, Decision } from "./approvals";
import { Denied, TurnStarted, capped } from "./policy";

const McpToolCallItem = z.object({
  type: z.literal("mcpToolCall"),
  id: z.string(),
  server: z.string(),
  tool: z.string(),
  status: z.string(),
  mcpAppResourceUri: z.string().nullish(),
  mcpAppUi: z.object({ resourceUri: z.string() }).nullish(),
  result: z
    .object({
      content: z.array(z.unknown()),
      structuredContent: z.unknown(),
      _meta: z.unknown(),
    })
    .nullish(),
  error: z.object({ message: z.string() }).nullish(),
});
const ItemNote = z.object({ item: z.object({ type: z.string() }).loose() });
const TurnCompleted = z.object({ turn: z.object({ status: z.string() }) });
export const Elicitation = z.object({
  threadId: z.string(),
  serverName: z.string(),
  requestedSchema: z
    .object({ required: z.array(z.string()).optional() })
    .loose()
    .nullish(),
  message: z.string().optional(),
  _meta: z
    .object({
      codex_approval_kind: z.string().optional(),
      tool_name: z.string().optional(),
      tool_params: z.unknown().optional(),
    })
    .nullish(),
});

export const DISCONNECTED = "app-server/disconnected";
export const TURN_TIMEOUT_MS = 90_000;
export const MAX_APPROVAL_ARGUMENT_BYTES = 4096;

export type TurnOutcome = {
  /** Codex turn status, or "disconnected" / "timed-out" when no turn/completed arrived. */
  turnStatus: string;
  /** "unknown" = the tool call started but no completion event was ever seen. */
  toolStatus: "completed" | "failed" | "unknown" | undefined;
  toolError: string | undefined;
  approvals: {
    kind: string | undefined;
    tool: string | undefined;
    decision: Decision;
    by: DecidedBy;
  }[];
  uriSource: "mcpAppUi" | "mcpAppResourceUri" | undefined;
};
export type Part = {
  toolCallId: string;
  toolName: string;
  serverId: string;
  resourceUri: string;
  text: string;
  output: unknown;
};
export type TurnState =
  | { status: "running" }
  | { status: "done"; outcome: TurnOutcome; part?: Part };

// One model turn on a thread owned by a session. Elicitations (Codex's model-initiated approvals) are
// surfaced through the session's pending-approval store; the turn never answers them itself.
export const createTurn = (
  rpc: RpcClient,
  threadId: string,
  approvals: Approvals,
  prompt: string,
  model: string | undefined,
  timeoutMs = TURN_TIMEOUT_MS,
) => {
  const decided: TurnOutcome["approvals"] = [];
  let item: z.infer<typeof McpToolCallItem> | undefined;
  let turnId: string | undefined;
  let state: TurnState = { status: "running" };
  let stopRequested = false;
  // Before turn/start has answered there is nothing to interrupt yet: remember it and do it on arrival.
  const interrupt = async () => {
    if (state.status === "done") return;
    if (!turnId) {
      stopRequested = true;
      return;
    }
    await rpc.request("turn/interrupt", { threadId, turnId });
  };
  const finish = (turnStatus: string) => {
    if (state.status === "done") return;
    clearTimeout(timer);
    // only Codex's own requests belong to the turn; app-initiated approvals outlive it
    approvals.denyAll("turn-ended", "elicitation");
    const uri = item?.mcpAppUi?.resourceUri ?? item?.mcpAppResourceUri ?? undefined;
    const toolStatus =
      item?.status === "completed" || item?.status === "failed"
        ? item.status
        : item
          ? "unknown"
          : undefined;
    const outcome: TurnOutcome = {
      turnStatus,
      toolStatus,
      toolError:
        toolStatus === "unknown"
          ? `${turnStatus === "completed" ? "no completion event" : turnStatus} - outcome unknown`
          : item?.error?.message,
      approvals: decided,
      uriSource: item?.mcpAppUi
        ? "mcpAppUi"
        : item?.mcpAppResourceUri
          ? "mcpAppResourceUri"
          : undefined,
    };
    const ok = turnStatus === "completed" && item?.status === "completed" && item.result && uri;
    state = {
      status: "done",
      outcome,
      ...(ok && item?.result
        ? {
            part: {
              toolCallId: item.id,
              toolName: item.tool,
              serverId: item.server,
              resourceUri: uri,
              text: JSON.stringify(item.result.content),
              // Codex serializes absent metadata as null; MCP notifications require it omitted.
              output: {
                content: item.result.content,
                structuredContent: item.result.structuredContent,
                ...(item.result._meta == null ? {} : { _meta: item.result._meta }),
              },
            },
          }
        : {}),
    };
    // timeout before the id is known: interrupt on arrival, as for an explicit stop
    if (turnStatus === "timed-out") {
      stopRequested = true;
      if (turnId) void rpc.request("turn/interrupt", { threadId, turnId }).catch(() => undefined);
    }
  };
  const timer = setTimeout(() => finish("timed-out"), timeoutMs);
  void rpc
    .request("turn/start", {
      threadId,
      ...(model ? { model } : {}),
      input: [{ type: "text", text: prompt, text_elements: [] }],
    })
    .then((started) => {
      turnId = TurnStarted.parse(started).turn.id;
      if (stopRequested)
        void rpc.request("turn/interrupt", { threadId, turnId }).catch(() => undefined);
    })
    .catch((error: unknown) =>
      // a transport timeout/disconnect cannot say whether Codex began the run; only an RPC error is a real failure
      finish(
        error instanceof Error && /outcome unknown/.test(error.message) ? "unknown" : "failed",
      ),
    );

  return {
    state: () => state,
    interrupt,
    /** Session teardown: interrupt (now or once the turn id is known), stop the timer, end the turn. */
    release: async () => {
      const pending = interrupt();
      finish("interrupted");
      await pending;
    },
    notify: (method: string, params: unknown) => {
      if (method === DISCONNECTED) return finish("disconnected");
      if (method === "item/started" || method === "item/completed") {
        const note = ItemNote.safeParse(params);
        const call = note.success ? McpToolCallItem.safeParse(note.data.item) : undefined;
        if (call?.success) item = call.data;
      }
      const done = method === "turn/completed" ? TurnCompleted.safeParse(params) : undefined;
      if (done?.success) finish(done.data.turn.status);
    },
    elicit: async (params: unknown) => {
      const ask = Elicitation.parse(params);
      // late or over-limit requests are declined, never queued on a finished turn
      if (state.status === "done") return { action: "decline", content: null, _meta: null };
      const tool = ask._meta?.tool_name;
      // this host cannot render a form: decline honestly instead of accepting with empty content
      if (ask.requestedSchema?.required?.length) {
        decided.push({
          kind: ask._meta?.codex_approval_kind,
          tool,
          decision: "decline",
          by: "unsupported-form",
        });
        return { action: "decline", content: null, _meta: null };
      }
      const result = await approvals
        .ask({
          kind: "elicitation",
          prompt: (ask.message ?? `Allow ${ask.serverName} to continue?`).slice(0, 500),
          server: ask.serverName,
          tool,
          arguments: capped(ask._meta?.tool_params ?? null, MAX_APPROVAL_ARGUMENT_BYTES),
        })
        .catch((error: unknown) => {
          if (!(error instanceof Denied)) throw error;
          return { decision: "decline" as const, by: "pending-limit" as const };
        });
      decided.push({ kind: ask._meta?.codex_approval_kind, tool, ...result });
      return { action: result.decision, content: null, _meta: null };
    },
  };
};
export type Turn = ReturnType<typeof createTurn>;
