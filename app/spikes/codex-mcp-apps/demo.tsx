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

type Part = {
  toolCallId: string;
  toolName: string;
  serverId: string;
  resourceUri: string;
  text: string;
  output: unknown;
};
type Started = { token: string; part: Part };
type Approval = { id: string; kind: string; prompt: string; tool?: string };
type Poll = {
  approvals: Approval[];
  turn?: { status: "running" } | { status: "done"; outcome: Outcome; part?: Part };
};
type Outcome = { turnStatus: string; toolStatus?: string; toolError?: string };

const post = (token: string | undefined, body: unknown) =>
  fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { "x-spike-session": token } : {}),
    },
    body: JSON.stringify(body),
  });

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
              app: {
                resourceUri: started.part.resourceUri,
                serverId: started.part.serverId,
              },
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
  const [session, setSession] = useState<{ token: string; part?: Part }>();
  const [poll, setPoll] = useState<Poll>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    let token: string | undefined;
    const realTurn = new URLSearchParams(window.location.search).get("mode") === "turn";
    void post(undefined, { method: realTurn ? "spike/turn" : "spike/start" })
      .then((res) =>
        res.ok
          ? (res.json() as Promise<Partial<Started>>)
          : Promise.reject(new Error(String(res.status))),
      )
      .then((body) => {
        token = body.token;
        if (cancelled && token) return void post(token, { method: "spike/end" });
        if (token) setSession({ token, ...(body.part ? { part: body.part } : {}) });
      })
      .catch((cause: Error) => !cancelled && setError(cause.message));
    return () => {
      cancelled = true;
    };
  }, []);
  const token = session?.token;
  useEffect(() => {
    if (!token) return;
    const timer = setInterval(() => {
      void post(token, { method: "session/poll" })
        .then((res) =>
          res.ok ? (res.json() as Promise<Poll>) : Promise.reject(new Error(String(res.status))),
        )
        .then(setPoll)
        .catch((cause: Error) => setError(cause.message));
    }, 500);
    return () => clearInterval(timer);
  }, [token]);
  const part = session?.part ?? (poll?.turn?.status === "done" ? poll.turn.part : undefined);
  const callId = part?.toolCallId;
  // each poll returns a fresh part object; keep Thread's input stable or the iframe remounts every poll
  const started = useMemo(() => (token && part ? { token, part } : undefined), [token, callId]);
  if (error) return <p>spike failed: {error}</p>;
  const outcome = poll?.turn?.status === "done" ? poll.turn.outcome : undefined;
  return (
    <main style={{ maxWidth: 640, margin: "2rem auto" }}>
      <h1>Codex MCP Apps spike (non-production)</h1>
      {poll?.approvals.map((approval) => (
        <div key={approval.id} data-testid="approval">
          <p>{approval.prompt}</p>
          {(["accept", "decline"] as const).map((decision) => (
            <button
              key={decision}
              onClick={() =>
                void post(token, {
                  method: "approval/resolve",
                  id: approval.id,
                  decision,
                })
              }
            >
              {decision === "accept" ? "Approve" : "Deny"}
            </button>
          ))}
        </div>
      ))}
      {outcome && !part && (
        <p data-testid="outcome">
          {outcome.turnStatus}: {outcome.toolError ?? outcome.toolStatus ?? "no app"}
        </p>
      )}
      {started ? <Thread started={started} /> : <p>waiting…</p>}
    </main>
  );
}
