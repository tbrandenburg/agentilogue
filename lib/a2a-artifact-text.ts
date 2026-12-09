import type { A2AArtifact, A2AStreamEvent } from "@assistant-ui/react-a2a";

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
