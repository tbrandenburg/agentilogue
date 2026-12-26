import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AcpProvider } from "./provider";
import { ConversationIdSchema, RunIdSchema } from "../contracts/identifiers";

describe("ACP session configuration", () => {
  it("does not advertise a fabricated agent selector and rejects stale choices before prompting", async () => {
    let promptCalls = 0;
    const provider = new AcpProvider({
      id: "test-acp",
      executable: "/not-launched",
      args: [],
      cwd: "/tmp",
      runPrompt: async () => {
        promptCalls += 1;
        return "end_turn";
      },
    });

    assert.equal(provider.describe().session.modelSelection, false);
    assert.equal(provider.describe().session.agentSelection, false);

    await assert.rejects(
      provider.start({
        runId: RunIdSchema.parse("00000000-0000-4000-8000-000000000127"),
        conversationId: ConversationIdSchema.parse("selection-unsupported"),
        input: [{ type: "text", text: "hello" }],
        model: "unadvertised-model",
      }),
      /unsupported/,
    );
    await assert.rejects(
      provider.start({
        runId: RunIdSchema.parse("00000000-0000-4000-8000-000000000128"),
        conversationId: ConversationIdSchema.parse("selection-unsupported"),
        input: [{ type: "text", text: "hello" }],
        configOptions: { model: "not-advertised" },
      }),
      /stale or was not advertised/,
    );
    assert.equal(promptCalls, 0);
  });

  it("uses only the session-advertised model category and carries the confirmed value forward", async () => {
    const option = {
      id: "model",
      name: "Model",
      category: "model",
      type: "select" as const,
      currentValue: "m1",
      options: [
        { value: "m1", name: "Model 1" },
        { value: "m2", name: "Model 2" },
      ],
    };
    const received: Array<Readonly<Record<string, string | boolean>> | undefined> = [];
    const provider = new AcpProvider({
      id: "test-acp",
      executable: "/not-launched",
      args: [],
      cwd: "/tmp",
      runPrompt: async (config, _prompt, callbacks) => {
        received.push(config.configOptions);
        const selected = config.configOptions?.model;
        callbacks.onSession("owned-session", async () => undefined, [
          { ...option, currentValue: selected === "m2" ? "m2" : option.currentValue },
        ]);
        return "end_turn";
      },
    });
    const conversationId = ConversationIdSchema.parse("configured-session");
    const firstRunId = RunIdSchema.parse("00000000-0000-4000-8000-000000000129");
    await provider.start({
      runId: firstRunId,
      conversationId,
      input: [{ type: "text", text: "first" }],
    });
    for await (const _observation of provider.observe(firstRunId)) {
      /* drain */
    }
    assert.equal(provider.describe().session.modelSelection, true);
    assert.equal(provider.describe().session.agentSelection, false);

    await assert.rejects(
      provider.start({
        runId: RunIdSchema.parse("00000000-0000-4000-8000-000000000130"),
        conversationId,
        input: [{ type: "text", text: "stale" }],
        configOptions: { model: "removed" },
      }),
      /stale or was not advertised/,
    );

    const nextRunId = RunIdSchema.parse("00000000-0000-4000-8000-000000000131");
    await provider.start({
      runId: nextRunId,
      conversationId,
      input: [{ type: "text", text: "continue" }],
      configOptions: { model: "m2" },
    });
    for await (const _observation of provider.observe(nextRunId)) {
      /* drain */
    }
    assert.deepEqual(received, [undefined, { model: "m2" }]);
  });
});
