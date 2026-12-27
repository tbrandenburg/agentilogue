"use client";

import { AssistantRuntimeProvider } from "@assistant-ui/react";
import { Thread } from "@/components/assistant-ui/elements/thread.aui";
import { useCodexRuntime } from "./use-codex-runtime";

// Default: deterministic no-model path; ?mode=turn sends the composer text as a real Codex turn.
export function Demo({ fixture }: { fixture: boolean }) {
  const { runtime, config } = useCodexRuntime(fixture);
  return (
    <div className="h-dvh" data-testid="codex-thread">
      <AssistantRuntimeProvider runtime={runtime} config={config}>
        <Thread />
      </AssistantRuntimeProvider>
    </div>
  );
}
