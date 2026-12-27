import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnCodexAppServer, type RpcClient } from "./client";
import { Denied, MAX_SESSIONS, createMcpAppsGateway, type McpAppsGateway } from "./gateway";
import { FIXTURE_URI } from "./fixture-server";

// Real `codex app-server` + real stdio fixture MCP server; no model/auth needed.
// These tests need the real `codex` binary (absent on CI runners); they are skipped only when it is missing.
const hasCodex = spawnSync("codex", ["--version"]).status === 0;
let rpc: RpcClient;
let gateway: McpAppsGateway;

before(async () => {
  if (!hasCodex) return;
  const root = await mkdtemp("/tmp/opencode/codex-spike-test-");
  await mkdir(join(root, "home"));
  await mkdir(join(root, "ws"));
  await writeFile(
    join(root, "home/config.toml"),
    `[mcp_servers.fixture]\ncommand = "node"\nargs = [${JSON.stringify(join(import.meta.dirname, "fixture-server.ts"))}]\n`,
  );
  rpc = await spawnCodexAppServer({ codexHome: join(root, "home") });
  gateway = createMcpAppsGateway(rpc, join(root, "ws"));
});
after(() => rpc?.close());

const denied = (status: number) => (error: unknown) =>
  error instanceof Denied && error.status === status;

describe("native Codex App Server MCP Apps gateway", { skip: !hasCodex }, () => {
  it("starts a call and delivers the app resource with original structured content", async () => {
    const started = await gateway.start("fixture", "show_counter");
    assert.equal(started.part.resourceUri, FIXTURE_URI);
    assert.deepEqual((started.part.output as { structuredContent: unknown }).structuredContent, {
      count: 0,
      tool: "show_counter",
    });
    const resource = await gateway.handle(started.token, {
      method: "mcp-apps/read-resource",
      params: { uri: FIXTURE_URI, serverId: "fixture" },
    });
    assert.match(JSON.stringify(resource), /"mimeType":"text\/html;profile=mcp-app"/);
    assert.match(JSON.stringify(resource), /"csp":\{/);
  });

  it("allows app-visible tool calls and fails closed for model-only, unknown, and foreign requests", async () => {
    const a = await gateway.start("fixture", "show_counter");
    const b = await gateway.start("fixture", "show_counter");
    const call = (token: string | null, name: string, serverId = "fixture") =>
      gateway.handle(token, {
        method: "tools/call",
        params: { name, serverId, arguments: { by: 1 } },
      });
    assert.deepEqual(
      ((await call(a.token, "increment")) as { structuredContent: unknown }).structuredContent,
      {
        count: 1,
        tool: "increment",
      },
    );
    await assert.rejects(call(a.token, "secret_model_only"), denied(403));
    await assert.rejects(call(a.token, "not_a_tool"), denied(403));
    await assert.rejects(call(a.token, "increment", "evil"), denied(403));
    await assert.rejects(call(null, "increment"), denied(403));
    await assert.rejects(call("forged-token", "increment"), denied(403));
    await gateway.end(a.token);
    await assert.rejects(call(a.token, "increment"), denied(403));
    await call(b.token, "increment");
  });

  it("rejects undeclared resources, non-ui schemes, resources/list, and arbitrary methods", async () => {
    const { token } = await gateway.start("fixture", "show_counter");
    const read = (uri: string) =>
      gateway.handle(token, { method: "resources/read", params: { uri, serverId: "fixture" } });
    await assert.rejects(read("ui://fixture/other.html"), denied(403));
    await assert.rejects(read("file:///etc/passwd"), denied(403));
    await assert.rejects(
      gateway.handle(token, { method: "resources/list", params: {} }),
      denied(400),
    );
    await assert.rejects(
      gateway.handle(token, { method: "thread/delete", params: { threadId: "x" } }),
      denied(400),
    );
    await assert.rejects(gateway.start("fixture", "increment"), denied(400));
  });

  it(
    "surfaces disconnect as an unknown outcome and rejects later calls",
    { timeout: 30_000 },
    async () => {
      const root = await mkdtemp("/tmp/opencode/codex-spike-disc-");
      await mkdir(join(root, "home"));
      const local = await spawnCodexAppServer({ codexHome: join(root, "home") });
      const pending = local.request("thread/list", {});
      local.close();
      await assert.rejects(pending, /disconnected|closed/);
      await assert.rejects(local.request("thread/list", {}), /outcome unknown/);
    },
  );

  it("reports a short timeout as an unknown outcome and kills the child", async () => {
    const root = await mkdtemp("/tmp/opencode/codex-spike-timeout-");
    await assert.rejects(
      spawnCodexAppServer({ codexHome: root, timeoutMs: 1 }),
      /timed out; outcome unknown/,
    );
  });

  it("caps concurrent sessions", { timeout: 60_000 }, async () => {
    const capped = createMcpAppsGateway(rpc, "/tmp/opencode");
    for (let i = 0; i < MAX_SESSIONS; i += 1) await capped.start("fixture", "show_counter");
    await assert.rejects(capped.start("fixture", "show_counter"), denied(429));
  });

  it("invalidates the token and reports when unsubscribe fails", async () => {
    const failing: RpcClient = {
      rejectedServerRequests: [],
      close: () => {},
      request: async (method, params) => {
        if (method === "thread/unsubscribe") throw new Error("boom");
        return rpc.request(method, params);
      },
    };
    const local = createMcpAppsGateway(failing, "/tmp/opencode");
    const { token } = await local.start("fixture", "show_counter");
    assert.deepEqual(await local.end(token), { unsubscribed: false, reason: "boom" });
    await assert.rejects(local.end(token), denied(403));
  });
});

// Raw native behavior of codex-cli 0.180.0 that forces app-side policy (see docs/spikes/issue-143).
describe("native Codex App Server behavior (raw, no gateway)", { skip: !hasCodex }, () => {
  const raw = async () => {
    const started = (await rpc.request("thread/start", { cwd: "/tmp/opencode" })) as {
      thread: { id: string };
    };
    return started.thread.id;
  };

  it("does not enforce tool visibility or tool existence", async () => {
    const threadId = await raw();
    const call = (tool: string) =>
      rpc.request("mcpServer/tool/call", { threadId, server: "fixture", tool, arguments: {} });
    assert.deepEqual(
      ((await call("secret_model_only")) as { structuredContent: unknown }).structuredContent,
      {
        count: 0,
        tool: "secret_model_only",
      },
    );
    assert.equal(
      ((await call("nope")) as { structuredContent: { tool: string } }).structuredContent.tool,
      "nope",
    );
  });

  it("reads resources without a threadId or origin call", async () => {
    const read = (await rpc.request("mcpServer/resource/read", {
      server: "fixture",
      uri: FIXTURE_URI,
    })) as {
      contents: { uri: string }[];
    };
    assert.equal(read.contents[0]?.uri, FIXTURE_URI);
  });

  it("keeps the thread callable after thread/unsubscribe", async () => {
    const threadId = await raw();
    assert.deepEqual(await rpc.request("thread/unsubscribe", { threadId }), {
      status: "unsubscribed",
    });
    await rpc.request("mcpServer/tool/call", {
      threadId,
      server: "fixture",
      tool: "increment",
      arguments: {},
    });
  });

  it("surfaced no server-initiated (approval) requests for app-initiated tool calls", () => {
    assert.deepEqual(rpc.rejectedServerRequests, []);
  });
});
