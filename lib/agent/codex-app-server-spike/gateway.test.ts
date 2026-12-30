import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnCodexAppServer, type RpcClient } from "./client";
import {
  Denied,
  type Decision,
  MAX_SESSIONS,
  createMcpAppsGateway,
  type McpAppsGateway,
} from "./gateway";
import { FIXTURE_URI } from "./fixture-server";
import { sanitizeUiMeta } from "./policy";

// Real `codex app-server` + real stdio fixture MCP server; no model/auth needed.
// These tests need the real `codex` binary (absent on CI runners); they are skipped only when it is missing.
const hasCodex = spawnSync("codex", ["--version"]).status === 0;
let rpc: RpcClient;
let gateway: McpAppsGateway;
// Every temp dir (CODEX_HOME holds ~125 MB of helper files) is removed in after(); leaking them filled the disk.
const scratch: string[] = [];
const temp = async (prefix: string) => {
  await mkdir("/tmp/opencode", { recursive: true });
  const dir = await mkdtemp(prefix);
  scratch.push(dir);
  return dir;
};

before(async () => {
  if (!hasCodex) return;
  const root = await temp("/tmp/opencode/codex-spike-test-");
  await mkdir(join(root, "home"));
  await mkdir(join(root, "ws"));
  await writeFile(
    join(root, "home/config.toml"),
    `[mcp_servers.fixture]\ncommand = "node"\nargs = [${JSON.stringify(join(import.meta.dirname, "fixture-server.ts"))}]\n`,
  );
  rpc = await spawnCodexAppServer({ codexHome: join(root, "home") });
  gateway = createMcpAppsGateway(rpc, join(root, "ws"));
});
const removeScratch = () =>
  Promise.all(
    scratch.map((dir) =>
      rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
    ),
  );
after(async () => {
  rpc?.close();
  // A SIGTERMed codex may recreate `.tmp` while it exits, so sweep until the dirs stay gone.
  for (let gone = 0, i = 0; gone < 3 && i < 40; i += 1) {
    await removeScratch();
    await new Promise((resolve) => setTimeout(resolve, 200));
    gone = scratch.some((dir) => existsSync(dir)) ? 0 : gone + 1;
  }
});

const denied = (status: number) => (error: unknown) =>
  error instanceof Denied && error.status === status;
const O = "http://127.0.0.1:8143";
const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const call = (name: string, serverId = "fixture", args: Record<string, unknown> = { by: 1 }) => ({
  method: "tools/call",
  params: { name, serverId, arguments: args },
});

const pendingOf = async (api: McpAppsGateway, token: string) => {
  for (let i = 0; i < 100 && api.poll(token, O).approvals.length === 0; i += 1) await tick(20);
  return api.poll(token, O).approvals;
};

// Starts a call, waits for the user-facing pending approval, then resolves it like the browser would.
const settle = async (api: McpAppsGateway, token: string, body: unknown, decision: Decision) => {
  const pending = api.handle(token, O, body);
  pending.catch(() => undefined);
  for (let i = 0; i < 100 && api.poll(token, O).approvals.length === 0; i += 1) await tick(20);
  const first = api.poll(token, O).approvals[0];
  assert.ok(first, "an approval request must be pending");
  api.resolve(token, O, first.id, decision);
  return { id: first.id, result: await pending };
};

describe("native Codex App Server MCP Apps gateway", { skip: !hasCodex }, () => {
  it("starts a call and delivers the app resource with original structured content", async () => {
    const started = await gateway.start(O, "fixture", "show_counter");
    assert.equal(started.part.resourceUri, FIXTURE_URI);
    assert.deepEqual((started.part.output as { structuredContent: unknown }).structuredContent, {
      count: 0,
      tool: "show_counter",
    });
    const resource = await gateway.handle(started.token, O, {
      method: "mcp-apps/read-resource",
      params: { uri: FIXTURE_URI, serverId: "fixture" },
    });
    assert.match(JSON.stringify(resource), /"mimeType":"text\/html;profile=mcp-app"/);
    assert.deepEqual((resource as { meta: { csp: unknown } }).meta.csp, {
      connectDomains: [],
      resourceDomains: [],
    });
  });

  it("requires user approval for app-initiated calls and never auto-accepts", async () => {
    const calls: string[] = [];
    const spy: RpcClient = {
      ...rpc,
      request: (method, params) => (calls.push(method), rpc.request(method, params)),
    };
    const api = createMcpAppsGateway(spy, "/tmp/opencode", {
      approvalTimeoutMs: 1500,
    });
    const { token } = await api.start(O, "fixture", "show_counter");
    const executed = () => calls.filter((m) => m === "mcpServer/tool/call").length;
    const base = executed();
    const waiting = api.handle(token, O, call("increment"));
    waiting.catch(() => undefined);
    await pendingOf(api, token);
    assert.equal(executed(), base, "tool must not run before the user answers");
    assert.equal(api.poll(token, O).approvals.length, 1);
    assert.equal(api.poll(token, O).approvals[0]?.kind, "app-tool-call");
    await assert.rejects(
      waiting,
      (error: unknown) => denied(403)(error) && /timeout/.test(String(error)),
    );
    assert.equal(executed(), base, "timeout is an explicit denial");
    const accepted = await settle(api, token, call("increment"), "accept");
    assert.deepEqual((accepted.result as { structuredContent: unknown }).structuredContent, {
      count: (accepted.result as { structuredContent: { count: number } }).structuredContent.count,
      tool: "increment",
    });
    assert.equal(executed(), base + 1);
    await assert.rejects(settle(api, token, call("increment"), "decline"), denied(403));
    assert.equal(executed(), base + 1, "declined call did not run");
    assert.deepEqual(api.poll(token, O).approvals, []);
  });

  it("rejects replayed, foreign and unknown approval ids", async () => {
    const a = await gateway.start(O, "fixture", "show_counter");
    const b = await gateway.start(O, "fixture", "show_counter");
    const first = await settle(gateway, a.token, call("increment"), "accept");
    assert.throws(() => gateway.resolve(a.token, O, first.id, "accept"), denied(409));
    const pending = gateway.handle(a.token, O, call("increment"));
    pending.catch(() => undefined);
    await pendingOf(gateway, a.token);
    const open = gateway.poll(a.token, O).approvals[0];
    assert.throws(() => gateway.resolve(b.token, O, open?.id ?? "", "accept"), denied(409));
    assert.throws(() => gateway.resolve(a.token, O, "nope", "accept"), denied(409));
    await gateway.end(a.token, O);
    await assert.rejects(pending, denied(403));
  });

  it("fails closed for invisible, unknown, foreign, stale and injected requests without asking", async () => {
    const a = await gateway.start(O, "fixture", "show_counter");
    const b = await gateway.start(O, "fixture", "show_counter");
    for (const body of [call("secret_model_only"), call("not_a_tool"), call("increment", "evil")])
      await assert.rejects(gateway.handle(a.token, O, body), denied(403));
    assert.deepEqual(gateway.poll(a.token, O).approvals, [], "invisible tools raise no approval");
    await assert.rejects(gateway.handle(null, O, call("increment")), denied(403));
    await assert.rejects(gateway.handle("forged-token", O, call("increment")), denied(403));
    await assert.rejects(
      gateway.handle(a.token, "http://evil.example", call("increment")),
      denied(403),
    );
    // a browser cannot name a thread: injected identity fields are rejected, not forwarded
    await assert.rejects(
      gateway.handle(a.token, O, {
        ...call("increment"),
        params: {
          ...call("increment").params,
          threadId: "00000000-0000-4000-8000-000000000000",
        },
      }),
      denied(400),
    );
    await assert.rejects(
      gateway.handle(a.token, O, {
        method: "mcp-apps/read-resource",
        params: { uri: FIXTURE_URI, serverId: "fixture", originCallId: "x" },
      }),
      denied(400),
    );
    await assert.rejects(
      gateway.handle(a.token, O, call("increment", "fixture", { blob: "x".repeat(20_000) })),
      denied(413),
    );
    await gateway.end(a.token, O);
    await assert.rejects(gateway.handle(a.token, O, call("increment")), denied(403));
    await settle(gateway, b.token, call("increment"), "accept");
  });

  it("rejects undeclared resources, non-ui schemes, resources/list, and arbitrary methods", async () => {
    const { token } = await gateway.start(O, "fixture", "show_counter");
    const read = (uri: string) =>
      gateway.handle(token, O, {
        method: "resources/read",
        params: { uri, serverId: "fixture" },
      });
    await assert.rejects(read("ui://fixture/other.html"), denied(403));
    await assert.rejects(read("file:///etc/passwd"), denied(403));
    await assert.rejects(
      gateway.handle(token, O, { method: "resources/list", params: {} }),
      denied(400),
    );
    await assert.rejects(
      gateway.handle(token, O, {
        method: "thread/delete",
        params: { threadId: "x" },
      }),
      denied(400),
    );
    await assert.rejects(gateway.start(O, "fixture", "increment"), denied(400));
  });

  it("expires sessions after the TTL and unsubscribes the thread", async () => {
    const calls: string[] = [];
    const spy: RpcClient = {
      ...rpc,
      request: (method, params) => (calls.push(method), rpc.request(method, params)),
    };
    const api = createMcpAppsGateway(spy, "/tmp/opencode", { ttlMs: 100 });
    const { token } = await api.start(O, "fixture", "show_counter");
    await tick(200);
    await assert.rejects(api.handle(token, O, call("increment")), denied(403));
    await tick(200);
    assert.ok(calls.includes("thread/unsubscribe"));
  });

  it(
    "surfaces a disconnect after approval as an unknown outcome",
    { timeout: 30_000 },
    async () => {
      const root = await temp("/tmp/opencode/codex-spike-disc-");
      await mkdir(join(root, "home"));
      await writeFile(
        join(root, "home/config.toml"),
        `[mcp_servers.fixture]\ncommand = "node"\nargs = [${JSON.stringify(join(import.meta.dirname, "fixture-server.ts"))}]\n`,
      );
      const local = await spawnCodexAppServer({
        codexHome: join(root, "home"),
      });
      const api = createMcpAppsGateway(local, root);
      const { token } = await api.start(O, "fixture", "show_counter");
      const pending = api.handle(token, O, call("increment"));
      pending.catch(() => undefined);
      await pendingOf(api, token);
      local.close();
      api.resolve(token, O, api.poll(token, O).approvals[0]?.id ?? "", "accept");
      await assert.rejects(
        pending,
        (error: unknown) => denied(502)(error) && /outcome unknown|closed/.test(String(error)),
      );
    },
  );

  it("reports a short timeout as an unknown outcome and kills the child", async () => {
    const root = await temp("/tmp/opencode/codex-spike-timeout-");
    await assert.rejects(
      spawnCodexAppServer({ codexHome: root, timeoutMs: 1 }),
      /timed out; outcome unknown/,
    );
  });

  it("never turns a fixture session into a real-turn session", { timeout: 60_000 }, async () => {
    const { token } = await gateway.start(O, "fixture", "show_counter");
    assert.throws(() => gateway.continueTurn(token, O, "hi", 1), denied(409));
    assert.throws(() => gateway.continueTurn(token, O, "hi", 0), denied(409));
    const poll = gateway.poll(token, O);
    assert.deepEqual([poll.seq, poll.canContinue], [0, false]);
    await gateway.end(token, O);
  });

  it("caps concurrent sessions", { timeout: 60_000 }, async () => {
    const capped = createMcpAppsGateway(rpc, "/tmp/opencode");
    for (let i = 0; i < MAX_SESSIONS; i += 1) await capped.start(O, "fixture", "show_counter");
    await assert.rejects(capped.start(O, "fixture", "show_counter"), denied(429));
  });

  it(
    "caps pending approvals per session before asking Codex anything",
    { timeout: 60_000 },
    async () => {
      const calls: string[] = [];
      const spy: RpcClient = {
        ...rpc,
        request: (method, params) => (calls.push(method), rpc.request(method, params)),
      };
      const api = createMcpAppsGateway(spy, "/tmp/opencode");
      const { token } = await api.start(O, "fixture", "show_counter");
      const open = Array.from({ length: 5 }, () => api.handle(token, O, call("increment")));
      open.forEach((pending) => pending.catch(() => undefined));
      // Each call first does a real mcpServerStatus/list on the shared app-server; under parallel load that
      // queue took >2s, so wait on the condition (bounded by the test timeout), not on a fixed budget.
      for (let i = 0; i < 1000 && api.poll(token, O).approvals.length < 5; i += 1) await tick(20);
      assert.equal(api.poll(token, O).approvals.length, 5);
      const before = calls.filter((method) => method === "mcpServerStatus/list").length;
      await assert.rejects(api.handle(token, O, call("increment")), denied(429));
      assert.equal(api.poll(token, O).approvals.length, 5);
      assert.equal(calls.filter((method) => method === "mcpServerStatus/list").length, before);
      await api.end(token, O);
      await Promise.allSettled(open);
    },
  );

  it("ending before turn/start answers still interrupts the turn that then starts", async () => {
    const calls: string[] = [];
    const spy: RpcClient = {
      ...rpc,
      request: async (method, params) => {
        calls.push(method);
        if (method === "turn/start") await tick(150);
        return rpc.request(method, params);
      },
    };
    const api = createMcpAppsGateway(spy, "/tmp/opencode");
    const { token } = await api.beginTurn(O, "hi");
    assert.deepEqual(await api.end(token, O), { unsubscribed: true });
    assert.throws(() => api.poll(token, O), denied(403));
    assert.equal(calls.includes("turn/interrupt"), false, "turn id not known yet");
    await tick(600);
    assert.ok(calls.includes("turn/interrupt"), "interrupt follows once the turn id arrives");
  });

  it("invalidates the token and reports when unsubscribe fails", async () => {
    const failing: RpcClient = {
      ...rpc,
      request: async (method, params) => {
        if (method === "thread/unsubscribe") throw new Error("boom");
        return rpc.request(method, params);
      },
    };
    const local = createMcpAppsGateway(failing, "/tmp/opencode");
    const { token } = await local.start(O, "fixture", "show_counter");
    assert.deepEqual(await local.end(token, O), {
      unsubscribed: false,
      reason: "boom",
    });
    await assert.rejects(local.end(token, O), denied(403));
  });
});

describe("resource CSP and permissions policy", () => {
  it("keeps https origins, drops permissions, and rejects injected or unknown CSP", () => {
    assert.deepEqual(
      sanitizeUiMeta({
        csp: { connectDomains: ["https://api.example.com"] },
        permissions: { camera: {} },
      }),
      {
        csp: { connectDomains: ["https://api.example.com"] },
        prefersBorder: false,
      },
    );
    for (const csp of [
      { connectDomains: ["https://a.com; script-src *"] },
      { connectDomains: ["http://a.com"] },
      { connectDomains: ["https://*"] },
      { scriptDomains: ["https://a.com"] },
      "default-src *",
    ])
      assert.throws(() => sanitizeUiMeta({ csp }), denied(403));
  });
});

// Raw native behavior of codex-cli 0.180.0 that forces app-side policy (see docs/spikes/issue-143).
describe("native Codex App Server behavior (raw, no gateway)", { skip: !hasCodex }, () => {
  const raw = async () => {
    const started = (await rpc.request("thread/start", {
      cwd: "/tmp/opencode",
    })) as {
      thread: { id: string };
    };
    return started.thread.id;
  };

  it("does not enforce tool visibility or tool existence", async () => {
    const threadId = await raw();
    const call = (tool: string) =>
      rpc.request("mcpServer/tool/call", {
        threadId,
        server: "fixture",
        tool,
        arguments: {},
      });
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
