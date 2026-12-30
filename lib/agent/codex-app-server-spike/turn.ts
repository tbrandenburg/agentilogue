import { z } from "zod";
import type { RpcClient } from "./client";
import type { Approvals, DecidedBy, Decision } from "./approvals";
import { Denied, MAX_RESPONSE_BYTES, TurnStarted, capped, jsonBytes } from "./policy";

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
const AgentMessageItem = z.object({
  type: z.literal("agentMessage"),
  id: z.string(),
  text: z.string(),
});
const ItemNote = z.object({
  turnId: z.string(),
  item: z.object({ type: z.string() }).loose(),
});
const TurnCompleted = z.object({
  turn: z.object({ id: z.string(), status: z.string() }),
});
export const Elicitation = z.object({
  threadId: z.string(),
  serverName: z.string(),
  requestedSchema: z
    .object({ required: z.array(z.string()).optional() })
    .loose()
    .nullish(),
  message: z.string().optional(),
  turnId: z.string().nullish(),
  _meta: z
    .object({
      codex_approval_kind: z.string().optional(),
      tool_name: z.string().optional(),
      tool_params: z.unknown().optional(),
    })
    .nullish(),
});

const TextDelta = z.object({
  turnId: z.string(),
  itemId: z.string(),
  delta: z.string(),
});
const ToolProgress = z.object({
  turnId: z.string(),
  itemId: z.string(),
  message: z.string(),
});

const REPLAYED = new Set(["item/started", "item/completed", "turn/completed"]);

export const DISCONNECTED = "app-server/disconnected";
// The whole turn includes model generation and approvals, not just tool execution.
export const TURN_TIMEOUT_MS = 300_000;
export const MAX_APPROVAL_ARGUMENT_BYTES = 4096;
export const MAX_EARLY_NOTIFICATIONS = 64;
/** Retained per turn: items and bytes (same byte limit as a gateway response). Overflow ends the turn as unknown. */
export const MAX_TURN_ITEMS = 16;
export const MAX_PROGRESS_CHARS = 200;
/** Only a native terminal status (or a rejected start) proves nothing more will run on the thread. */
export const SAFE_TURN_STATUSES = ["completed", "failed", "interrupted"];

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
/** Completed items of a turn in native order. */
export type Item = { type: "text"; id: string; text: string } | { type: "app"; part: Part };
/** Bounded user-visible progress of a running turn; never contains reasoning, tool arguments or logs. */
export type Live = {
  text: { id: string; text: string }[];
  tools: {
    id: string;
    tool: string;
    status: "running" | "completed" | "failed";
    message?: string;
  }[];
};
export type TurnState =
  | ({ status: "running" } & Partial<Live>)
  | { status: "done"; outcome: TurnOutcome; items: Item[] };

// One model turn on a thread owned by a session. Elicitations (Codex's model-initiated approvals) are
// surfaced through the session's pending-approval store; the turn never answers them itself.
// Only notifications carrying this turn's native id are processed; those arriving before turn/start
// has answered are buffered (bounded) and replayed once the id is known.
export const createTurn = (
  rpc: RpcClient,
  threadId: string,
  approvals: Approvals,
  prompt: string,
  model: string | undefined,
  timeoutMs = TURN_TIMEOUT_MS,
) => {
  const decided: TurnOutcome["approvals"] = [];
  const items = new Map<
    string,
    z.infer<typeof McpToolCallItem> | z.infer<typeof AgentMessageItem>
  >();
  const early: [string, unknown][] = [];
  let earlyBytes = 0;
  let turnId: string | undefined;
  let state: TurnState = { status: "running" };
  // Agent-message text by item id in arrival order; an item/completed text is authoritative and closes it.
  const texts = new Map<string, { text: string; bytes: number; closed: boolean }>();
  const progress = new Map<string, string>();
  let liveBytes = 0;
  let stopRequested = false;
  let idKnown = () => {};
  const ready = new Promise<void>((resolve) => (idKnown = resolve));
  // Before turn/start has answered there is nothing to interrupt yet: remember it and do it on arrival.
  const interrupt = async () => {
    if (state.status === "done") return;
    if (!turnId) {
      stopRequested = true;
      return;
    }
    await rpc.request("turn/interrupt", { threadId, turnId });
  };
  // The single best-effort native interrupt for a stopped turn; a no-op until the turn id is known.
  let interrupted = false;
  const stopNative = () => {
    if (interrupted || !turnId) return;
    interrupted = true;
    void rpc.request("turn/interrupt", { threadId, turnId }).catch(() => undefined);
  };
  const finish = (turnStatus: string) => {
    if (state.status === "done") return;
    clearTimeout(timer);
    idKnown();
    // only Codex's own requests belong to the turn; app-initiated approvals outlive it
    approvals.denyAll("turn-ended", "elicitation");
    const calls = [...items.values()].flatMap((entry) =>
      entry.type === "mcpToolCall" ? [entry] : [],
    );
    const uriOf = (call: (typeof calls)[number]) =>
      call.mcpAppUi?.resourceUri ?? call.mcpAppResourceUri;
    // every call counts: one unresolved call leaves the aggregate unknown even if another one failed
    const unresolved = calls.some(
      (call) => call.status !== "completed" && call.status !== "failed",
    );
    const bad = calls.find((call) => call.status === "failed");
    const toolStatus: TurnOutcome["toolStatus"] =
      calls.length === 0 ? undefined : unresolved ? "unknown" : bad ? "failed" : "completed";
    const shown = calls.find(uriOf);
    const outcome: TurnOutcome = {
      turnStatus,
      toolStatus,
      toolError:
        toolStatus === "unknown"
          ? `${turnStatus === "completed" ? "no completion event" : turnStatus} - outcome unknown`
          : bad?.error?.message,
      approvals: decided,
      uriSource: shown?.mcpAppUi ? "mcpAppUi" : shown ? "mcpAppResourceUri" : undefined,
    };
    const shownItems: Item[] =
      turnStatus !== "completed"
        ? []
        : [...items.values()].flatMap((entry): Item[] => {
            if (entry.type === "agentMessage")
              return entry.text ? [{ type: "text", id: entry.id, text: entry.text }] : [];
            const resourceUri = uriOf(entry);
            if (entry.status !== "completed" || !entry.result || !resourceUri) return [];
            return [
              {
                type: "app",
                part: {
                  toolCallId: entry.id,
                  toolName: entry.tool,
                  serverId: entry.server,
                  resourceUri,
                  text: JSON.stringify(entry.result.content),
                  // Codex serializes absent metadata as null; MCP notifications require it omitted.
                  output: {
                    content: entry.result.content,
                    structuredContent: entry.result.structuredContent,
                    ...(entry.result._meta == null ? {} : { _meta: entry.result._meta }),
                  },
                },
              },
            ];
          });
    texts.clear();
    progress.clear();
    state = { status: "done", outcome, items: shownItems };
    // timeout before the id is known: interrupt on arrival, as for an explicit stop
    if (turnStatus === "timed-out") {
      stopRequested = true;
      stopNative();
    }
  };
  // Fail closed when retained data exceeds its bounds: the outcome is unknown, nothing buffered is ever
  // replayed, and the native turn gets one best-effort interrupt (now, or once its id is known).
  const abort = () => {
    if (state.status === "done") return;
    early.length = 0;
    stopRequested = true;
    finish("unknown");
    stopNative();
  };
  const keep = (entry: z.infer<typeof McpToolCallItem> | z.infer<typeof AgentMessageItem>) => {
    if (
      (!items.has(entry.id) && items.size >= MAX_TURN_ITEMS) ||
      jsonBytes(entry) > MAX_RESPONSE_BYTES
    )
      return abort();
    const stored = items.get(entry.id);
    // a late non-terminal notification must not regress a terminal entry
    if (
      stored?.type === "mcpToolCall" &&
      (stored.status === "completed" || stored.status === "failed") &&
      entry.type === "mcpToolCall" &&
      entry.status !== "completed" &&
      entry.status !== "failed"
    )
      return;
    items.set(entry.id, entry);
  };
  const setText = (id: string, text: string) => {
    const prev = texts.get(id);
    if (!prev && texts.size >= MAX_TURN_ITEMS) return abort();
    // authoritative text is bounded per item by keep, not by the shared live-delta total
    if (prev && !prev.closed) liveBytes -= prev.bytes;
    texts.set(id, { text, bytes: Buffer.byteLength(text), closed: true });
  };
  const handle = (method: string, params: unknown) => {
    if (method === "item/started" || method === "item/completed") {
      const note = ItemNote.safeParse(params);
      if (!note.success || note.data.turnId !== turnId) return;
      const call = McpToolCallItem.safeParse(note.data.item);
      if (call.success) return keep(call.data);
      const text =
        method === "item/completed" ? AgentMessageItem.safeParse(note.data.item) : undefined;
      if (!text?.success) return;
      setText(text.data.id, text.data.text);
      if (state.status === "running") keep(text.data);
      return;
    }
    if (method === "item/agentMessage/delta") {
      const note = TextDelta.safeParse(params);
      if (!note.success || note.data.turnId !== turnId) return;
      const prev = texts.get(note.data.itemId);
      if (prev?.closed) return;
      // bytes tracked per entry so each delta costs O(delta), not O(text so far)
      const bytes = (prev?.bytes ?? 0) + Buffer.byteLength(note.data.delta);
      if (!prev && texts.size >= MAX_TURN_ITEMS) return abort();
      liveBytes += Buffer.byteLength(note.data.delta);
      if (liveBytes > MAX_RESPONSE_BYTES) return abort();
      texts.set(note.data.itemId, {
        text: (prev?.text ?? "") + note.data.delta,
        bytes,
        closed: false,
      });
      return;
    }
    if (method === "item/mcpToolCall/progress") {
      const note = ToolProgress.safeParse(params);
      const call = note.success ? items.get(note.data.itemId) : undefined;
      if (!note.success || note.data.turnId !== turnId || call?.type !== "mcpToolCall") return;
      if (call.status === "completed" || call.status === "failed") return;
      progress.set(call.id, note.data.message.slice(0, MAX_PROGRESS_CHARS));
      return;
    }
    const done = method === "turn/completed" ? TurnCompleted.safeParse(params) : undefined;
    if (done?.success && done.data.turn.id === turnId) finish(done.data.turn.status);
  };
  const timer = setTimeout(() => finish("timed-out"), timeoutMs);
  void rpc
    .request("turn/start", {
      threadId,
      ...(model ? { model } : {}),
      input: [{ type: "text", text: prompt, text_elements: [] }],
    })
    .then(
      (started) => {
        // a response we cannot read says nothing about whether the turn runs: fail closed
        const parsed = TurnStarted.safeParse(started);
        if (!parsed.success) return finish("unknown");
        turnId = parsed.data.turn.id;
        idKnown();
        for (const [method, params] of early.splice(0)) {
          if (state.status !== "running") break;
          handle(method, params);
        }
        if (stopRequested) stopNative();
      },
      (error: unknown) =>
        // a transport timeout/disconnect cannot say whether Codex began the run; only an RPC error is a real failure
        finish(
          error instanceof Error && /outcome unknown/.test(error.message) ? "unknown" : "failed",
        ),
    );

  const live = (): TurnState => {
    const text = [...texts].flatMap(([id, entry]) =>
      entry.text ? [{ id, text: entry.text }] : [],
    );
    const tools = [...items.values()].flatMap((entry): Live["tools"] => {
      if (entry.type !== "mcpToolCall") return [];
      const status =
        entry.status === "completed" || entry.status === "failed" ? entry.status : "running";
      const message = status === "running" ? progress.get(entry.id) : undefined;
      return [
        {
          id: entry.id,
          tool: entry.tool,
          status,
          ...(message ? { message } : {}),
        },
      ];
    });
    return { status: "running", text, tools };
  };

  return {
    state: (): TurnState => (state.status === "done" ? state : live()),
    interrupt,
    /** Session teardown: interrupt (now or once the turn id is known), stop the timer, end the turn. */
    release: async () => {
      const pending = interrupt();
      finish("interrupted");
      await pending;
    },
    notify: (method: string, params: unknown) => {
      if (method === DISCONNECTED) return finish("disconnected");
      if (state.status === "done") return;
      if (turnId) return handle(method, params);
      // only authoritative events matter on replay; chatty deltas, progress and usage must not fill the buffer
      if (!REPLAYED.has(method)) return;
      early.push([method, params]);
      earlyBytes += jsonBytes(params);
      // fail closed rather than silently evict: an id that never arrives leaves the outcome unknown
      if (early.length > MAX_EARLY_NOTIFICATIONS || earlyBytes > MAX_RESPONSE_BYTES) abort();
    },
    elicit: async (params: unknown) => {
      const ask = Elicitation.parse(params);
      // Codex 0.180.0 makes turnId nullable ("if app-server could correlate one"): an unbound request
      // cannot be attributed to this turn rather than an earlier one, so it is declined.
      if (ask.turnId) await ready;
      // late, foreign-turn, unbound or over-limit requests are declined, never queued on a finished turn
      if (state.status === "done" || !ask.turnId || ask.turnId !== turnId)
        return { action: "decline", content: null, _meta: null };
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
