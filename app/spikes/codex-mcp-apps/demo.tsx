"use client";

import {
  AssistantRuntimeProvider,
  AuiConfig,
  McpAppRenderer,
  McpAppsRemoteHost,
  MessagePrimitive,
  ThreadPrimitive,
  Tools,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { useEffect, useMemo, useState } from "react";

const ENDPOINT = "/api/spikes/codex-mcp-apps";

type Started = {
  token: string;
  part: {
    toolCallId: string;
    toolName: string;
    serverId: string;
    resourceUri: string;
    text: string;
    output: unknown;
  };
};

const Message = () => (
  <MessagePrimitive.Parts>
    {({ part }) =>
      part.type === "tool-call" ? (
        <div data-testid="tool-part">{part.toolUI ?? <span>no MCP App</span>}</div>
      ) : null
    }
  </MessagePrimitive.Parts>
);

function Thread({ started }: { started: Started }) {
  const messages = useMemo<ThreadMessageLike[]>(
    () => [
      {
        id: "spike",
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: started.part.toolCallId,
            toolName: started.part.toolName,
            args: {},
            result: started.part.text,
            mcp: {
              app: { resourceUri: started.part.resourceUri, serverId: started.part.serverId },
            },
          },
        ],
      },
    ],
    [started],
  );
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage: (message) => message,
    onNew: async () => {},
  });
  const config = useMemo(
    () =>
      AuiConfig({
        tools: Tools({
          mcpApp: McpAppRenderer({
            host: McpAppsRemoteHost({
              url: ENDPOINT,
              headers: { "x-spike-session": started.token },
            }),
            forPart: () => ({ output: started.part.output }),
          }),
        }),
      }),
    [started],
  );
  return (
    <AssistantRuntimeProvider runtime={runtime} config={config}>
      <ThreadPrimitive.Messages components={{ Message }} />
    </AssistantRuntimeProvider>
  );
}

export function Demo() {
  const [started, setStarted] = useState<Started>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    const realTurn = new URLSearchParams(window.location.search).get("mode") === "turn";
    void fetch(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(
        realTurn ? { method: "spike/turn", decision: "accept" } : { method: "spike/start" },
      ),
    })
      .then((res) =>
        res.ok ? (res.json() as Promise<Started>) : Promise.reject(new Error(String(res.status))),
      )
      .then((body) => {
        if (cancelled) return;
        if (!realTurn) return setStarted(body as Started);
        const turn = body as { start?: Started };
        if (turn.start) setStarted(turn.start);
        else setError("turn produced no completed MCP App tool call");
      })
      .catch((cause: Error) => !cancelled && setError(cause.message));
    return () => {
      cancelled = true;
    };
  }, []);
  if (error) return <p>spike failed: {error}</p>;
  if (!started) return <p>starting…</p>;
  return (
    <main style={{ maxWidth: 640, margin: "2rem auto" }}>
      <h1>Codex MCP Apps spike (non-production)</h1>
      <Thread started={started} />
    </main>
  );
}
