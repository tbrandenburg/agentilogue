import { randomUUID } from "node:crypto";
import type { RpcClient } from "./client";
import {
  MAX_PENDING_APPROVALS,
  createApprovals,
  type Approval,
  type Approvals,
  type Decision,
} from "./approvals";
import {
  APP_MIME,
  Denied,
  HostRequest,
  MAX_ARGUMENT_BYTES,
  MAX_RESPONSE_BYTES,
  ReadResult,
  StatusList,
  ThreadStarted,
  ToolResult,
  capped,
  jsonBytes,
  sanitizeUiMeta,
} from "./policy";
import {
  DISCONNECTED,
  SAFE_TURN_STATUSES,
  createTurn,
  type Part,
  type Turn,
  type TurnState,
} from "./turn";

export { Denied } from "./policy";
export type { Decision } from "./approvals";
export type { TurnOutcome } from "./turn";

/** `seq` is the server-owned sequence of the current/most recent turn (0 = fixture session, no turn). */
export type Poll = {
  approvals: Approval[];
  turn: TurnState | undefined;
  seq: number;
  /** True only after a trustworthy terminal state: the next turn may be started on this thread. */
  canContinue: boolean;
  /** Conversation limits the client mirrors: most turns per session. */
  maxTurns: number;
};

export type McpAppsGateway = {
  /** Deterministic fixture path (no model): the gateway itself starts a thread and runs the tool once. */
  start: (owner: string, server: string, tool: string) => Promise<{ token: string; part: Part }>;
  /** Real model turn on a new thread; the browser then polls and resolves approvals. */
  beginTurn: (
    owner: string,
    prompt: string,
    model?: string,
  ) => Promise<{ token: string; seq: number }>;
  /** Next turn on the session's existing thread; `expectedSeq` must be the last settled turn. */
  continueTurn: (
    token: string | null,
    owner: string,
    prompt: string,
    expectedSeq: number,
    model?: string,
  ) => { seq: number };
  poll: (token: string | null, owner: string) => Poll;
  resolve: (token: string | null, owner: string, id: string, decision: Decision) => void;
  interrupt: (token: string | null, owner: string) => Promise<void>;
  handle: (token: string | null, owner: string, body: unknown) => Promise<unknown>;
  end: (token: string | null, owner: string) => Promise<{ unsubscribed: boolean; reason?: string }>;
};

export type GatewayOptions = {
  maxSessions?: number;
  ttlMs?: number;
  approvalTimeoutMs?: number;
  turnTimeoutMs?: number;
};

export const MAX_SESSIONS = 8;
export const SESSION_TTL_MS = 15 * 60_000;
export const APPROVAL_TIMEOUT_MS = 60_000;

type Session = {
  threadId: string;
  owner: string;
  expires: number;
  approvals: Approvals;
  turn?: Turn;
  seq: number;
  /** "server\0uri" pairs of app results actually served to this session's browser. */
  delivered: Set<string>;
  /** The single server whose apps this conversation may render and call; fixed by the first delivery. */
  scope?: string;
  /** The Codex child disconnected: no further native dispatch, history stays as it was. */
  dead?: boolean;
  appCalls: number;
};
const MAX_DELIVERED = 32;
export const MAX_CONVERSATION_TURNS = 8;
const MAX_APP_CALLS = 32;
const pair = (server: string, uri: string) => `${server}\0${uri}`;

// App-owned authorization in front of the native operations. Codex App Server itself does not enforce
// tool visibility, tool existence, resource allow-listing, thread ownership or app-call approval.
// A session = opaque random token <-> one Codex thread <-> the browser origin that created it.
export const createMcpAppsGateway = (
  rpc: RpcClient,
  cwd: string,
  options: GatewayOptions = {},
): McpAppsGateway => {
  const maxSessions = options.maxSessions ?? MAX_SESSIONS;
  const ttl = options.ttlMs ?? SESSION_TTL_MS;
  const sessions = new Map<string, Session>();
  const warn = (what: string, error: unknown) =>
    console.warn(
      `codex gateway ${what} failed: ${error instanceof Error ? error.message : "unknown"}`,
    );

  const release = async (token: string, session: Session) => {
    sessions.delete(token);
    session.approvals.denyAll("session-ended");
    await session.turn?.release().catch((error: unknown) => warn("turn/interrupt", error));
    return rpc.request("thread/unsubscribe", { threadId: session.threadId });
  };
  const sweep = () => {
    for (const [token, session] of sessions)
      if (session.expires <= Date.now())
        void release(token, session).catch((error: unknown) => warn("expiry cleanup", error));
  };
  const live = (token: string | null, owner: string) => {
    sweep();
    const session = token ? sessions.get(token) : undefined;
    // one message for unknown, expired, ended and foreign-origin sessions: no oracle
    if (!token || !session || session.owner !== owner) throw new Denied("unknown session", 403);
    return { token, session };
  };
  let opening = 0; // slots reserved synchronously while thread/start is in flight
  const open = async (owner: string) => {
    sweep();
    if (sessions.size + opening >= maxSessions) throw new Denied("too many sessions", 429);
    opening += 1;
    const threadId = await rpc
      .request("thread/start", { cwd })
      .then((started) => ThreadStarted.parse(started).thread.id)
      .finally(() => {
        opening -= 1;
      });
    const token = randomUUID();
    const session: Session = {
      threadId,
      owner,
      expires: Date.now() + ttl,
      approvals: createApprovals(options.approvalTimeoutMs ?? APPROVAL_TIMEOUT_MS),
      seq: 0,
      delivered: new Set(),
      appCalls: 0,
    };
    sessions.set(token, session);
    return { token, session };
  };
  const settled = (session: Session) => {
    const state = session.turn?.state();
    // an MCP call that started but never completed may still have side effects: never continue past it
    return (
      !session.dead &&
      state?.status === "done" &&
      SAFE_TURN_STATUSES.includes(state.outcome.turnStatus) &&
      state.outcome.toolStatus !== "unknown"
    );
  };
  // Single registration per conversation: the first delivered server owns it (sequential instances are
  // fine); apps from any other server, or beyond the delivery cap, are never granted.
  const grant = (session: Session, server: string, uri: string) => {
    if (session.scope !== undefined && session.scope !== server) return false;
    if (session.delivered.has(pair(server, uri))) return true;
    if (session.delivered.size >= MAX_DELIVERED) return false;
    session.scope = server;
    session.delivered.add(pair(server, uri));
    return true;
  };
  const byThread = (threadId: unknown) =>
    [...sessions.values()].find((session) => session.threadId === threadId);

  rpc.subscribe((method, params) => {
    if (method === DISCONNECTED)
      return sessions.forEach((s) => {
        s.dead = true;
        s.turn?.notify(method, params);
      });
    const threadId = (params as { threadId?: unknown } | undefined)?.threadId;
    byThread(threadId)?.turn?.notify(method, params);
  });
  rpc.setServerRequestHandler((method, params) => {
    const session = byThread((params as { threadId?: unknown } | undefined)?.threadId);
    if (method !== "mcpServer/elicitation/request" || !session?.turn)
      throw new Error("unsupported request");
    return session.turn.elicit(params);
  });

  const tools = async (threadId: string, server: string) => {
    const status = StatusList.parse(await rpc.request("mcpServerStatus/list", { threadId }));
    const found = status.data.find((entry) => entry.name === server);
    if (!found) throw new Denied("unknown server", 403);
    return Object.values(found.tools);
  };
  const outcomeUnknown = (error: unknown): never => {
    if (error instanceof Denied) throw error;
    throw new Denied(error instanceof Error ? error.message : "outcome unknown", 502);
  };
  const callTool = async (threadId: string, server: string, tool: string, args: unknown) =>
    ToolResult.parse(
      await rpc
        .request("mcpServer/tool/call", {
          threadId,
          server,
          tool,
          arguments: args ?? {},
        })
        .catch(outcomeUnknown),
    );
  const readUi = async (threadId: string, server: string, uri: string) => {
    const declared = (await tools(threadId, server)).some(
      (tool) => tool._meta?.ui?.resourceUri === uri,
    );
    if (!uri.startsWith("ui://") || !declared) throw new Denied("resource not declared", 403);
    const read = ReadResult.parse(
      await rpc.request("mcpServer/resource/read", { threadId, server, uri }).catch(outcomeUnknown),
    );
    const content = read.contents.find((item) => item.uri === uri);
    if (content?.mimeType !== APP_MIME || !content.text) throw new Denied("not an MCP App", 403);
    return { content, uri, html: content.text };
  };

  const checkPending = (session: Session) => {
    if (session.approvals.list().length >= MAX_PENDING_APPROVALS)
      throw new Denied("too many pending approvals", 429);
  };
  const handle: McpAppsGateway["handle"] = async (token, owner, body) => {
    const { session } = live(token, owner);
    const parsed = HostRequest.safeParse(body);
    if (!parsed.success) throw new Denied("unsupported method", 400);
    const request = parsed.data;
    const server = request.params.serverId;
    // The stock renderer sends only serverId (no per-widget origin): calls are bound to the conversation's
    // single delivered server, reads to delivered resources; per-widget tool scoping is a GAP.
    const allowed =
      request.method === "tools/call"
        ? session.scope === server
        : session.delivered.has(pair(server, request.params.uri));
    if (!allowed)
      throw new Denied(
        `app result not delivered in this session (one server per conversation, at most ${MAX_DELIVERED} resources)`,
        403,
      );
    if (request.method === "tools/call") {
      if (jsonBytes(request.params.arguments ?? {}) > MAX_ARGUMENT_BYTES)
        throw new Denied("arguments too large", 413);
      checkPending(session);
      if (session.appCalls >= MAX_APP_CALLS) throw new Denied("too many app tool calls", 429);
      const callable = async () => {
        const found = (await tools(session.threadId, server)).find(
          (tool) => tool.name === request.params.name,
        );
        const visibility = found?._meta?.ui?.visibility ?? ["model", "app"];
        if (!found || !visibility.includes("app"))
          throw new Denied("tool not callable by apps", 403);
        return found;
      };
      const found = await callable();
      live(token, owner); // the session may have ended while descriptors loaded; ask() re-enforces the cap
      session.appCalls += 1;
      // Codex does not ask for app-initiated calls: the user must, or the call is denied.
      const answer = await session.approvals.ask({
        kind: "app-tool-call",
        prompt: `Allow this app to run tool "${found.name}" on server "${server}"?`,
        server,
        tool: found.name,
        arguments: request.params.arguments,
      });
      if (answer.decision !== "accept") throw new Denied(`tool call denied (${answer.by})`, 403);
      await callable().catch(outcomeUnknown); // declaration and visibility are revalidated after the wait
      live(token, owner);
      return capped(
        await callTool(session.threadId, server, request.params.name, request.params.arguments),
        MAX_RESPONSE_BYTES,
      );
    }
    const resource = await readUi(session.threadId, server, request.params.uri);
    live(token, owner); // the session may have ended during the read
    const meta = sanitizeUiMeta(resource.content._meta?.ui ?? {}); // same policy on both read paths
    if (request.method === "resources/read")
      return capped(
        { contents: [{ ...resource.content, _meta: { ui: meta } }] },
        MAX_RESPONSE_BYTES,
      );
    return capped(
      {
        uri: resource.uri,
        mimeType: APP_MIME,
        html: resource.html,
        meta,
      },
      MAX_RESPONSE_BYTES,
    );
  };

  // An app result is granted exactly when it is published; one that cannot be granted is shown as an
  // ordinary note instead, so a widget never renders without its grant.
  const present = (session: Session, state: Extract<TurnState, { status: "done" }>): TurnState => ({
    ...state,
    items: state.items.map((item) =>
      item.type !== "app" || grant(session, item.part.serverId, item.part.resourceUri)
        ? item
        : {
            type: "text",
            id: item.part.toolCallId,
            text: `MCP App from "${item.part.serverId}" not shown: one server per conversation, at most ${MAX_DELIVERED} resources.`,
          },
    ),
  });

  const turnOf = (session: Session, prompt: string, model: string | undefined) =>
    createTurn(rpc, session.threadId, session.approvals, prompt, model, options.turnTimeoutMs);

  return {
    start: async (owner, server, tool) => {
      const { token, session } = await open(owner);
      try {
        const descriptor = (await tools(session.threadId, server)).find(
          (item) => item.name === tool,
        );
        const resourceUri = descriptor?._meta?.ui?.resourceUri;
        if (!resourceUri) throw new Denied("tool has no MCP App", 400);
        const result = await callTool(session.threadId, server, tool, {});
        grant(session, server, resourceUri);
        return {
          token,
          part: {
            toolCallId: randomUUID(),
            toolName: tool,
            serverId: server,
            resourceUri,
            text: JSON.stringify(result.content),
            output: {
              content: result.content,
              structuredContent: result.structuredContent,
            },
          },
        };
      } catch (error) {
        await release(token, session).catch((cause: unknown) => warn("cleanup", cause));
        throw error;
      }
    },
    beginTurn: async (owner, prompt, model) => {
      const { token, session } = await open(owner);
      session.seq = 1;
      session.turn = turnOf(session, prompt, model);
      return { token, seq: session.seq };
    },
    // Everything up to the reservation is synchronous: duplicate and concurrent requests see it.
    continueTurn: (token, owner, prompt, expectedSeq, model) => {
      const { session } = live(token, owner);
      if (!session.turn) throw new Denied("session has no turn to continue", 409);
      if (session.turn.state().status !== "done") throw new Denied("turn still running", 409);
      if (session.seq !== expectedSeq) throw new Denied("stale turn sequence", 409);
      if (!settled(session)) throw new Denied("previous turn outcome unknown", 409);
      if (session.seq >= MAX_CONVERSATION_TURNS)
        throw new Denied("conversation limit reached", 409);
      session.seq += 1;
      session.turn = turnOf(session, prompt, model);
      return { seq: session.seq };
    },
    poll: (token, owner) => {
      const { session } = live(token, owner);
      const state = session.turn?.state();
      return {
        approvals: session.approvals.list(),
        turn: state?.status === "done" ? present(session, state) : state,
        seq: session.seq,
        canContinue: settled(session) && session.seq < MAX_CONVERSATION_TURNS,
        maxTurns: MAX_CONVERSATION_TURNS,
      };
    },
    resolve: (token, owner, id, decision) =>
      live(token, owner).session.approvals.resolve(id, decision),
    interrupt: async (token, owner) => {
      const { session } = live(token, owner);
      await session.turn?.interrupt().catch(outcomeUnknown);
    },
    handle,
    end: async (token, owner) => {
      const { token: id, session } = live(token, owner);
      try {
        await release(id, session);
      } catch (error) {
        // token is already invalid; the thread may stay subscribed in Codex
        return {
          unsubscribed: false,
          reason: error instanceof Error ? error.message : "unknown",
        };
      }
      return { unsubscribed: true };
    },
  };
};
