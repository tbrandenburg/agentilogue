"use client";

import { AssistantRuntimeProvider, useAuiState, type AssistantRuntime } from "@assistant-ui/react";
import { useEffect, useState, type ReactNode } from "react";
import { useExternalConnections } from "@/components/agent-connections";
import { SessionControlsProvider } from "@/components/assistant-ui/elements/session-controls-slot";
import { Thread } from "@/components/assistant-ui/elements/thread.aui";
import type { AgentConnection } from "@/lib/agent-connection";
import { AGENT_THREAD_COMPONENTS } from "./opencode-session";
import { ExternalText, ExternalImage, ExternalFile } from "@/components/external-agent-content";
import type { SessionRuntimeProps } from "./assistant";
import { ConnectedAgUi } from "./ag-ui-session";
import { ConnectedA2A } from "./a2a-session";

export type ExternalSessionProps = SessionRuntimeProps & {
  connection: AgentConnection;
  token?: string;
};

export function ExternalAgentSessionRuntime(props: SessionRuntimeProps) {
  const external = useExternalConnections();
  const connection = external?.connections.find((item) => item.id === props.session.connectionId);
  const [token, setToken] = useState("");
  const [credential, setCredential] = useState<string>();
  const back = () => props.onUpdate({ runTarget: null, connectionId: undefined });
  if (
    !external?.available ||
    !connection ||
    props.session.runTarget !== (connection.protocol === "a2a" ? "a2a:http" : "ag-ui:http")
  )
    return (
      <button type="button" onClick={back}>
        Agent unavailable · Choose another runtime
      </button>
    );
  if (connection.authType === "bearer" && !credential)
    return (
      <form
        className="mx-auto mt-8 grid max-w-md gap-3 rounded-lg border p-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (token.trim()) {
            setCredential(token.trim());
            setToken("");
          }
        }}
      >
        <label>
          {connection.name} bearer token
          <input
            type="password"
            autoComplete="off"
            className="w-full rounded-md border bg-background p-2"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            required
          />
        </label>
        <button type="submit">Connect</button>
        <button type="button" onClick={back}>
          Choose another runtime
        </button>
      </form>
    );
  return connection.protocol === "a2a" ? (
    <ConnectedA2A {...props} connection={connection} token={credential} />
  ) : (
    <ConnectedAgUi {...props} connection={connection} token={credential} />
  );
}

const EXTERNAL_THREAD_COMPONENTS = {
  ...AGENT_THREAD_COMPONENTS,
  AssistantText: ExternalText,
  AssistantImage: ExternalImage,
  AssistantFile: ExternalFile,
};

export function ExternalAgentThread(
  props: ExternalSessionProps & {
    runtime: AssistantRuntime;
    outcomeUnknown: boolean;
    details?: ReactNode;
  },
) {
  const { session, onRunningChange, runtime, outcomeUnknown } = props;
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ExternalRunningReporter id={session.id} onRunningChange={onRunningChange} />
      <SessionControlsProvider
        config={session}
        hasOpenAIKey={props.hasOpenAIKey}
        hasOpenCodeApi={props.hasOpenCodeApi}
        hasCodexApi={props.hasCodexApi}
        hasOpenCodeNative={props.nativeOpenCode.enabled}
        onChange={props.onUpdate}
        providerControls={
          outcomeUnknown ? (
            <span
              className="text-xs text-muted-foreground"
              title="Transport stopped or failed; backend execution is unverified. Start a new conversation after checking the backend."
            >
              Backend outcome unknown
            </span>
          ) : (
            props.details
          )
        }
      >
        <Thread components={EXTERNAL_THREAD_COMPONENTS} autoFocus={props.isActive} />
      </SessionControlsProvider>
    </AssistantRuntimeProvider>
  );
}

function ExternalRunningReporter({
  id,
  onRunningChange,
}: {
  id: string;
  onRunningChange: SessionRuntimeProps["onRunningChange"];
}) {
  const isRunning = useAuiState((state) => state.thread.isRunning);
  useEffect(() => {
    onRunningChange(id, isRunning);
  }, [id, isRunning, onRunningChange]);
  return null;
}
