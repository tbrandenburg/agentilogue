import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { RpcClient } from "./client";

const APP_MIME = "text/html;profile=mcp-app";

const UiMeta = z.object({
  resourceUri: z.string().optional(),
  visibility: z.array(z.enum(["model", "app"])).optional(),
});
const StatusList = z.object({
  data: z.array(
    z.object({
      name: z.string(),
      tools: z.record(
        z.string(),
        z.object({ name: z.string(), _meta: z.object({ ui: UiMeta.optional() }).nullish() }),
      ),
    }),
  ),
});
const TurnStarted = z.object({ turn: z.object({ id: z.string() }) });
const ThreadStarted = z.object({ thread: z.object({ id: z.string() }) });
const ToolResult = z.object({
  content: z.array(z.unknown()),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});
const ReadResult = z.object({
  contents: z.array(
    z.object({
      uri: z.string(),
      mimeType: z.string().nullish(),
      text: z.string().optional(),
      _meta: z.object({ ui: z.record(z.string(), z.unknown()).optional() }).nullish(),
    }),
  ),
});
const McpToolCallItem = z.object({
  type: z.literal("mcpToolCall"),
  id: z.string(),
  server: z.string(),
  tool: z.string(),
  status: z.string(),
  mcpAppResourceUri: z.string().nullish(),
  mcpAppUi: z.object({ resourceUri: z.string() }).nullish(),
  result: z
    .object({ content: z.array(z.unknown()), structuredContent: z.unknown(), _meta: z.unknown() })
    .nullish(),
  error: z.object({ message: z.string() }).nullish(),
});
const ItemNotification = z.object({
  threadId: z.string(),
  item: z.object({ type: z.string() }).loose(),
});
const TurnCompleted = z.object({
  threadId: z.string(),
  turn: z.object({ status: z.string(), error: z.unknown().optional() }),
});
const Elicitation = z.object({
  threadId: z.string(),
  serverName: z.string(),
  _meta: z
    .object({ codex_approval_kind: z.string().optional(), tool_name: z.string().optional() })
    .nullish(),
});
const HostRequest = z.discriminatedUnion("method", [
  z.object({
    method: z.literal("mcp-apps/read-resource"),
    params: z.object({ uri: z.string(), serverId: z.string() }),
  }),
  z.object({
    method: z.literal("resources/read"),
    params: z.object({ uri: z.string(), serverId: z.string() }),
  }),
  z.object({
    method: z.literal("tools/call"),
    params: z.object({
      name: z.string(),
      serverId: z.string(),
      arguments: z.record(z.string(), z.unknown()).optional(),
    }),
  }),
]);

export class Denied extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 429,
  ) {
    super(message);
  }
}

export type DemoStart = {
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

export type Decision = "accept" | "decline";

export type TurnOutcome = {
  turnStatus: string;
  toolStatus: string | undefined;
  toolError: string | undefined;
  approvals: { kind: string | undefined; tool: string | undefined; decision: Decision }[];
  uriSource: "mcpAppUi" | "mcpAppResourceUri" | undefined;
};

export type McpAppsGateway = {
  /** Real model turn: Codex emits the mcpToolCall item; it is projected to the same part shape. */
  runTurn: (
    prompt: string,
    decision: Decision,
    model?: string,
  ) => Promise<{ start?: DemoStart; outcome: TurnOutcome }>;
  start: (server: string, tool: string) => Promise<DemoStart>;
  handle: (token: string | null, body: unknown) => Promise<unknown>;
  end: (token: string | null) => Promise<{ unsubscribed: boolean; reason?: string }>;
};

// App-owned authorization policy in front of the native operations. Codex App Server itself does
// not enforce tool visibility, tool existence, resource allow-listing, or thread ownership.
export const MAX_SESSIONS = 8;

export const createMcpAppsGateway = (rpc: RpcClient, cwd: string): McpAppsGateway => {
  const sessions = new Map<string, string>();
  const thread = (token: string | null) => {
    const id = token ? sessions.get(token) : undefined;
    if (!id) throw new Denied("unknown session", 403);
    return id;
  };
  const tools = async (threadId: string, server: string) => {
    const status = StatusList.parse(await rpc.request("mcpServerStatus/list", { threadId }));
    const found = status.data.find((entry) => entry.name === server);
    if (!found) throw new Denied("unknown server", 403);
    return Object.values(found.tools);
  };
  const callTool = async (threadId: string, server: string, tool: string, args: unknown) =>
    ToolResult.parse(
      await rpc.request("mcpServer/tool/call", { threadId, server, tool, arguments: args ?? {} }),
    );
  const readUi = async (threadId: string, server: string, uri: string) => {
    const declared = (await tools(threadId, server)).some(
      (tool) => tool._meta?.ui?.resourceUri === uri,
    );
    if (!uri.startsWith("ui://") || !declared) throw new Denied("resource not declared", 403);
    const read = ReadResult.parse(
      await rpc.request("mcpServer/resource/read", { threadId, server, uri }),
    );
    const content = read.contents.find((item) => item.uri === uri);
    if (content?.mimeType !== APP_MIME || !content.text) throw new Denied("not an MCP App", 403);
    return { content, uri, html: content.text };
  };

  // Notification/approval handlers are per-client, so real turns are serialized.
  let turnQueue: Promise<unknown> = Promise.resolve();
  const runTurnNow: McpAppsGateway["runTurn"] = async (prompt, decision, model) => {
    if (sessions.size >= MAX_SESSIONS) throw new Denied("too many sessions", 429);
    const threadId = ThreadStarted.parse(await rpc.request("thread/start", { cwd })).thread.id;
    const approvals: TurnOutcome["approvals"] = [];
    let item: z.infer<typeof McpToolCallItem> | undefined;
    const completed = Promise.withResolvers<z.infer<typeof TurnCompleted>["turn"]>();
    const stop = rpc.subscribe((method, params) => {
      if (method === "item/completed") {
        const note = ItemNotification.safeParse(params);
        const call = note.success ? McpToolCallItem.safeParse(note.data.item) : undefined;
        if (note.success && note.data.threadId === threadId && call?.success) item = call.data;
      }
      const done = method === "turn/completed" ? TurnCompleted.safeParse(params) : undefined;
      if (done?.success && done.data.threadId === threadId) completed.resolve(done.data.turn);
    });
    rpc.setServerRequestHandler((method, params) => {
      const ask =
        method === "mcpServer/elicitation/request" ? Elicitation.safeParse(params) : undefined;
      if (!ask?.success || ask.data.threadId !== threadId) throw new Error("unsupported request");
      const allowed =
        ask.data.serverName === "fixture" && ask.data._meta?.tool_name === "show_counter";
      const action = allowed ? decision : "decline";
      approvals.push({
        kind: ask.data._meta?.codex_approval_kind,
        tool: ask.data._meta?.tool_name,
        decision: action,
      });
      return { action, content: null, _meta: null };
    });
    const timer = setTimeout(
      () => completed.reject(new Error("turn timed out; outcome unknown")),
      90_000,
    );
    let turnId: string | undefined;
    let finished = false;
    let kept = false;
    try {
      const started = TurnStarted.parse(
        await rpc.request("turn/start", {
          threadId,
          ...(model ? { model } : {}),
          input: [{ type: "text", text: prompt, text_elements: [] }],
        }),
      );
      turnId = started.turn.id;
      const turn = await completed.promise;
      finished = true;
      const uri = item?.mcpAppUi?.resourceUri ?? item?.mcpAppResourceUri ?? undefined;
      const outcome: TurnOutcome = {
        turnStatus: turn.status,
        toolStatus: item?.status,
        toolError: item?.error?.message,
        approvals,
        uriSource: item?.mcpAppUi
          ? "mcpAppUi"
          : item?.mcpAppResourceUri
            ? "mcpAppResourceUri"
            : undefined,
      };
      if (!item || item.status !== "completed" || !item.result || !uri) return { outcome };
      const token = randomUUID();
      sessions.set(token, threadId);
      kept = true;
      return {
        outcome,
        start: {
          token,
          part: {
            toolCallId: item.id,
            toolName: item.tool,
            serverId: item.server,
            resourceUri: uri,
            text: JSON.stringify(item.result.content),
            output: item.result,
          },
        },
      };
    } finally {
      clearTimeout(timer);
      stop();
      rpc.setServerRequestHandler(undefined);
      // best effort: no model keeps running and no thread leaks unless a session owns it
      const cleanup: [string, unknown][] = [];
      if (!finished && turnId) cleanup.push(["turn/interrupt", { threadId, turnId }]);
      if (!kept) cleanup.push(["thread/unsubscribe", { threadId }]);
      for (const [method, params] of cleanup)
        await rpc.request(method, params).catch((error: unknown) => {
          console.warn(
            `spike cleanup ${method} failed: ${error instanceof Error ? error.message : "unknown"}`,
          );
        });
    }
  };

  const runTurn: McpAppsGateway["runTurn"] = (prompt, decision, model) => {
    const run = turnQueue.then(() => runTurnNow(prompt, decision, model));
    turnQueue = run.catch(() => undefined);
    return run;
  };

  return {
    runTurn,
    start: async (server, tool) => {
      if (sessions.size >= MAX_SESSIONS) throw new Denied("too many sessions", 429);
      const started = ThreadStarted.parse(await rpc.request("thread/start", { cwd }));
      const threadId = started.thread.id;
      const descriptor = (await tools(threadId, server)).find((item) => item.name === tool);
      const resourceUri = descriptor?._meta?.ui?.resourceUri;
      if (!resourceUri) throw new Denied("tool has no MCP App", 400);
      const result = await callTool(threadId, server, tool, {});
      const token = randomUUID();
      sessions.set(token, threadId);
      return {
        token,
        part: {
          toolCallId: randomUUID(),
          toolName: tool,
          serverId: server,
          resourceUri,
          text: JSON.stringify(result.content),
          output: { content: result.content, structuredContent: result.structuredContent },
        },
      };
    },
    handle: async (token, body) => {
      const threadId = thread(token);
      const parsed = HostRequest.safeParse(body);
      if (!parsed.success) throw new Denied("unsupported method", 400);
      const request = parsed.data;
      const server = request.params.serverId;
      if (request.method === "tools/call") {
        const allowed = (await tools(threadId, server)).find(
          (tool) => tool.name === request.params.name,
        );
        const visibility = allowed?._meta?.ui?.visibility ?? ["model", "app"];
        if (!allowed || !visibility.includes("app"))
          throw new Denied("tool not callable by apps", 403);
        return callTool(threadId, server, request.params.name, request.params.arguments);
      }
      const resource = await readUi(threadId, server, request.params.uri);
      if (request.method === "resources/read") return { contents: [resource.content] };
      const ui = resource.content._meta?.ui ?? {};
      return {
        uri: resource.uri,
        mimeType: APP_MIME,
        html: resource.html,
        meta: { csp: ui.csp, permissions: ui.permissions, prefersBorder: ui.prefersBorder },
      };
    },
    end: async (token) => {
      const threadId = thread(token);
      if (token) sessions.delete(token);
      try {
        await rpc.request("thread/unsubscribe", { threadId });
      } catch (error) {
        // token is already invalid; the thread may stay subscribed in Codex
        return { unsubscribed: false, reason: error instanceof Error ? error.message : "unknown" };
      }
      return { unsubscribed: true };
    },
  };
};
