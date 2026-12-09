import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { A2AStreamEvent } from "@assistant-ui/react-a2a";
import { withArtifactText } from "@/lib/a2a-artifact-text";

const artifact = (
  artifactId: string,
  text: string,
  append?: boolean,
  mediaType = "text/plain",
): A2AStreamEvent => ({
  type: "artifactUpdate",
  event: {
    taskId: "t",
    contextId: "c",
    append,
    artifact: { artifactId, parts: [{ text, mediaType }] },
  },
});

async function* source(events: A2AStreamEvent[]): AsyncGenerator<A2AStreamEvent, string> {
  yield* events;
  return "done";
}

async function collect(events: A2AStreamEvent[]) {
  const gen = withArtifactText(source(events));
  const out: A2AStreamEvent[] = [];
  for (;;) {
    const next = await gen.next();
    if (next.done) return { out, returned: next.value };
    out.push(next.value);
  }
}

const texts = (events: A2AStreamEvent[]) =>
  events.flatMap((event) => (event.type === "message" ? [event.message.parts[0]?.text] : []));

describe("withArtifactText", () => {
  it("emits accumulated text for appended chunks and keeps original events and return value", async () => {
    const result = await collect([
      artifact("a", "Reading"),
      artifact("a", " PINEAPPLE", true),
      artifact("a", "", true),
    ]);
    assert.deepEqual(texts(result.out), ["Reading", "Reading PINEAPPLE", "Reading PINEAPPLE"]);
    assert.equal(result.out.filter((event) => event.type === "artifactUpdate").length, 3);
    assert.equal(result.returned, "done");
  });

  it("replaces non-append updates and joins separate artifacts", async () => {
    const result = await collect([
      artifact("a", "one"),
      artifact("a", "two"),
      artifact("b", "three"),
    ]);
    assert.deepEqual(texts(result.out), ["one", "two", "two\n\nthree"]);
  });

  it("ignores non-text artifacts and passes other events through", async () => {
    const status: A2AStreamEvent = {
      type: "statusUpdate",
      event: { taskId: "t", contextId: "c", status: { state: "working" } },
    };
    const result = await collect([status, artifact("a", "{}", false, "application/json")]);
    assert.deepEqual(texts(result.out), []);
    assert.equal(result.out.length, 2);
  });
});
