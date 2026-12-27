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

export type McpAppsGateway = {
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

  return {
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
