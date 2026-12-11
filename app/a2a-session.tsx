"use client";

import {
  type A2AClient,
  useA2ARuntime,
  useA2AAgentCard,
  useA2ATask,
  useA2AArtifacts,
  type A2AAgentCard,
} from "@assistant-ui/react-a2a";
import { useEffect, useState } from "react";
import { A2AInterfaceClient, fetchA2ACard } from "@/lib/a2a-client";
import { selectA2AInterface } from "@/lib/a2a-connection";
import { ExternalAgentThread, type ExternalSessionProps } from "./external-agent-session";

export function ConnectedA2A(props: ExternalSessionProps) {
  const { connection, token } = props;
  const [ready, setReady] = useState<{ card: A2AAgentCard; client: A2AClient }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    setReady(undefined);
    setFailed(false);
    void fetchA2ACard(connection.url, token, signal)
      .then((card) => {
        if (controller.signal.aborted) return;
        const iface = selectA2AInterface(card, connection.url, Boolean(token));
        if (iface) setReady({ card, client: new A2AInterfaceClient(iface, card, token) });
        else setFailed(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [connection.url, token]);
  if (!ready)
    return (
      <div className="mx-auto mt-8 grid max-w-md gap-3 rounded-lg border p-4 text-sm">
        <p role={failed ? "alert" : "status"}>
          {failed
            ? "Agent Card unavailable or unsupported. This lane requires an A2A 1.0 HTTP+JSON or JSON-RPC interface on the configured origin with compatible authentication."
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
  return <A2ARuntime {...props} client={ready.client} card={ready.card} />;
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
