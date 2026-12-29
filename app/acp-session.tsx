"use client";

import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  useAuiState,
} from "@assistant-ui/react";
import type {
  AppendMessage,
  RespondToToolApprovalOptions,
  ThreadMessageLike,
} from "@assistant-ui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RunTargetId } from "@/lib/run-target";
import { RunObservationSchema } from "@/lib/agent/contracts/run";
import { StartAgentRunReceiptSchema } from "@/lib/agent/contracts/http";
import { hasTerminalProjection, observeAcpRun } from "./acp-observer";
import {
  AgentilogueSessionControlsSlot,
  SessionControlsProvider,
} from "@/components/assistant-ui/elements/session-controls-slot";
import { Thread } from "@/components/assistant-ui/elements/thread.aui";
import type { ThreadComponents } from "@/components/assistant-ui/elements/thread.aui";
import {
  applyAgentObservation,
  assistantMessageFromSnapshot,
  type AssistantProjection,
  type PermissionRecord,
} from "./acp-projection";
import type { SessionConfigOption } from "@/lib/agent/contracts/run";
import { Option, Picker } from "@/components/assistant-ui/elements/session-controls";

export const AGENT_THREAD_COMPONENTS: ThreadComponents = {
  ComposerExtra: AgentilogueSessionControlsSlot,
};

type Session = {
  readonly id: string;
  readonly projectName: string;
  readonly openCodeProjectName: string;
  readonly runTarget: RunTargetId | null;
  readonly model?: string;
};

export type AcpSessionRuntimeProps = {
  readonly session: Session;
  readonly hasOpenAIKey: boolean;
  readonly hasOpenCodeApi: boolean;
  readonly hasCodexApi?: boolean;
  readonly hasCodexNativeApi?: boolean;
  readonly isActive: boolean;
  readonly onUpdate: (patch: Partial<Session>) => void;
  readonly onRunningChange: (id: string, running: boolean) => void;
};

export function AcpSessionRuntime({
  session,
  hasOpenAIKey,
  hasOpenCodeApi,
  hasCodexApi,
  hasCodexNativeApi,
  isActive,
  onUpdate,
  onRunningChange,
}: AcpSessionRuntimeProps) {
  const isCodex = session.runTarget === "codex:cli";
  const label = isCodex ? "codex" : "opencode";
  const endpoint = isCodex ? "/api/codex" : "/api/agent";
  const [messages, setMessages] = useState<ThreadMessageLike[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [isDisconnected, setIsDisconnected] = useState(false);
  const [configOptions, setConfigOptions] = useState<SessionConfigOption[]>([]);
  const activeRunId = useRef<string | null>(null);
  const retryRun = useRef<(() => void) | null>(null);
  const projection = useRef<(AssistantProjection & { messageId: string; createdAt: Date }) | null>(
    null,
  );
  const reportRunning = useCallback(
    (running: boolean) => onRunningChange(session.id, running),
    [onRunningChange, session.id],
  );
  const runObserver = useCallback(
    (runId: string, onObservation: (observation: unknown) => void) =>
      observeAcpRun(
        runId,
        onObservation,
        (state) => {
          setIsReconnecting(state === "reconnecting");
          setIsDisconnected(state === "disconnected");
        },
        fetch,
        undefined,
        endpoint,
      ),
    [endpoint],
  );

  const publishProjection = useCallback(
    (next: typeof projection.current) => {
      if (!next) return;
      projection.current = next;
      const assistant = assistantMessageFromSnapshot(
        next.snapshot,
        next.messageId,
        next.permissions,
        next.createdAt,
        label,
      );
      setMessages((current) => {
        const index = current.findIndex((message) => message.id === next.messageId);
        if (index < 0) return [...current, assistant];
        return current.map((message) => (message.id === next.messageId ? assistant : message));
      });
      if (next.snapshot.phase !== "running") {
        activeRunId.current = null;
        retryRun.current = null;
        setIsRunning(false);
      }
    },
    [label],
  );

  const consumeObservation = useCallback(
    (messageId: string, createdAt: Date, permissions: Map<string, PermissionRecord>) =>
      (raw: unknown) => {
        const observation = RunObservationSchema.parse(raw);
        const previous =
          projection.current?.messageId === messageId ? projection.current.snapshot : undefined;
        const snapshot = applyAgentObservation(previous, observation);
        setConfigOptions(snapshot.configOptions);
        if (observation.type === "snapshot") {
          const pendingIds = new Set<string>(
            observation.snapshot.pendingPermissions.map((permission) => permission.id),
          );
          for (const permission of observation.snapshot.pendingPermissions) {
            const record = permissions.get(permission.id);
            permissions.set(permission.id, { ...record, request: permission });
          }
          for (const [id, record] of permissions) {
            if (
              pendingIds.has(id) ||
              record.response !== undefined ||
              record.resolution !== undefined
            )
              continue;
            permissions.set(
              id,
              record.dispatchedResponse
                ? { ...record, response: record.dispatchedResponse, dispatchedResponse: undefined }
                : {
                    ...record,
                    resolution:
                      observation.snapshot.phase !== "running" &&
                      observation.snapshot.outcome.kind === "cancelled"
                        ? "cancelled"
                        : "expired",
                  },
            );
          }
        } else if (observation.event.type === "permission.requested") {
          const permission = observation.event.permission;
          const record = permissions.get(permission.id);
          permissions.set(permission.id, { ...record, request: permission });
        } else if (observation.event.type === "permission.resolved") {
          const record = permissions.get(observation.event.permissionId);
          if (record && record.response === undefined)
            permissions.set(
              observation.event.permissionId,
              record.dispatchedResponse
                ? { ...record, response: record.dispatchedResponse, dispatchedResponse: undefined }
                : { ...record, resolution: "cancelled" },
            );
        } else if (observation.event.type === "run.finished") {
          for (const [id, record] of permissions) {
            if (record.response !== undefined || record.resolution !== undefined) continue;
            permissions.set(id, {
              ...record,
              resolution: observation.event.outcome.kind === "cancelled" ? "cancelled" : "expired",
            });
          }
        }
        publishProjection({ snapshot, permissions, messageId, createdAt });
      },
    [publishProjection],
  );

  const onNew = useCallback(
    async (message: AppendMessage) => {
      const unsupportedInput = message.content.some((part) => part.type !== "text");
      const text = message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      const userMessage: ThreadMessageLike = {
        id: crypto.randomUUID(),
        role: "user",
        content: message.content,
        createdAt: new Date(),
      };
      const assistantId = crypto.randomUUID();
      const assistantCreatedAt = new Date();
      setMessages((current) => [...current, userMessage]);
      setIsRunning(true);
      let runId: string | undefined;
      try {
        if (unsupportedInput || !text.trim())
          throw new Error(`${label} currently supports text prompts only.`);
        const start = await fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            conversationId: session.id,
            input: [{ type: "text", text }],
            ...(configOptions.length === 0
              ? {}
              : {
                  configOptions: Object.fromEntries(
                    configOptions.map((option) => [option.id, option.currentValue]),
                  ),
                }),
          }),
        });
        if (!start.ok) throw new Error(`${label} could not admit this run.`);
        runId = StartAgentRunReceiptSchema.parse(await start.json()).runId;
        activeRunId.current = runId;
        const permissions = new Map<string, PermissionRecord>();
        const onObservation = consumeObservation(assistantId, assistantCreatedAt, permissions);
        retryRun.current = () => {
          void runObserver(runId!, onObservation);
        };
        await runObserver(runId, onObservation);
      } catch (error) {
        const failure =
          error instanceof Error && error.message.includes("text prompts")
            ? error.message
            : `${label} could not complete this run. Its final status may be unknown.`;
        const partial =
          projection.current?.messageId === assistantId
            ? assistantMessageFromSnapshot(
                projection.current.snapshot,
                assistantId,
                projection.current.permissions,
                assistantCreatedAt,
                label,
              )
            : undefined;
        const content =
          partial && Array.isArray(partial.content)
            ? [...partial.content, { type: "text" as const, id: "run-error", text: failure }]
            : [{ type: "text" as const, id: "run-error", text: failure }];
        setMessages((current) => {
          const failed: ThreadMessageLike = {
            id: assistantId,
            role: "assistant",
            content,
            status: { type: "incomplete", reason: "other" },
            createdAt: assistantCreatedAt,
          };
          const index = current.findIndex((item) => item.id === assistantId);
          if (index < 0) return [...current, failed];
          return current.map((item) => (item.id === assistantId ? failed : item));
        });
      } finally {
        const terminal = hasTerminalProjection(projection.current, assistantId);
        if (runId === undefined || terminal) {
          if (runId === undefined || activeRunId.current === runId) {
            activeRunId.current = null;
            retryRun.current = null;
          }
          setIsRunning(false);
          setIsReconnecting(false);
          setIsDisconnected(false);
          if (projection.current?.messageId === assistantId) projection.current = null;
        } else if (runId !== undefined) {
          setIsRunning(true);
        }
      }
    },
    [configOptions, consumeObservation, endpoint, label, runObserver, session.id],
  );

  const onRetry = useCallback(() => {
    if (!activeRunId.current || !retryRun.current) return;
    setIsDisconnected(false);
    setIsRunning(true);
    retryRun.current();
  }, []);

  const onCancel = useCallback(async () => {
    const runId = activeRunId.current;
    if (!runId) return;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "cancel", runId, conversationId: session.id }),
    });
    if (!response.ok) throw new Error(`${label} could not dispatch cancellation.`);
  }, [endpoint, label, session.id]);

  const onRespondToToolApproval = useCallback(
    async ({ approvalId, approved, optionId }: RespondToToolApprovalOptions) => {
      const runId = activeRunId.current;
      const current = projection.current;
      const permission = current?.permissions.get(approvalId);
      if (!runId || !current || !permission || !optionId)
        throw new Error(`This ${label} permission is no longer available.`);
      if (!permission.request.options.some((option) => option.id === optionId))
        throw new Error(`${label} did not offer that permission choice.`);
      current.permissions.set(approvalId, {
        ...permission,
        dispatchedResponse: { approved, optionId },
      });
      publishProjection(current);
      try {
        const result = await fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            kind: "permission.respond",
            runId,
            conversationId: session.id,
            decision: { permissionId: approvalId, optionId },
          }),
        });
        if (!result.ok) throw new Error(`${label} could not dispatch this permission choice.`);
      } catch (error) {
        current.permissions.set(approvalId, { ...permission });
        publishProjection(current);
        throw error;
      }
    },
    [endpoint, label, publishProjection, session.id],
  );

  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
    convertMessage: (message) => message,
    isRunning,
    isSendDisabled: isCodex ? !hasCodexApi : !hasOpenCodeApi,
    unstable_enableToolInvocations: false,
    onNew,
    onCancel,
    onRespondToToolApproval,
  });
  const configControls = configOptions.map((option) =>
    option.type === "select" ? (
      <Picker
        key={option.id}
        label={option.name}
        value={option.currentValue}
        disabled={isRunning}
        hint={option.description ?? undefined}
        formatValue={(value) =>
          option.options.find((item) => item.value === value)?.name ?? option.currentValue
        }
        onValueChange={(value) => {
          if (!option.options.some((item) => item.value === value)) return;
          setConfigOptions((current) =>
            current.map((item) =>
              item.id === option.id && item.type === "select"
                ? { ...item, currentValue: value }
                : item,
            ),
          );
        }}
      >
        {option.options.map((item) => (
          <Option key={item.value} value={item.value}>
            {item.name}
          </Option>
        ))}
      </Picker>
    ) : (
      <Picker
        key={option.id}
        label={option.name}
        value={String(option.currentValue)}
        disabled={isRunning}
        hint={option.description ?? undefined}
        formatValue={(value) => (value === "true" ? "On" : "Off")}
        onValueChange={(value) => {
          setConfigOptions((current) =>
            current.map((item) =>
              item.id === option.id && item.type === "boolean"
                ? { ...item, currentValue: value === "true" }
                : item,
            ),
          );
        }}
      >
        <Option value="true">On</Option>
        <Option value="false">Off</Option>
      </Picker>
    ),
  );
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <RunningStateReporter onRunningChange={reportRunning} />
      {isReconnecting ? (
        <p role="status" className="px-4 py-1 text-xs text-amber-700 dark:text-amber-300">
          {label} observation disconnected; reconnecting. The run remains active and can still be
          stopped.
        </p>
      ) : null}
      {isDisconnected ? (
        <div
          role="status"
          className="flex items-center gap-2 px-4 py-1 text-xs text-amber-700 dark:text-amber-300"
        >
          <span>
            {label} observation disconnected. The run remains active and can still be stopped.
          </span>
          <button type="button" className="underline" onClick={onRetry}>
            Retry
          </button>
        </div>
      ) : null}
      <SessionControlsProvider
        config={session}
        hasOpenAIKey={hasOpenAIKey}
        hasOpenCodeApi={hasOpenCodeApi}
        hasCodexApi={hasCodexApi}
        hasCodexNativeApi={hasCodexNativeApi}
        providerControls={configControls}
        onChange={onUpdate}
      >
        <Thread components={AGENT_THREAD_COMPONENTS} autoFocus={isActive} />
      </SessionControlsProvider>
    </AssistantRuntimeProvider>
  );
}

function RunningStateReporter({
  onRunningChange,
}: {
  onRunningChange: (running: boolean) => void;
}) {
  const isRunning = useAuiState((state) => state.thread.isRunning);
  useEffect(() => onRunningChange(isRunning), [isRunning, onRunningChange]);
  return null;
}
