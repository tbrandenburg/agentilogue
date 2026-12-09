"use client";

import {
  A2AClient,
  useA2ARuntime,
  useA2AAgentCard,
  useA2ATask,
  useA2AArtifacts,
  type A2AAgentCard,
} from "@assistant-ui/react-a2a";
import { useEffect, useMemo, useState } from "react";
import { agentFetchOptions, agentHeaders } from "@/lib/agent-connection";
import { withArtifactText } from "@/lib/a2a-artifact-text";
import { supportsA2ACard } from "@/lib/a2a-connection";
import { ExternalAgentThread, type ExternalSessionProps } from "./external-agent-session";

class ArtifactTextClient extends A2AClient {
  override streamMessage(...args: Parameters<A2AClient["streamMessage"]>) {
    return withArtifactText(super.streamMessage(...args));
  }
}

export function ConnectedA2A(props: ExternalSessionProps) {
  const { connection, token } = props;
  const client = useMemo(
    () =>
      new ArtifactTextClient({
        baseUrl: connection.url,
        headers: agentHeaders(token),
        fetchOptions: agentFetchOptions,
      }),
    [connection.url, token],
  );
  const [card, setCard] = useState<A2AAgentCard>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    void client
      .getAgentCard(signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        if (supportsA2ACard(value, connection.url, Boolean(token))) setCard(value);
        else setFailed(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [client, connection.url, token]);
  if (!card)
    return (
      <div className="mx-auto mt-8 grid max-w-md gap-3 rounded-lg border p-4 text-sm">
        <p role={failed ? "alert" : "status"}>
          {failed
            ? "Agent Card unavailable or unsupported. This lane requires A2A 1.0 HTTP+JSON on the configured origin with compatible authentication."
            : "Discovering A2A agent…"}
        </p>
        <button
          type="button"
          onClick={() => props.onUpdate({ runTarget: null, connectionId: undefined })}
        >
          Choose another runtime
        </button>
      </div>
    );
  return <A2ARuntime {...props} client={client} card={card} />;
}

function A2ARuntime(props: ExternalSessionProps & { client: A2AClient; card: A2AAgentCard }) {
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const runtime = useA2ARuntime({
    client: props.client,
    isSendDisabled: outcomeUnknown,
    onCancel: () => setOutcomeUnknown(true),
    onError: () => setOutcomeUnknown(true),
  });
  return (
    <ExternalAgentThread
      {...props}
      runtime={runtime}
      outcomeUnknown={outcomeUnknown}
      details={<A2ADetails fallbackName={props.card.name} />}
    />
  );
}

function A2ADetails({ fallbackName }: { fallbackName: string }) {
  const card = useA2AAgentCard();
  const task = useA2ATask();
  const artifacts = useA2AArtifacts();
  return (
    <span
      className="max-w-40 truncate text-xs text-muted-foreground"
      title={`${card?.name ?? fallbackName} · ${task?.status.state ?? "Ready"} · ${artifacts.length} artifacts`}
    >
      {task?.status.state ?? "A2A ready"}
    </span>
  );
}
