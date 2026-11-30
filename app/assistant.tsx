"use client";

import {
  AssistantRuntimeProvider,
  AuiConfig,
  Suggestions,
  useAui,
  useAuiState,
} from "@assistant-ui/react";
import { Tabs } from "@base-ui/react/tabs";
import { AssistantChatTransport, useChatRuntime } from "@assistant-ui/ai-sdk";
import { lastAssistantMessageIsCompleteWithToolCalls } from "ai";
import { useCallback, useEffect, useRef, useState } from "react";
import { Thread } from "@/components/assistant-ui/elements/thread.aui";
import type { ThreadComponents } from "@/components/assistant-ui/elements/thread.aui";
import { SessionControlsProvider } from "@/components/assistant-ui/elements/session-controls-slot";
import { AiSdkSessionControls } from "@/components/assistant-ui/elements/ai-sdk-session-controls";
import type { RunTargetId } from "@/lib/run-target";
import type { OpenCodeNativeAvailability } from "@/lib/opencode-native-config";
import { parseStoredNativeSessions, serializeNativeSessions } from "@/lib/native-session-storage";
import type { NativeSelection } from "@/lib/native-selection";
import { AGENT_THREAD_COMPONENTS, OpenCodeSessionRuntime } from "./opencode-session";
import { OpenCodeNativeSessionRuntime } from "./opencode-native-session";
import { ExternalAgentSessionRuntime } from "./external-agent-session";
import { ExternalConnectionsProvider } from "@/components/agent-connections";

type ChatSession = NativeSelection & {
  id: string;
  title: string;
  projectName: string;
  openCodeProjectName: string;
  runTarget: RunTargetId | null;
  model?: string;
  nativeSessionId?: string;
  codexProjectName?: string;
  connectionId?: string;
};

const THREAD_COMPONENTS: ThreadComponents = AGENT_THREAD_COMPONENTS;

export const createConversationId = () => crypto.randomUUID();

const createSession = (
  id: string,
  projectName: string,
  openCodeProjectName: string,
  hasOpenAIKey: boolean,
): ChatSession => ({
  id,
  title: `chat ${id}`,
  projectName,
  openCodeProjectName,
  runTarget: hasOpenAIKey ? "openai:vercel-ai" : null,
  model: undefined,
});

type AssistantProps = {
  hasCodexApi?: boolean;
  codexProjectName?: string;
  hasOpenAIKey: boolean;
  hasOpenCodeApi: boolean;
  nativeOpenCode: OpenCodeNativeAvailability;
  initialConversationId: string;
  openCodeProjectName: string;
  projectName: string;
};

export const Assistant = ({
  hasCodexApi,
  codexProjectName,
  hasOpenAIKey,
  hasOpenCodeApi,
  nativeOpenCode,
  initialConversationId,
  openCodeProjectName,
  projectName,
}: AssistantProps) => {
  const [initialSession] = useState(() =>
    createSession(initialConversationId, projectName, openCodeProjectName, hasOpenAIKey),
  );
  const [sessions, setSessions] = useState([initialSession]);
  const [activeId, setActiveId] = useState(initialSession.id);
  const [runningIds, setRunningIds] = useState<string[]>([]);
  const [restored, setRestored] = useState(false);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const nextTitleNumber = useRef(2);

  useEffect(() => {
    try {
      const saved = parseStoredNativeSessions(
        window.sessionStorage.getItem("agentilogue:native-sessions:v1"),
        projectName,
        openCodeProjectName,
      );
      if (saved) {
        setSessions(saved.sessions);
        setActiveId(saved.activeId);
        nextTitleNumber.current =
          Math.max(
            1,
            ...saved.sessions.map((session) =>
              Number(/^chat (\d+)$/.exec(session.title)?.[1] ?? 1),
            ),
          ) + 1;
      }
    } catch {
      setStorageUnavailable(true);
    } finally {
      setRestored(true);
    }
  }, [openCodeProjectName, projectName]);

  useEffect(() => {
    if (!restored || storageUnavailable) return;
    try {
      const serialized = serializeNativeSessions(
        sessions,
        activeId,
        projectName,
        openCodeProjectName,
      );
      if (serialized) window.sessionStorage.setItem("agentilogue:native-sessions:v1", serialized);
      else window.sessionStorage.removeItem("agentilogue:native-sessions:v1");
    } catch {
      setStorageUnavailable(true);
    }
  }, [activeId, openCodeProjectName, projectName, restored, sessions, storageUnavailable]);

  const updateSession = (id: string, update: Partial<ChatSession>) => {
    setSessions((current) =>
      current.map((session) => (session.id === id ? { ...session, ...update } : session)),
    );
  };
  const updateRunning = useCallback((id: string, running: boolean) => {
    setRunningIds((current) =>
      running ? [...new Set([...current, id])] : current.filter((runningId) => runningId !== id),
    );
  }, []);
  const addSession = () => {
    const id = createConversationId();
    const title = `chat ${nextTitleNumber.current++}`;
    setSessions((current) => [
      ...current,
      { ...createSession(id, projectName, openCodeProjectName, hasOpenAIKey), title },
    ]);
    setActiveId(id);
  };
  const closeSession = (id: string) => {
    if (sessions.length === 1 || runningIds.includes(id)) return;
    const remaining = sessions.filter((session) => session.id !== id);
    setSessions(remaining);
    if (activeId === id)
      setActiveId(remaining[Math.max(0, sessions.findIndex((item) => item.id === id) - 1)].id);
  };

  if (!restored) {
    return (
      <main role="status" className="grid h-dvh place-items-center text-sm text-muted-foreground">
        Restoring native sessions…
      </main>
    );
  }

  return (
    <ExternalConnectionsProvider
      boundIds={sessions.flatMap((session) => (session.connectionId ? [session.connectionId] : []))}
    >
      <main className="h-dvh px-3 pt-2 md:px-6">
        {storageUnavailable ? (
          <p role="alert" className="mx-auto mb-2 max-w-4xl text-xs text-destructive">
            Native session reload recovery is unavailable in this browser tab.
          </p>
        ) : null}
        <Tabs.Root
          value={activeId}
          onValueChange={(value) => setActiveId(String(value))}
          className="h-full"
        >
          <div className="mx-auto flex h-10 w-full max-w-4xl items-center gap-1 border-b border-border/60">
            <Tabs.List
              aria-label="Chat sessions"
              className="flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto"
            >
              {sessions.map((session) => (
                <div key={session.id} className="flex h-8 shrink-0 items-center rounded-t-md">
                  <Tabs.Tab
                    value={session.id}
                    className="max-w-32 truncate rounded-t-md px-3 text-sm text-muted-foreground data-[active]:bg-muted/60 data-[active]:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {session.title}
                  </Tabs.Tab>
                  <button
                    type="button"
                    aria-label={
                      runningIds.includes(session.id)
                        ? `Cannot close ${session.title} while a response is running`
                        : `Close ${session.title}`
                    }
                    disabled={sessions.length === 1 || runningIds.includes(session.id)}
                    onClick={() => closeSession(session.id)}
                    title={
                      runningIds.includes(session.id)
                        ? "Cannot close while a response is running"
                        : "Close session"
                    }
                    className={`px-2 text-muted-foreground/70 hover:text-foreground disabled:cursor-not-allowed disabled:text-muted-foreground/35 ${sessions.length === 1 ? "hidden" : ""}`}
                  >
                    ×
                  </button>
                </div>
              ))}
            </Tabs.List>
            <button
              type="button"
              onClick={addSession}
              aria-label="New session"
              title="New session"
              className="size-8 shrink-0 rounded-md text-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              +
            </button>
          </div>
          <div className="mx-auto h-[calc(100%-2.5rem)] max-w-4xl">
            {sessions.map((session) => (
              <Tabs.Panel key={session.id} value={session.id} keepMounted className="h-full">
                <SessionRuntime
                  session={{ ...session, codexProjectName }}
                  hasCodexApi={hasCodexApi}
                  hasOpenAIKey={hasOpenAIKey}
                  hasOpenCodeApi={hasOpenCodeApi}
                  nativeOpenCode={nativeOpenCode}
                  isActive={activeId === session.id}
                  onUpdate={(update) => updateSession(session.id, update)}
                  onRunningChange={updateRunning}
                />
              </Tabs.Panel>
            ))}
          </div>
        </Tabs.Root>
      </main>
    </ExternalConnectionsProvider>
  );
};

export type SessionRuntimeProps = {
  hasCodexApi?: boolean;
  session: ChatSession;
  hasOpenAIKey: boolean;
  hasOpenCodeApi: boolean;
  nativeOpenCode: OpenCodeNativeAvailability;
  isActive: boolean;
  onUpdate: (update: Partial<ChatSession>) => void;
  onRunningChange: (id: string, running: boolean) => void;
};

const SessionRuntime = (props: SessionRuntimeProps) =>
  props.session.runTarget === "opencode:cli" || props.session.runTarget === "codex:cli" ? (
    <OpenCodeSessionRuntime {...props} />
  ) : props.session.runTarget === "opencode:native" ? (
    <OpenCodeNativeSessionRuntime {...props} />
  ) : props.session.runTarget === "ag-ui:http" || props.session.runTarget === "a2a:http" ? (
    <ExternalAgentSessionRuntime key={props.session.connectionId} {...props} />
  ) : (
    <AiSdkSessionRuntime {...props} />
  );

const AiSdkSessionRuntime = ({
  hasCodexApi,
  session,
  hasOpenAIKey,
  hasOpenCodeApi,
  nativeOpenCode,
  isActive,
  onUpdate,
  onRunningChange,
}: SessionRuntimeProps) => {
  const canSend = session.runTarget === "openai:vercel-ai" && hasOpenAIKey;
  const reportRunning = useCallback(
    (running: boolean) => onRunningChange(session.id, running),
    [onRunningChange, session.id],
  );
  const runtime = useChatRuntime({
    isSendDisabled: !canSend,
    sendAutomaticallyWhen: (options) =>
      canSend && lastAssistantMessageIsCompleteWithToolCalls(options),
    transport: new AssistantChatTransport({ api: "/api/chat" }),
  });

  return (
    <AssistantRuntimeProvider
      runtime={runtime}
      config={AuiConfig({ suggestions: Suggestions(["What can you help me with?"]) })}
    >
      <ModelContextBridge model={session.model} />
      <RunningStateReporter onRunningChange={reportRunning} />
      <SessionControlsProvider
        config={session}
        hasOpenAIKey={hasOpenAIKey}
        hasOpenCodeApi={hasOpenCodeApi}
        hasCodexApi={hasCodexApi}
        hasOpenCodeNative={nativeOpenCode.enabled}
        nativeOpenCodeReason={nativeOpenCode.enabled ? undefined : nativeOpenCode.reason}
        providerControls={
          <AiSdkSessionControls config={session} hasOpenAIKey={hasOpenAIKey} onChange={onUpdate} />
        }
        onChange={onUpdate}
      >
        <Thread components={THREAD_COMPONENTS} autoFocus={isActive} />
      </SessionControlsProvider>
    </AssistantRuntimeProvider>
  );
};

function RunningStateReporter({
  onRunningChange,
}: {
  onRunningChange: (running: boolean) => void;
}) {
  const isRunning = useAuiState((state) => state.thread.isRunning);
  useEffect(() => onRunningChange(isRunning), [isRunning, onRunningChange]);
  return null;
}

function ModelContextBridge({ model }: { model?: string }) {
  const aui = useAui();

  useEffect(() => {
    if (model === undefined) return;
    return aui.modelContext.register({
      getModelContext: () => ({ config: { modelName: model } }),
    });
  }, [aui, model]);

  return null;
}
