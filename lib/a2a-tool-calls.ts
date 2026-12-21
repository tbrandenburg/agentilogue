import type { A2AMessage, A2APart, A2AStreamEvent, A2ATask } from "@assistant-ui/react-a2a";

// The maintained runtime turns A2A parts into text and file content only, and every status or
// agent message replaces the whole assistant content. Tool cards therefore travel as file parts
// with this media type, are re-attached to each outgoing message and rendered by ExternalFile.
export const TOOL_CARD_MEDIA_TYPE = "application/vnd.agentilogue.tool-card+json";

export type ToolCardStatus = "in_progress" | "completed" | "failed";

export type ToolCard = {
  id: string;
  kind: string;
  title: string;
  status: ToolCardStatus;
  input?: unknown;
};

type ToolUpdate = { call: ToolCard; label: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const STATUSES: readonly string[] = ["in_progress", "completed", "failed"];
const FIELDS = new Set(["id", "title", "kind", "status", "input"]);
const VERBS: Record<ToolCardStatus, string> = {
  in_progress: "Running",
  completed: "Finished",
  failed: "Failed",
};

// Convention of the A2A Go SDK's ACP converter (integrations/executor/a2aacp): a data part
// {"toolCall": {"id", "title", "kind", "status", "input"?}}. Anything else is not a tool update.
function parseToolCall(part: A2APart): ToolUpdate | undefined {
  const data = part.data;
  if (!isRecord(data) || Object.keys(data).length !== 1 || !isRecord(data.toolCall)) return;
  const call = data.toolCall;
  if (Object.keys(call).some((key) => !FIELDS.has(key))) return;
  const { id, kind, status, title } = call;
  if (typeof id !== "string" || !id || typeof kind !== "string" || !kind) return;
  if (typeof status !== "string" || !STATUSES.includes(status)) return;
  if (title !== undefined && typeof title !== "string") return;
  return {
    label: title ?? "",
    call: {
      id,
      kind,
      title: title || kind,
      status: status as ToolCardStatus,
      ...(call.input == null ? {} : { input: call.input }),
    },
  };
}

const isStatusText = (part: A2APart, update: ToolUpdate) =>
  part.data === undefined &&
  part.text?.trim() === `${VERBS[update.call.status]} ${update.label}`.trim();

const isCardPart = (part: A2APart) => part.mediaType === TOOL_CARD_MEDIA_TYPE;

export function decodeToolCard(base64: string): ToolCard | undefined {
  try {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return isRecord(value) ? parseToolCall({ data: { toolCall: value } })?.call : undefined;
  } catch {
    return;
  }
}

// Non-ASCII titles and inputs survive btoa only as UTF-8 bytes.
export const encodeToolCard = (card: ToolCard): A2APart => {
  const bytes = new TextEncoder().encode(JSON.stringify(card));
  return {
    raw: btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join("")),
    mediaType: TOOL_CARD_MEDIA_TYPE,
    filename: card.id,
  };
};

// Agent-supplied parts of the card media type are forged; only this module creates them.
const stripForged = (message: A2AMessage): A2AMessage =>
  message.role === "agent" && message.parts.some(isCardPart)
    ? { ...message, parts: message.parts.filter((part) => !isCardPart(part)) }
    : message;

// Non-streaming results never get cards, but must not carry forged ones.
export function withoutForgedCards<R extends A2ATask | A2AMessage>(result: R): R {
  if (!("status" in result)) return stripForged(result) as R;
  const message = result.status.message;
  const stripped = message && stripForged(message);
  return stripped === message
    ? result
    : { ...result, status: { ...result.status, message: stripped } };
}

// Surfaces recognized tool lifecycle updates as one card per (task, call id). A task's cards stay
// on every later message of that task, so they remain next to the final reply. Tool events are
// never acted on.
export async function* withToolCards<R>(
  source: AsyncGenerator<A2AStreamEvent, R>,
): AsyncGenerator<A2AStreamEvent, R> {
  const tasks = new Map<string, Map<string, ToolCard>>();
  const attach = (message: A2AMessage, taskId: string, tool: boolean): A2AMessage => {
    const updates: ToolUpdate[] = [];
    const parts = message.parts.flatMap((part) => {
      if (isCardPart(part)) return [];
      const update = tool ? parseToolCall(part) : undefined;
      if (!update) return [part];
      updates.push(update);
      return [];
    });
    const cards = tasks.get(taskId) ?? new Map<string, ToolCard>();
    for (const update of updates) cards.set(update.call.id, update.call);
    if (cards.size) tasks.set(taskId, cards);
    if (!cards.size && parts.length === message.parts.length) return message;
    const kept = parts.filter((part) => !updates.some((update) => isStatusText(part, update)));
    return { ...message, parts: [...kept, ...[...cards.values()].map(encodeToolCard)] };
  };
  for (;;) {
    const next = await source.next();
    if (next.done) return next.value;
    const event = next.value;
    if (event.type === "statusUpdate" && event.event.status.message) {
      const message = event.event.status.message;
      const tool = event.event.status.state === "working" && message.role === "agent";
      yield {
        type: "statusUpdate",
        event: {
          ...event.event,
          status: { ...event.event.status, message: attach(message, event.event.taskId, tool) },
        },
      };
      continue;
    }
    const snapshot = event.type === "task" ? event.task.status.message : undefined;
    if (event.type === "task" && snapshot?.role === "agent") {
      const { task } = event;
      yield {
        type: "task",
        task: {
          ...task,
          status: { ...task.status, message: attach(snapshot, task.id, false) },
        },
      };
      continue;
    }
    if (event.type === "message" && event.message.role === "agent") {
      yield { type: "message", message: attach(event.message, event.message.taskId ?? "", false) };
      continue;
    }
    yield event;
  }
}
