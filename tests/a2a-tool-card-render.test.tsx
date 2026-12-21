import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { a2aMessageToContent } from "@assistant-ui/react-a2a";
import { renderToStaticMarkup } from "react-dom/server";
import { Thread } from "@/components/assistant-ui/elements/thread.aui";
import { ExternalFile } from "@/components/external-agent-content";
import { encodeToolCard, type ToolCard } from "@/lib/a2a-tool-calls";

function render(card: ToolCard) {
  const messages = [
    {
      role: "assistant",
      content: a2aMessageToContent({
        messageId: "m",
        role: "agent",
        parts: [{ text: "answer" }, encodeToolCard(card)],
      }),
    },
  ] as ThreadMessageLike[];
  function Harness() {
    const runtime = useExternalStoreRuntime<ThreadMessageLike>({
      messages,
      convertMessage: (message) => message,
      isRunning: false,
      onNew: async () => {},
    });
    return (
      <AssistantRuntimeProvider runtime={runtime}>
        <Thread components={{ AssistantFile: ExternalFile }} autoFocus={false} />
      </AssistantRuntimeProvider>
    );
  }
  return renderToStaticMarkup(<Harness />);
}

describe("A2A tool cards in the thread", () => {
  it("renders a completed card with the supplied title beside the answer", () => {
    const html = render({ id: "k", kind: "execute", title: "Run ls", status: "completed" });
    assert.match(html, /answer/);
    assert.match(html, /Used tool/);
    assert.match(html, /Run ls/);
  });

  it("renders running and failed states", () => {
    assert.match(
      render({ id: "k", kind: "execute", title: "execute", status: "in_progress" }),
      /Running tool/,
    );
    assert.match(
      render({ id: "k", kind: "execute", title: "execute", status: "failed" }),
      /Failed tool/,
    );
  });
});
