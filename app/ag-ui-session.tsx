"use client";

import { AssistantRuntimeProvider, useAuiState } from "@assistant-ui/react";
import { useAgUiRuntime } from "@assistant-ui/react-ag-ui";
import { HttpAgent, type RunAgentInput } from "@ag-ui/client";
import { useEffect, useMemo, useState } from "react";
import { useExternalConnections } from "@/components/agent-connections";
import { SessionControlsProvider } from "@/components/assistant-ui/elements/session-controls-slot";
import { Thread } from "@/components/assistant-ui/elements/thread.aui";
import { agentFetchOptions, agentHeaders, type AgentConnection } from "@/lib/agent-connection";
import { AGENT_THREAD_COMPONENTS } from "./opencode-session";
import type { SessionRuntimeProps } from "./assistant";

export class LocalHttpAgent extends HttpAgent {
  protected override requestInit(input: RunAgentInput): RequestInit {
    return { ...super.requestInit(input), ...agentFetchOptions };
  }
}

export function AgUiSessionRuntime(props: SessionRuntimeProps) {
  const external = useExternalConnections();
  const connection = external?.connections.find((item) => item.id === props.session.connectionId);
  const [token, setToken] = useState("");
  const [credential, setCredential] = useState<string>();
  const back = () => props.onUpdate({ runTarget: null, connectionId: undefined });
  if (!external?.available || !connection)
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
  return <ConnectedAgUi {...props} connection={connection} token={credential} />;
}

function ConnectedAgUi(
  props: SessionRuntimeProps & { connection: AgentConnection; token?: string },
) {
  const { session, connection, token, onRunningChange } = props;
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const agent = useMemo(
    () =>
      new LocalHttpAgent({
        url: connection.url,
        threadId: session.id,
        headers: agentHeaders(token),
      }),
    [connection.url, session.id, token],
  );
  const runtime = useAgUiRuntime({
    agent,
    isSendDisabled: outcomeUnknown,
    onCancel: () => setOutcomeUnknown(true),
    onError: () => setOutcomeUnknown(true),
    autoCancelPendingToolCalls: false,
  });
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
          ) : undefined
        }
      >
        <Thread components={AGENT_THREAD_COMPONENTS} autoFocus={props.isActive} />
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
