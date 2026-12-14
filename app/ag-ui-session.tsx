"use client";

import { useAgUiRuntime } from "@assistant-ui/react-ag-ui";
import { HttpAgent, type RunAgentInput } from "@ag-ui/client";
import { useMemo, useState } from "react";
import { agentFetchOptions, agentHeaders, agentUrl } from "@/lib/agent-connection";
import { ExternalAgentThread, type ExternalSessionProps } from "./external-agent-session";

export class LocalHttpAgent extends HttpAgent {
  protected override requestInit(input: RunAgentInput): RequestInit {
    return { ...super.requestInit(input), ...agentFetchOptions };
  }
}

export function ConnectedAgUi(props: ExternalSessionProps) {
  const { session, connection, token } = props;
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const agent = useMemo(
    () =>
      new LocalHttpAgent({
        url: agentUrl(connection.url),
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
  return <ExternalAgentThread {...props} runtime={runtime} outcomeUnknown={outcomeUnknown} />;
}
