"use client";

import {
  AuiConfig,
  McpAppRenderer,
  McpAppsRemoteHost,
  Tools,
  useExternalStoreRuntime,
  type AppendMessage,
  type RespondToToolApprovalOptions,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Poll } from "@/lib/agent/codex-app-server-spike/gateway";
import type { Part } from "@/lib/agent/codex-app-server-spike/turn";
import { applyPoll, canSendNext, isRunning, project, rollbackTurn, type View } from "./projection";

const ENDPOINT = "/api/spikes/codex-mcp-apps";
const POLL_MS = 500;

const call = (token: string | undefined, body: unknown, keepalive = false) =>
  fetch(ENDPOINT, {
    method: "POST",
    keepalive,
    headers: {
      "content-type": "application/json",
      ...(token ? { "x-spike-session": token } : {}),
    },
    body: JSON.stringify(body),
  });

class GatewayError extends Error {
  constructor(readonly status: number) {
    super(`gateway ${status}`);
  }
}

const json = async <T>(res: Response): Promise<T> => {
  if (!res.ok) throw new GatewayError(res.status);
  return (await res.json()) as T;
};

// Stock assistant-ui wiring: an external-store runtime fed by the gateway's poll, MCP App parts
// rendered by McpAppRenderer, approvals answered through the runtime's tool-approval path.
export function useCodexRuntime(fixture: boolean, canSend: boolean) {
  const [theme, setTheme] = useState<"light" | "dark">("dark");
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setTheme(root.classList.contains("dark") ? "dark" : "light");
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  const [token, setToken] = useState<string>();
  const [view, setView] = useState<View>({ turns: [], ops: [], answers: new Map() });
  const tokenRef = useRef<string | undefined>(undefined);
  tokenRef.current = token;
  const starting = useRef(false);
  const interruptPending = useRef(false);
  const unmounted = useRef(false);
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
    };
  }, []);

  const begin = useCallback(
    async (prompt: string | undefined, superseded?: () => boolean) => {
      const body = await json<{ token: string; seq?: number; part?: Part }>(
        await call(
          undefined,
          fixture ? { method: "spike/start" } : { method: "spike/turn", prompt },
        ),
      );
      if (superseded?.() || unmounted.current)
        return void call(body.token, { method: "spike/end" }).catch(() => undefined);
      setView((prev) => ({
        ...prev,
        turns: body.part
          ? [{ seq: 0, items: [{ type: "app", part: body.part }], seen: [] }]
          : [{ seq: body.seq ?? 1, prompt, items: [], seen: [] }],
      }));
      setToken(body.token);
      if (interruptPending.current) await call(body.token, { method: "session/interrupt" });
    },
    [fixture],
  );

  useEffect(() => {
    if (!fixture) return;
    let cancelled = false; // StrictMode runs this effect twice: end the session the first run started
    void begin(undefined, () => cancelled).catch((e: Error) =>
      setView((prev) => ({ ...prev, error: e.message })),
    );
    return () => {
      cancelled = true;
    };
  }, [fixture, begin]);

  useEffect(() => {
    if (!token) return;
    let ended = false;
    let inFlight = false;
    const end = () => {
      if (ended) return;
      ended = true;
      void call(token, { method: "spike/end" }, true).catch(() => undefined);
    };
    const timer = setInterval(() => {
      if (inFlight || ended) return;
      inFlight = true;
      void call(token, { method: "session/poll" })
        .then((res) => json<Poll>(res))
        .then((poll) => ended || setView((prev) => applyPoll(prev, poll)))
        .catch((e: Error) => {
          if (ended) return;
          clearInterval(timer);
          setView((prev) => ({
            ...prev,
            error: `Codex session ended: ${e.message}`,
          }));
        })
        .finally(() => {
          inFlight = false;
        });
    }, POLL_MS);
    window.addEventListener("pagehide", end);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pagehide", end);
      end();
    };
  }, [token]);

  const onNew = useCallback(
    async (message: AppendMessage) => {
      const prompt = message.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
      const last = view.turns.at(-1);
      if (!canSend || starting.current || !canSendNext(view)) return;
      starting.current = true;
      try {
        const seq = (last?.seq ?? 0) + 1;
        const next = { seq, prompt, items: [], seen: [] };
        // optimistic: a poll that sees the new sequence before the response must not add a second turn
        setView((prev) => ({
          ...prev,
          turns: tokenRef.current ? [...prev.turns, next] : [next],
        }));
        if (!tokenRef.current) await begin(prompt);
        else {
          const accepted = await json<{ seq: number }>(
            await call(tokenRef.current, {
              method: "spike/continue",
              prompt,
              expectedSeq: seq - 1,
            }),
          );
          if (accepted.seq !== seq) throw new Error("unexpected turn sequence");
        }
      } catch (e) {
        // 4xx on /continue means nothing started: undo the optimistic turn; network/5xx stays locked
        const rejected =
          tokenRef.current && e instanceof GatewayError && e.status >= 400 && e.status < 500;
        if (rejected) return void setView((prev) => rollbackTurn(prev, (last?.seq ?? 0) + 1));
        setView((prev) => ({
          ...prev,
          error: `Could not start Codex turn: ${(e as Error).message}`,
        }));
      } finally {
        starting.current = false;
      }
    },
    [begin, canSend, view],
  );
  const onCancel = useCallback(async () => {
    if (!tokenRef.current) {
      if (starting.current) interruptPending.current = true;
      return;
    }
    await call(tokenRef.current, { method: "session/interrupt" });
  }, []);
  const onRespondToToolApproval = useCallback(async (opts: RespondToToolApprovalOptions) => {
    const decision = opts.approved ? "accept" : "decline";
    // Record the user's own answer first: a poll that lands between the server resolving and this
    // response returning would otherwise see the approval vanish and render it as expired.
    const setAnswer = (answers: ReadonlyMap<string, boolean>, answer?: boolean) => {
      const next = new Map(answers);
      if (answer === undefined) next.delete(opts.approvalId);
      else next.set(opts.approvalId, answer);
      return next;
    };
    setView((prev) => ({
      ...prev,
      answers: setAnswer(prev.answers, opts.approved),
    }));
    try {
      await json(
        await call(tokenRef.current, {
          method: "approval/resolve",
          id: opts.approvalId,
          decision,
        }),
      );
    } catch (error) {
      setView((prev) => ({ ...prev, answers: setAnswer(prev.answers) }));
      throw error;
    }
  }, []);

  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: useMemo(() => project(view), [view]),
    convertMessage: (message) => message,
    isRunning: isRunning(view),
    isSendDisabled: fixture || !canSend || !canSendNext(view),
    unstable_enableToolInvocations: false,
    onNew,
    onCancel,
    onRespondToToolApproval,
  });
  const config = useMemo(
    () =>
      AuiConfig({
        tools: Tools({
          mcpApp: McpAppRenderer({
            maxHeight: 1600,
            hostContext: { theme, containerDimensions: { maxHeight: 1600 } },
            host: McpAppsRemoteHost({
              url: ENDPOINT,
              headers: (): Record<string, string> =>
                tokenRef.current ? { "x-spike-session": tokenRef.current } : {},
            }),
          }),
        }),
      }),
    [theme],
  );
  return { runtime, config };
}
