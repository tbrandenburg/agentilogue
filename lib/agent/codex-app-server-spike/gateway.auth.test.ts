import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnCodexAppServer, type RpcClient } from "./client";
import { Denied, createMcpAppsGateway, type McpAppsGateway } from "./gateway";

// Opt-in: real authenticated model turns. Needs AGENTILOGUE_SPIKE_CODEX_AUTH_E2E=1 and
// AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE=<path to an auth.json>. The file is copied (never read)
// into a disposable 0700 CODEX_HOME that is deleted afterwards.
const source = process.env.AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE;
const enabled = process.env.AGENTILOGUE_SPIKE_CODEX_AUTH_E2E === "1" && Boolean(source);
if (!enabled)
  console.log(
    "SKIP gateway.auth.test: set AGENTILOGUE_SPIKE_CODEX_AUTH_E2E=1 and AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE to run real-model tests",
  );
const model = process.env.AGENTILOGUE_SPIKE_CODEX_MODEL ?? "gpt-5.6-luna";
const CALL =
  "Call the show_counter tool from the fixture MCP server once, then reply with the word done.";
const SLOW =
  "Call the slow_wait tool from the fixture MCP server once, then reply with the word done.";

let root = "";
let rpc: RpcClient;
let gateway: McpAppsGateway;

before(async () => {
  if (!enabled || !source) return;
  root = await mkdtemp("/tmp/opencode/codex-spike-auth-");
  await chmod(root, 0o700);
  await mkdir(join(root, "home"), { mode: 0o700 });
  await mkdir(join(root, "ws"));
  await copyFile(source, join(root, "home/auth.json"));
  await chmod(join(root, "home/auth.json"), 0o600);
  await writeFile(
    join(root, "home/config.toml"),
    `[mcp_servers.fixture]\ncommand = "node"\nargs = [${JSON.stringify(join(import.meta.dirname, "fixture-server.ts"))}]\n`,
  );
  rpc = await spawnCodexAppServer({ codexHome: join(root, "home") });
  gateway = createMcpAppsGateway(rpc, join(root, "ws"));
});
after(async () => {
  rpc?.close();
  // let the killed child finish writing before removing the disposable home (and its credential copy)
  await new Promise((resolve) => setTimeout(resolve, 2000));
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

const denied = (status: number) => (error: unknown) =>
  error instanceof Denied && error.status === status;

describe("real Codex model turn", { skip: !enabled }, () => {
  it(
    "projects the real mcpToolCall item, renders data and allows an app-initiated call",
    { timeout: 120_000 },
    async () => {
      const result = await gateway.runTurn(CALL, "accept", model);
      assert.equal(result.outcome.turnStatus, "completed");
      assert.equal(result.outcome.toolStatus, "completed");
      assert.deepEqual(
        result.outcome.approvals.map((a) => a.kind),
        ["mcp_tool_call"],
      );
      assert.equal(result.start?.part.resourceUri, "ui://fixture/counter.html");
      assert.deepEqual(
        (result.start?.part.output as { structuredContent: unknown } | undefined)
          ?.structuredContent,
        { count: 0, tool: "show_counter" },
      );
      const token = result.start?.token ?? null;
      const asked = rpc.rejectedServerRequests.length;
      const call = await gateway.handle(token, {
        method: "tools/call",
        params: { name: "increment", serverId: "fixture", arguments: { by: 1 } },
      });
      assert.deepEqual((call as { structuredContent: unknown }).structuredContent, {
        count: 1,
        tool: "increment",
      });
      assert.equal(
        rpc.rejectedServerRequests.length,
        asked,
        "app-initiated call raised no approval request",
      );
      await assert.rejects(
        gateway.handle(token, {
          method: "tools/call",
          params: { name: "secret_model_only", serverId: "fixture" },
        }),
        denied(403),
      );
    },
  );

  it(
    "records a declined approval as a failed item with no app part",
    { timeout: 120_000 },
    async () => {
      const result = await gateway.runTurn(CALL, "decline", model);
      assert.equal(result.start, undefined);
      assert.equal(result.outcome.toolStatus, "failed");
      assert.match(result.outcome.toolError ?? "", /rejected/);
      assert.equal(result.outcome.approvals[0]?.decision, "decline");
    },
  );

  it(
    "isolates sessions: tokens are per thread, but Codex accepts a foreign threadId",
    { timeout: 120_000 },
    async () => {
      const a = await gateway.runTurn(CALL, "accept", model);
      const b = await gateway.runTurn(CALL, "accept", model);
      assert.notEqual(a.start?.token, b.start?.token);
      await gateway.end(a.start?.token ?? null);
      await assert.rejects(
        gateway.handle(a.start?.token ?? null, {
          method: "tools/call",
          params: { name: "increment", serverId: "fixture" },
        }),
        denied(403),
      );
      await gateway.handle(b.start?.token ?? null, {
        method: "tools/call",
        params: { name: "increment", serverId: "fixture" },
      });
      const threads = (await rpc.request("thread/loaded/list", {})) as { data: string[] };
      const foreign = threads.data[0];
      const raw = await rpc.request("mcpServer/tool/call", {
        threadId: foreign,
        server: "fixture",
        tool: "increment",
        arguments: {},
      });
      assert.ok(
        (raw as { structuredContent: unknown }).structuredContent,
        "Codex executed a call for a thread this client did not create in this turn",
      );
    },
  );

  it(
    "interrupt mid-call ends the turn as interrupted and leaves the tool item without completion",
    { timeout: 120_000 },
    async () => {
      const threadId = (
        (await rpc.request("thread/start", { cwd: join(root, "ws") })) as { thread: { id: string } }
      ).thread.id;
      const events: string[] = [];
      const started = Promise.withResolvers<void>();
      const finished = Promise.withResolvers<string>();
      const stop = rpc.subscribe((method, params) => {
        const p = params as {
          item?: { type?: string; status?: string };
          turn?: { status: string };
        };
        if (method === "item/started" && p.item?.type === "mcpToolCall") started.resolve();
        if (method === "item/completed" && p.item?.type === "mcpToolCall")
          events.push(`completed:${p.item.status}`);
        if (method === "turn/completed" && p.turn) finished.resolve(p.turn.status);
      });
      rpc.setServerRequestHandler(() => ({ action: "accept", content: null, _meta: null }));
      try {
        const turn = (await rpc.request("turn/start", {
          threadId,
          model,
          input: [{ type: "text", text: SLOW, text_elements: [] }],
        })) as { turn: { id: string } };
        await started.promise;
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await rpc.request("turn/interrupt", { threadId, turnId: turn.turn.id });
        assert.equal(await finished.promise, "interrupted");
        assert.deepEqual(events, [], "no item/completed for the interrupted mcpToolCall");
      } finally {
        stop();
        rpc.setServerRequestHandler(undefined);
      }
    },
  );

  it("surfaces a disconnect mid-turn as an unknown outcome", { timeout: 120_000 }, async () => {
    const local = await spawnCodexAppServer({ codexHome: join(root, "home") });
    local.setServerRequestHandler(() => ({ action: "accept", content: null, _meta: null }));
    const threadId = (
      (await local.request("thread/start", { cwd: join(root, "ws") })) as { thread: { id: string } }
    ).thread.id;
    const called = Promise.withResolvers<void>();
    local.subscribe((method, params) => {
      const item = (params as { item?: { type?: string } }).item;
      if (method === "item/started" && item?.type === "mcpToolCall") called.resolve();
    });
    const pending = local.request("turn/start", {
      threadId,
      model,
      input: [{ type: "text", text: SLOW, text_elements: [] }],
    });
    await pending;
    await called.promise;
    const next = local.request("thread/read", { threadId });
    local.close();
    await assert.rejects(next, /outcome unknown|closed/);
    await assert.rejects(local.request("thread/read", { threadId }), /outcome unknown/);
  });
});
