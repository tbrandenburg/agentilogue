import type { A2AMessage, A2APart, A2AStreamEvent, A2ATask } from "@assistant-ui/react-a2a";
import { searchResultText, searchResultTextPart } from "./a2a-search-results";

const searchText = (part: A2APart) =>
  (part.data === undefined ? undefined : searchResultText(part.data)) ??
  (part.text === undefined ? undefined : searchResultTextPart(part.text));

const partText = (part: A2APart) =>
  searchText(part) ??
  part.text ??
  (part.data === undefined ? "" : `\`\`\`json\n${JSON.stringify(part.data, null, 2)}\n\`\`\``);

const artifactText = (parts: A2APart[]) => parts.map(partText).filter(Boolean).join("\n\n");

const isPlainText = (part: A2APart | undefined): part is A2APart & { text: string } =>
  part?.text !== undefined && part.data === undefined;

// Appended text chunks continue the previous text part; other appended parts accumulate.
function appendParts(previous: A2APart[], next: A2APart[]): A2APart[] {
  const last = previous.at(-1);
  const first = next[0];
  if (!isPlainText(last) || !isPlainText(first)) return [...previous, ...next];
  return [...previous.slice(0, -1), { ...last, text: last.text + first.text }, ...next.slice(1)];
}

// Agents such as opencode-a2a-lite answer only through streamed artifacts, which the
// maintained runtime keeps in metadata. Re-emit their text and JSON data as agent messages, with
// the same part rendering as completed tasks, so they render.
export async function* withArtifactText<R>(
  source: AsyncGenerator<A2AStreamEvent, R>,
): AsyncGenerator<A2AStreamEvent, R> {
  const artifacts = new Map<string, A2APart[]>();
  for (;;) {
    const next = await source.next();
    if (next.done) return next.value;
    if (next.value.type === "task") {
      yield { type: "task", task: withResultArtifacts(next.value.task) };
      continue;
    }
    yield next.value;
    if (next.value.type !== "artifactUpdate") continue;
    const update = next.value.event;
    const id = update.artifact.artifactId;
    artifacts.set(
      id,
      update.append
        ? appendParts(artifacts.get(id) ?? [], update.artifact.parts)
        : update.artifact.parts,
    );
    const text = [...artifacts.values()].map(artifactText).filter(Boolean).join("\n\n");
    if (!text) continue;
    yield {
      type: "message",
      message: {
        messageId: `artifact-text:${update.taskId}`,
        taskId: update.taskId,
        contextId: update.contextId,
        role: "agent",
        parts: [{ text, mediaType: "text/plain" }],
      },
    };
  }
}

function withSearchParts(message: A2AMessage): A2AMessage {
  let changed = false;
  const parts = message.parts.map((part) => {
    const text = searchText(part);
    if (text === undefined) return part;
    changed = true;
    const display = { ...part, text, mediaType: "text/plain" };
    delete display.data;
    return display;
  });
  return changed ? { ...message, parts } : message;
}

// Non-streaming results keep artifacts in task state; surface their text and JSON data as the
// task's status message so the maintained runtime renders them.
export function withResultArtifacts<R extends A2ATask | A2AMessage>(result: R): R {
  if (!("status" in result)) return withSearchParts(result) as R;
  const previous = result.status.message;
  const message = previous && withSearchParts(previous);
  if (!result.artifacts?.length) {
    return message !== previous ? { ...result, status: { ...result.status, message } } : result;
  }
  const shown = new Set(message?.parts.map((part) => part.text));
  const texts = result.artifacts.map((artifact) => artifactText(artifact.parts)).filter(Boolean);
  const fresh = texts.filter((text) => !shown.has(text));
  if (!fresh.length) {
    return message !== previous ? { ...result, status: { ...result.status, message } } : result;
  }
  return {
    ...result,
    status: {
      ...result.status,
      message: {
        messageId: `artifact-text:${result.id}`,
        taskId: result.id,
        contextId: result.contextId,
        role: "agent",
        parts: [...(message?.parts ?? []), { text: fresh.join("\n\n"), mediaType: "text/plain" }],
      },
    },
  };
}
