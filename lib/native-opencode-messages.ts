import type { ThreadAssistantMessagePart, ThreadMessageLike } from "@assistant-ui/react";
import type { SessionMessageInfo } from "@opencode/client";

export function projectNativeHistory(items: SessionMessageInfo[]): ThreadMessageLike[] {
  const messages: ThreadMessageLike[] = [];
  for (const item of items) {
    if (item.type === "user") {
      messages.push({
        id: item.id,
        role: "user",
        content: [{ type: "text", text: item.text }],
        createdAt: new Date(item.time.created),
      });
      continue;
    }
    if (item.type !== "assistant") continue;
    const content: ThreadAssistantMessagePart[] = item.content.flatMap(
      (part): ThreadAssistantMessagePart[] => {
        if (part.type === "text") {
          return [{ type: "text", id: `${item.id}:text:${part.text.length}`, text: part.text }];
        }
        if (part.type === "reasoning") return [];
        const state = part.state;
        const result =
          state.status === "completed"
            ? state.content
                .map((piece) => (piece.type === "text" ? piece.text : (piece.name ?? piece.uri)))
                .join("\n")
            : state.status === "error"
              ? state.error.message
              : undefined;
        const args =
          typeof state.input === "object" && state.input !== null && !Array.isArray(state.input)
            ? state.input
            : { value: state.input };
        return [
          {
            type: "tool-call",
            toolCallId: part.id,
            toolName: part.name,
            args,
            argsText: JSON.stringify(args),
            ...(result === undefined ? {} : { result }),
            ...(state.status === "running" || state.status === "streaming"
              ? { isPreliminary: true }
              : {}),
            ...(state.status === "error" ? { isError: true } : {}),
          },
        ];
      },
    );
    const status: ThreadMessageLike["status"] =
      item.time.completed === undefined
        ? { type: "running" }
        : item.error
          ? { type: "incomplete", reason: "error" }
          : { type: "complete", reason: "stop" };
    messages.push({
      id: item.id,
      role: "assistant",
      content,
      status,
      createdAt: new Date(item.time.created),
    });
  }
  return messages;
}
