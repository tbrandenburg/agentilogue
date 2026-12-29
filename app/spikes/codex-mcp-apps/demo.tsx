"use client";

import { AssistantRuntimeProvider } from "@assistant-ui/react";
import { Thread } from "@/components/assistant-ui/elements/thread.aui";
import { useCodexRuntime } from "./use-codex-runtime";

// Default: deterministic no-model path; ?mode=turn sends the composer text as a real Codex turn.
export function Demo({ fixture, canSend }: { fixture: boolean; canSend: boolean }) {
  const { runtime, config } = useCodexRuntime(fixture, canSend);
  return (
    <div className="flex h-dvh flex-col" data-testid="codex-thread">
      {!fixture && (
        <header className="text-muted-foreground flex items-center justify-between border-b px-4 py-2 text-sm">
          <span>Codex Native — Preview</span>
          <span>
            {canSend ? "Trusted local only · Network isolation unverified" : "Real turns disabled"}
          </span>
        </header>
      )}
      <div className="min-h-0 flex-1">
        <AssistantRuntimeProvider runtime={runtime} config={config}>
          <Thread />
        </AssistantRuntimeProvider>
      </div>
    </div>
  );
}
