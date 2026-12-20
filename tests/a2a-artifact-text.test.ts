import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { A2AArtifact, A2APart, A2AStreamEvent, A2ATask } from "@assistant-ui/react-a2a";
import { withArtifactText, withResultArtifacts } from "@/lib/a2a-artifact-text";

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

  it("passes status updates through without emitting text", async () => {
    const status: A2AStreamEvent = {
      type: "statusUpdate",
      event: { taskId: "t", contextId: "c", status: { state: "working" } },
    };
    const result = await collect([status]);
    assert.deepEqual(texts(result.out), []);
    assert.equal(result.out.length, 1);
  });
});

const parts = (events: A2AStreamEvent[]): A2APart[] => {
  const last = events.filter((event) => event.type === "message").at(-1);
  return last?.type === "message" ? last.message.parts : [];
};

const dataUpdate = (artifactId: string, data: unknown, append?: boolean): A2AStreamEvent => ({
  type: "artifactUpdate",
  event: {
    taskId: "t",
    contextId: "c",
    append,
    artifact: { artifactId, parts: [{ data, mediaType: "application/json" }] },
  },
});

const task = (artifacts: A2AArtifact[]): A2ATask => ({
  id: "t",
  contextId: "c",
  status: { state: "completed" },
  artifacts,
});

const completedText = (artifacts: A2AArtifact[]) =>
  withResultArtifacts(task(artifacts)).status.message?.parts.map((part) => part.text);

const fence = (value: unknown) => `\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\``;

describe("streamed and completed artifacts render equally", () => {
  const cases: Record<string, { artifacts: A2AArtifact[]; events: A2AStreamEvent[] }> = {
    text: {
      artifacts: [{ artifactId: "a", parts: [{ text: "# Hi" }] }],
      events: [artifact("a", "# Hi")],
    },
    "data only": {
      artifacts: [{ artifactId: "a", parts: [{ data: { n: 1 } }] }],
      events: [dataUpdate("a", { n: 1 })],
    },
    mixed: {
      artifacts: [{ artifactId: "a", parts: [{ text: "intro" }, { data: { n: 1 } }] }],
      events: [
        {
          type: "artifactUpdate",
          event: {
            taskId: "t",
            contextId: "c",
            artifact: { artifactId: "a", parts: [{ text: "intro" }, { data: { n: 1 } }] },
          },
        },
      ],
    },
    "single string-valued field stays structured": {
      artifacts: [{ artifactId: "a", parts: [{ data: { answer: "plain" } }] }],
      events: [dataUpdate("a", { answer: "plain" })],
    },
    "appended text": {
      artifacts: [{ artifactId: "a", parts: [{ text: "ab" }] }],
      events: [artifact("a", "a"), artifact("a", "b", true)],
    },
  };
  for (const [name, fixture] of Object.entries(cases)) {
    it(name, async () => {
      const streamed = parts((await collect(fixture.events)).out).map((part) => part.text);
      assert.deepEqual(streamed, completedText(fixture.artifacts));
    });
  }

  it("renders data as fenced JSON", async () => {
    const result = await collect([dataUpdate("a", { answer: "plain" })]);
    assert.deepEqual(
      parts(result.out).map((part) => part.text),
      [fence({ answer: "plain" })],
    );
  });

  it("accumulates appended data parts and replaces on non-append", async () => {
    const result = await collect([dataUpdate("a", 1), dataUpdate("a", 2, true)]);
    assert.deepEqual(
      parts(result.out).map((part) => part.text),
      [`${fence(1)}\n\n${fence(2)}`],
    );
    const replaced = await collect([dataUpdate("a", 1), dataUpdate("a", 2)]);
    assert.deepEqual(
      parts(replaced.out).map((part) => part.text),
      [fence(2)],
    );
  });

  it("shows the final reply once when a task snapshot repeats it", async () => {
    const snapshot: A2ATask = {
      ...task([{ artifactId: "a", parts: [{ text: "Answer" }] }]),
      status: {
        state: "completed",
        message: {
          messageId: "m",
          role: "agent",
          parts: [{ text: "Answer" }],
        },
      },
    };
    const result = await collect([artifact("a", "Answer"), { type: "task", task: snapshot }]);
    const last = result.out.at(-1);
    assert.equal(last?.type, "task");
    const message = last?.type === "task" ? last.task.status.message : undefined;
    assert.deepEqual(
      message?.parts.map((part) => part.text),
      ["Answer"],
    );
  });
});
