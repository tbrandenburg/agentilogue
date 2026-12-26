import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AcpProvider } from "./provider";
import { ConversationIdSchema, RunIdSchema } from "../contracts/identifiers";

describe("ACP session selection", () => {
  it("reports selection as unsupported and rejects overrides before starting a prompt", async () => {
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

    assert.deepEqual(provider.describe().session, {
      continuation: true,
      coldReattach: false,
      modelSelection: false,
      agentSelection: false,
    });

    await assert.rejects(
      provider.start({
        runId: RunIdSchema.parse("00000000-0000-4000-8000-000000000127"),
        conversationId: ConversationIdSchema.parse("selection-unsupported"),
        input: [{ type: "text", text: "hello" }],
        model: "unadvertised-model",
      }),
      /ACP model and agent overrides are disabled/,
    );
    assert.equal(promptCalls, 0);
  });
});
