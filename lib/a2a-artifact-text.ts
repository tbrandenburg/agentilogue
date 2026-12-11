import type {
  A2AArtifact,
  A2AMessage,
  A2APart,
  A2AStreamEvent,
  A2ATask,
} from "@assistant-ui/react-a2a";

const isText = (artifact: A2AArtifact) =>
  artifact.parts.some(
    (part) => part.text !== undefined && (part.mediaType ?? "text/plain") === "text/plain",
  );

const textOf = (artifact: A2AArtifact) => artifact.parts.map((part) => part.text ?? "").join("");

// Agents such as opencode-a2a-lite answer only through streamed text artifacts, which the
// maintained runtime keeps in metadata. Re-emit their text as agent messages so it renders.
export async function* withArtifactText<R>(
  source: AsyncGenerator<A2AStreamEvent, R>,
): AsyncGenerator<A2AStreamEvent, R> {
  const texts = new Map<string, string>();
  for (;;) {
    const next = await source.next();
    if (next.done) return next.value;
    yield next.value;
    if (next.value.type !== "artifactUpdate") continue;
    const update = next.value.event;
    if (!isText(update.artifact)) continue;
    const previous = update.append ? (texts.get(update.artifact.artifactId) ?? "") : "";
    texts.set(update.artifact.artifactId, previous + textOf(update.artifact));
    yield {
      type: "message",
      message: {
        messageId: `artifact-text:${update.taskId}`,
        taskId: update.taskId,
        contextId: update.contextId,
        role: "agent",
        parts: [{ text: [...texts.values()].join("\n\n"), mediaType: "text/plain" }],
      },
    };
  }
}

const partText = (part: A2APart) =>
  part.text ??
  (part.data === undefined ? "" : `\`\`\`json\n${JSON.stringify(part.data, null, 2)}\n\`\`\``);

// Non-streaming results keep artifacts in task state; surface their text and JSON data as the
// task's status message so the maintained runtime renders them.
export function withResultArtifacts<R extends A2ATask | A2AMessage>(result: R): R {
  if (!("status" in result) || !result.artifacts?.length) return result;
  const texts = result.artifacts
    .map((artifact) => artifact.parts.map(partText).filter(Boolean).join("\n\n"))
    .filter(Boolean);
  if (!texts.length) return result;
  const previous = result.status.message;
  return {
    ...result,
    status: {
      ...result.status,
      message: {
        messageId: `artifact-text:${result.id}`,
        taskId: result.id,
        contextId: result.contextId,
        role: "agent",
        parts: [...(previous?.parts ?? []), { text: texts.join("\n\n"), mediaType: "text/plain" }],
      },
    },
  };
}
