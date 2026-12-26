"use client";

import { OpenCode } from "@opencode/client";
import {
  AssistantRuntimeProvider,
  useAuiState,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import type {
  AppendMessage,
  RespondToToolApprovalOptions,
  ThreadMessageLike,
  ToolApprovalOption,
  ToolCallMessagePartProps,
} from "@assistant-ui/react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Thread } from "@/components/assistant-ui/elements/thread.aui";
import type { ThreadComponents } from "@/components/assistant-ui/elements/thread.aui";
import { ToolFallback as ThreadDefaultToolFallback } from "@/components/assistant-ui/elements/tool-fallback.aui";
import { SessionControlsProvider } from "@/components/assistant-ui/elements/session-controls-slot";
import { NativeOpenCodeSessionControls } from "@/components/assistant-ui/elements/native-opencode-session-controls";
import type { OpenCodeNativeAvailability } from "@/lib/opencode-native-config";
import { isOpenCodeNativeOriginAllowed } from "@/lib/opencode-native-config";
import { createOpenCodeRunGuard } from "@/lib/opencode-native-run-guard";
import { discoverNativeCatalog, nativeSelectionAvailable } from "@/lib/native-selection";
import type { NativeCatalog, NativeSelection } from "@/lib/native-selection";
import { projectNativeHistory } from "@/lib/native-opencode-messages";
import type { RunTargetId } from "@/lib/run-target";
import { AGENT_THREAD_COMPONENTS } from "./opencode-session";
import { NativeOpenCodeStatus } from "./opencode-native-status";

type NativeSession = NativeSelection & {
  id: string;
  projectName: string;
  openCodeProjectName: string;
  runTarget: RunTargetId | null;
  model?: string;
  nativeSessionId?: string;
};

type Props = {
  session: NativeSession;
  hasOpenAIKey: boolean;
  hasOpenCodeApi: boolean;
  hasCodexApi?: boolean;
  nativeOpenCode: OpenCodeNativeAvailability;
  isActive: boolean;
  onUpdate: (patch: Partial<NativeSession>) => void;
  onRunningChange: (id: string, running: boolean) => void;
};

export function OpenCodeNativeSessionRuntime(props: Props) {
  const [connectionStatus, setConnectionStatus] = useState<"checking" | "connected" | "error">(
    "checking",
  );
  const [probeAttempt, setProbeAttempt] = useState(0);
  const [error, setError] = useState<string>();
  const [originMatches, setOriginMatches] = useState(false);
  const availability = props.nativeOpenCode;

  useEffect(() => {
    setOriginMatches(
      availability.enabled &&
        Boolean(availability.appOrigin) &&
        isOpenCodeNativeOriginAllowed(availability.appOrigin ?? "", window.location.origin),
    );
  }, [availability]);

  useEffect(() => {
    if (!availability.enabled || !originMatches) return;
    let active = true;
    const client = createNativeClient();
    void client.server.info().then(
      () => {
        if (active) setConnectionStatus("connected");
      },
      () => {
        if (active) {
          setError("Could not connect to the running opencode service");
          setConnectionStatus("error");
        }
      },
    );
    return () => {
      active = false;
    };
  }, [availability.enabled, originMatches, probeAttempt]);

  if (!availability.enabled) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        opencode · Native unavailable: {availability.reason}.
      </p>
    );
  }
  if (!originMatches) {
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        opencode · Native unavailable: waiting for the configured app origin to be confirmed.
      </p>
    );
  }
  if (connectionStatus === "checking") {
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        Connecting to local opencode…
      </p>
    );
  }
  if (connectionStatus === "error") {
    return (
      <div className="mx-auto mt-8 flex max-w-md flex-col gap-3 rounded-lg border p-4">
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
        <button
          type="button"
          onClick={() => {
            setError(undefined);
            setConnectionStatus("checking");
            setProbeAttempt((attempt) => attempt + 1);
          }}
          className="self-start rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground"
        >
          Retry connection
        </button>
      </div>
    );
  }

  return <ConnectedOpenCodeSession {...props} />;
}

function createNativeClient(fetcher: typeof fetch = fetch) {
  return OpenCode.make({
    baseUrl: `${window.location.origin}/api/native-opencode`,
    fetch: fetcher,
  });
}

function ConnectedOpenCodeSession({
  session,
  hasOpenAIKey,
  hasOpenCodeApi,
  hasCodexApi,
  nativeOpenCode,
  isActive,
  onUpdate,
  onRunningChange,
}: Props) {
  const guard = useMemo(() => {
    const key = `agentilogue:native-cancellation:${session.id}`;
    return createOpenCodeRunGuard(fetch, {
      load: () => window.sessionStorage.getItem(key),
      save: (value) => window.sessionStorage.setItem(key, value),
    });
  }, [session.id]);
  const [client] = useState(() => createNativeClient(guard.fetch));
  const [messages, setMessages] = useState<ThreadMessageLike[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [isRestoring, setIsRestoring] = useState(Boolean(session.nativeSessionId));
  const [catalog, setCatalog] = useState<NativeCatalog>();
  const [catalogError, setCatalogError] = useState<string>();
  const pending = useRef(
    new Map<string, { sessionID: string; action: string; resources: string[] }>(),
  );
  const nativeSessionId = useRef(session.nativeSessionId);
  nativeSessionId.current = session.nativeSessionId;
  const selectionAvailable = nativeSelectionAvailable(catalog, session);

  useEffect(() => {
    const controller = new AbortController();
    void discoverNativeCatalog(client, controller.signal).then(
      (discovered) => {
        if (!controller.signal.aborted) setCatalog(discovered);
      },
      () => {
        if (!controller.signal.aborted) {
          setCatalogError("opencode model and agent discovery failed. Reconnect to retry.");
        }
      },
    );
    return () => controller.abort();
  }, [client]);

  useEffect(() => {
    if (!session.nativeSessionId) {
      setIsRestoring(false);
      return;
    }
    const sessionID = session.nativeSessionId;
    const controller = new AbortController();
    setIsRestoring(true);
    void Promise.all([
      client.session.context({ sessionID }),
      client.permission.list({ sessionID }),
      client.session.active(),
    ]).then(
      ([history, permissions, active]) => {
        if (controller.signal.aborted) return;
        setMessages(permissions.reduce(appendPermission, projectNativeHistory(history)));
        for (const permission of permissions) pending.current.set(permission.id, permission);
        guard.trackPending(pending.current.keys());
        setIsRunning(Boolean(active[sessionID]));
        setIsRestoring(false);
      },
      () => {
        if (!controller.signal.aborted) {
          setCatalogError("Could not restore the opencode session. Reload before sending again.");
        }
      },
    );
    return () => controller.abort();
  }, [client, guard, session.nativeSessionId]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const events = client.event.subscribe({
          types: [
            "session.text.delta",
            "session.execution.started",
            "session.execution.succeeded",
            "session.execution.failed",
            "session.execution.interrupted",
            "session.tool.called",
            "session.tool.success",
            "session.tool.failed",
            "permission.asked",
            "permission.replied",
          ],
          signal: controller.signal,
        });
        for await (const event of events) {
          if (controller.signal.aborted) return;
          if (event.type === "session.text.delta") {
            if (event.data.sessionID !== nativeSessionId.current) continue;
            setMessages((current) =>
              appendTextDelta(current, event.data.assistantMessageID, event.data.delta),
            );
          }
          if (
            (event.type === "session.tool.called" ||
              event.type === "session.tool.success" ||
              event.type === "session.tool.failed") &&
            event.data.sessionID === nativeSessionId.current
          ) {
            const history = await client.session.context({ sessionID: event.data.sessionID });
            if (!controller.signal.aborted) setMessages(projectNativeHistory(history));
          }
          if (
            event.type === "session.execution.started" &&
            event.data.sessionID === nativeSessionId.current
          ) {
            setIsRunning(true);
          }
          if (
            (event.type === "session.execution.succeeded" ||
              event.type === "session.execution.failed" ||
              event.type === "session.execution.interrupted") &&
            event.data.sessionID === nativeSessionId.current
          ) {
            setIsRunning(false);
            const history = await client.session.context({ sessionID: event.data.sessionID });
            if (!controller.signal.aborted) setMessages(projectNativeHistory(history));
          }
          if (
            event.type === "permission.asked" &&
            event.data.sessionID === nativeSessionId.current
          ) {
            pending.current.set(event.data.id, event.data);
            guard.trackPending(pending.current.keys());
            setMessages((current) => appendPermission(current, event.data));
          }
          if (
            event.type === "permission.replied" &&
            event.data.sessionID === nativeSessionId.current
          ) {
            pending.current.delete(event.data.requestID);
            guard.trackPending(pending.current.keys());
          }
        }
      } catch (subscriptionError) {
        if (!controller.signal.aborted) {
          setCatalogError(
            subscriptionError instanceof Error
              ? "opencode event connection closed. Reconnect to restore live status."
              : "opencode event connection failed.",
          );
        }
      }
    })();
    return () => controller.abort();
  }, [client, guard]);

  const onNew = useCallback(
    async (message: AppendMessage) => {
      const unsupportedInput = message.content.some((part) => part.type !== "text");
      const text = message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      if (unsupportedInput || !text.trim())
        throw new Error("opencode currently supports text prompts only.");
      setIsRunning(true);
      setMessages((current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          role: "user",
          content: [{ type: "text", text }],
          createdAt: new Date(),
        },
      ]);
      try {
        const currentID = session.nativeSessionId;
        const nativeSession = currentID
          ? { id: currentID }
          : await client.session.create({
              title: text.slice(0, 80),
              ...(session.nativeAgent ? { agent: session.nativeAgent } : {}),
              ...(session.nativeModel
                ? {
                    model: {
                      id: session.nativeModel.modelID,
                      providerID: session.nativeModel.providerID,
                    },
                  }
                : {}),
            });
        nativeSessionId.current = nativeSession.id;
        if (!currentID) onUpdate({ nativeSessionId: nativeSession.id });
        await client.session.prompt({ sessionID: nativeSession.id, text });
        await client.experimental.session.wait({ sessionID: nativeSession.id });
        const history = await client.session.context({ sessionID: nativeSession.id });
        setMessages(projectNativeHistory(history));
        setIsRunning(false);
      } catch (sendError) {
        setMessages((current) => [
          ...current,
          {
            id: crypto.randomUUID(),
            role: "assistant",
            content: [
              {
                type: "text",
                text: `Could not confirm opencode's final status. Inspect the native session and partial work before retrying. ${sendError instanceof Error ? sendError.message : ""}`,
              },
            ],
            status: { type: "incomplete", reason: "error" },
            createdAt: new Date(),
          },
        ]);
        const currentID = nativeSessionId.current;
        if (!currentID) {
          setIsRunning(false);
          return;
        }
        try {
          const active = await client.session.active();
          setIsRunning(Boolean(active[currentID]));
        } catch {
          setIsRunning(true);
        }
      }
    },
    [client, onUpdate, session.nativeAgent, session.nativeModel, session.nativeSessionId],
  );

  const onCancel = useCallback(async () => {
    if (!session.nativeSessionId) return;
    await client.session.interrupt({ sessionID: session.nativeSessionId });
  }, [client, session.nativeSessionId]);

  const onRespondToToolApproval = useCallback(
    async ({ approvalId, optionId }: RespondToToolApprovalOptions) => {
      const permission = pending.current.get(approvalId);
      if (!permission || !optionId)
        throw new Error("This opencode permission is no longer available.");
      const decision = optionId === "reject" ? "reject" : optionId === "always" ? "always" : "once";
      await client.permission.reply({
        sessionID: permission.sessionID,
        requestID: approvalId,
        decision,
      });
    },
    [client],
  );
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
    convertMessage: (message) => message,
    isRunning,
    isSendDisabled: !selectionAvailable || isRestoring,
    unstable_enableToolInvocations: false,
    onNew,
    onCancel,
    onRespondToToolApproval,
  });
  const reportRunning = useCallback(
    (running: boolean) => onRunningChange(session.id, running),
    [onRunningChange, session.id],
  );

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <NativeGuardContext.Provider value={guard}>
        <NativeRunningStateReporter onRunningChange={reportRunning} />
        <NativeOpenCodeStatus client={client} sessionId={session.nativeSessionId} />
        <SessionControlsProvider
          config={session}
          hasOpenAIKey={hasOpenAIKey}
          hasOpenCodeApi={hasOpenCodeApi}
          hasCodexApi={hasCodexApi}
          hasOpenCodeNative={nativeOpenCode.enabled}
          providerControls={
            <NativeOpenCodeSessionControls
              config={session}
              catalog={catalog}
              selectionReason={
                catalogError ??
                (catalog && !selectionAvailable
                  ? "Saved native selection is unavailable on this server. Start a new session to choose again."
                  : undefined)
              }
              onChange={onUpdate}
            />
          }
          onChange={onUpdate}
        >
          <Thread components={NATIVE_THREAD_COMPONENTS} autoFocus={isActive} />
        </SessionControlsProvider>
      </NativeGuardContext.Provider>
    </AssistantRuntimeProvider>
  );
}

function appendTextDelta(messages: ThreadMessageLike[], messageId: string, delta: string) {
  const previous = messages.find((message) => message.id === messageId);
  if (previous) {
    return messages.map((message) =>
      message.id === messageId
        ? {
            ...message,
            content:
              typeof message.content === "string"
                ? message.content + delta
                : message.content.map((part) =>
                    part.type === "text" ? { ...part, text: part.text + delta } : part,
                  ),
          }
        : message,
    );
  }
  return [
    ...messages,
    {
      id: messageId,
      role: "assistant" as const,
      content: [{ type: "text" as const, id: `${messageId}:text`, text: delta }],
      status: { type: "running" as const },
      createdAt: new Date(),
    },
  ];
}

function appendPermission(
  messages: ThreadMessageLike[],
  permission: { id: string; action: string; resources: string[]; message?: string },
) {
  const options: ToolApprovalOption[] = [
    { id: "once", label: "Allow once", kind: "allow-once" },
    { id: "always", label: "Always allow", kind: "allow-always" },
    { id: "reject", label: "Reject", kind: "reject-once" },
  ];
  const content = {
    type: "tool-call" as const,
    toolCallId: permission.id,
    toolName: permission.action,
    args: { resources: permission.resources },
    argsText: JSON.stringify({ resources: permission.resources }, null, 2),
    isPreliminary: true,
    approval: {
      id: permission.id,
      prompt: permission.message ?? `Allow ${permission.action}?`,
      options,
    },
  };
  const previous = [...messages].reverse().find((message) => message.role === "assistant");
  if (!previous) {
    return [
      ...messages,
      {
        id: `permission:${permission.id}`,
        role: "assistant" as const,
        content: [content],
        status: { type: "requires-action" as const, reason: "tool-calls" as const },
        createdAt: new Date(),
      },
    ];
  }
  return messages.map((message) =>
    message.id === previous.id
      ? {
          ...message,
          content: [
            ...(typeof message.content === "string"
              ? [{ type: "text" as const, text: message.content }]
              : message.content),
            content,
          ],
          status: { type: "requires-action" as const, reason: "tool-calls" as const },
        }
      : message,
  );
}

const NATIVE_THREAD_COMPONENTS: ThreadComponents = {
  ...AGENT_THREAD_COMPONENTS,
  ToolFallback: NativeToolFallback,
};

function NativeToolFallback(props: ToolCallMessagePartProps) {
  const guard = useGuardContext();
  useSyncExternalStore(guard.subscribe, guard.getSnapshot, guard.getSnapshot);
  const { isInvalidated } = guard;
  if (
    props.approval?.id &&
    props.approval.approved === undefined &&
    props.approval.resolution === undefined &&
    isInvalidated(props.approval.id)
  ) {
    return (
      <p className="text-xs text-muted-foreground">Cancelled — approval no longer available</p>
    );
  }
  return <ThreadDefaultToolFallback {...props} />;
}

const NativeGuardContext = createContext<ReturnType<typeof createOpenCodeRunGuard> | null>(null);

function useGuardContext() {
  const guard = useContext(NativeGuardContext);
  if (!guard) throw new Error("opencode native run guard is unavailable");
  return guard;
}

function NativeRunningStateReporter({
  onRunningChange,
}: {
  onRunningChange: (running: boolean) => void;
}) {
  const isRunning = useAuiState((state) => state.thread.isRunning);
  useEffect(() => onRunningChange(isRunning), [isRunning, onRunningChange]);
  return null;
}
