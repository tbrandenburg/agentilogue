import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnCodexAppServer, type RpcClient } from "./client";
import { stopAndWait } from "./process-stop";
import { createCredentialHome, type CredentialHome } from "./credential-home";
import { Denied, createMcpAppsGateway, type Decision, type McpAppsGateway } from "./gateway";

// Opt-in: real authenticated model turns. Needs AGENTILOGUE_SPIKE_CODEX_AUTH_E2E=1 and
// AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE=<path to an auth.json>. The file is copied (never read)
// once into a 0700 mkdtemp CODEX_HOME that is deleted on exit, SIGINT/SIGTERM and uncaught errors.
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

let creds: CredentialHome | undefined;
let root = "";
let rpc: RpcClient;
let gateway: McpAppsGateway;
const clients: RpcClient[] = [];
const spawnClient = async () => {
  const client = await spawnCodexAppServer({ codexHome: join(root, "home") });
  clients.push(client);
  return client;
};

before(async () => {
  if (!enabled || !source) return;
  creds = createCredentialHome(source, () => {
    clients.forEach((client) => client.close());
    const left = stopAndWait(
      clients.flatMap((client) => (client.pid ? [{ pid: client.pid }] : [])),
    );
    assert.deepEqual(left, [], "app-server processes survived SIGKILL");
  });
  root = creds.root;
  mkdirSync(join(root, "ws"));
  await writeFile(
    join(root, "home/config.toml"),
    `[mcp_servers.fixture]\ncommand = "node"\nargs = [${JSON.stringify(join(import.meta.dirname, "fixture-server.ts"))}]\n`,
  );
  rpc = await spawnClient();
  gateway = createMcpAppsGateway(rpc, join(root, "ws"));
});
after(() => creds?.remove());

const denied = (status: number) => (error: unknown) =>
  error instanceof Denied && error.status === status;
const O = "http://127.0.0.1:8143";
const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const inc = {
  method: "tools/call",
  params: { name: "increment", serverId: "fixture" },
};

// Drives a turn like the browser would: polls, answers every elicitation with `decide`.
const drive = async (api: McpAppsGateway, token: string, decide: Decision, until = () => false) => {
  const answered: string[] = [];
  for (let i = 0; i < 400; i += 1) {
    const poll = api.poll(token, O);
    for (const approval of poll.approvals) {
      assert.equal(approval.kind, "elicitation");
      answered.push(approval.prompt);
      api.resolve(token, O, approval.id, decide);
    }
    if (poll.turn?.status === "done" || until()) return { poll, answered };
    await tick(250);
  }
  throw new Error("turn did not finish");
};
const done = (poll: ReturnType<McpAppsGateway["poll"]>) => {
  assert.equal(poll.turn?.status, "done");
  if (poll.turn?.status !== "done") throw new Error("unreachable");
  return poll.turn;
};

describe("real Codex model turn", { skip: !enabled }, () => {
  it(
    "waits for the user on the model's elicitation, then renders data and gates an app-initiated call",
    { timeout: 120_000 },
    async () => {
      const { token } = await gateway.beginTurn(O, CALL, model);
      const first = await (async () => {
        for (let i = 0; i < 200; i += 1) {
          const poll = gateway.poll(token, O);
          if (poll.approvals.length) return poll;
          await tick(250);
        }
        throw new Error("no elicitation surfaced");
      })();
      assert.equal(
        first.turn?.status,
        "running",
        "the turn waits for the user, nothing auto-accepted",
      );
      assert.equal(first.approvals[0]?.kind, "elicitation");
      assert.equal(first.approvals[0]?.tool, "show_counter");
      gateway.resolve(token, O, first.approvals[0]?.id ?? "", "accept");
      const result = done((await drive(gateway, token, "accept")).poll);
      assert.equal(result.outcome.turnStatus, "completed");
      assert.equal(result.outcome.toolStatus, "completed");
      assert.deepEqual(
        result.outcome.approvals.map((a) => [a.kind, a.by]),
        [["mcp_tool_call", "user"]],
      );
      const shown = result.items.find((item) => item.type === "app");
      assert.equal(shown?.type === "app" && shown.part.resourceUri, "ui://fixture/counter.html");
      assert.deepEqual(
        ((shown?.type === "app" ? shown.part.output : {}) as { structuredContent: unknown })
          .structuredContent,
        {
          count: 0,
          tool: "show_counter",
        },
      );
      // Codex raises no request for app-initiated calls; the gateway's own approval gates them
      const call = gateway.handle(token, O, inc);
      for (let i = 0; i < 100 && !gateway.poll(token, O).approvals.length; i += 1) await tick(50);
      const [ask] = gateway.poll(token, O).approvals;
      assert.equal(ask?.kind, "app-tool-call");
      gateway.resolve(token, O, ask?.id ?? "", "accept");
      assert.deepEqual(((await call) as { structuredContent: unknown }).structuredContent, {
        count: 1,
        tool: "increment",
      });
      await assert.rejects(
        gateway.handle(token, O, {
          ...inc,
          params: { ...inc.params, name: "secret_model_only" },
        }),
        denied(403),
      );
      assert.deepEqual(rpc.rejectedServerRequests, []);
    },
  );

  it(
    "records a declined elicitation as a failed item with no app part",
    { timeout: 120_000 },
    async () => {
      const { token } = await gateway.beginTurn(O, CALL, model);
      const result = done((await drive(gateway, token, "decline")).poll);
      assert.equal(
        result.items.some((item) => item.type === "app"),
        false,
      );
      assert.equal(result.outcome.toolStatus, "failed");
      assert.match(result.outcome.toolError ?? "", /rejected/);
      assert.equal(result.outcome.approvals[0]?.decision, "decline");
    },
  );

  it(
    "owns threads per session: foreign origin, stale token and foreign threadId are refused by the gateway",
    { timeout: 120_000 },
    async () => {
      const a = await gateway.beginTurn(O, CALL, model);
      const b = await gateway.beginTurn(O, CALL, model);
      assert.notEqual(a.token, b.token);
      await drive(gateway, a.token, "accept");
      await drive(gateway, b.token, "accept");
      assert.throws(() => gateway.poll(a.token, "http://evil.example"), denied(403));
      const threads = (await rpc.request("thread/loaded/list", {})) as {
        data: string[];
      };
      const foreign = threads.data[0];
      await assert.rejects(
        gateway.handle(a.token, O, {
          ...inc,
          params: { ...inc.params, threadId: foreign },
        }),
        denied(400),
      );
      await gateway.end(a.token, O);
      assert.throws(() => gateway.poll(a.token, O), denied(403));
      assert.ok(gateway.poll(b.token, O), "the other session is unaffected");
      const raw = await rpc.request("mcpServer/tool/call", {
        threadId: foreign,
        server: "fixture",
        tool: "increment",
        arguments: {},
      });
      assert.ok(
        (raw as { structuredContent: unknown }).structuredContent,
        "Codex itself executes a call for any live thread id: ownership is app-owned",
      );
    },
  );

  it(
    "interrupt mid-call ends the turn as 'interrupted - outcome unknown' (no item/completed)",
    { timeout: 120_000 },
    async () => {
      const { token } = await gateway.beginTurn(O, SLOW, model);
      let accepted = 0;
      for (let i = 0; i < 200 && accepted === 0; i += 1) {
        for (const approval of gateway.poll(token, O).approvals) {
          gateway.resolve(token, O, approval.id, "accept");
          accepted += 1;
        }
        await tick(250);
      }
      await tick(2000);
      await gateway.interrupt(token, O);
      const result = done((await drive(gateway, token, "decline")).poll);
      assert.equal(result.outcome.turnStatus, "interrupted");
      assert.equal(result.outcome.toolStatus, "unknown");
      assert.equal(result.outcome.toolError, "interrupted - outcome unknown");
      assert.equal(
        result.items.some((item) => item.type === "app"),
        false,
      );
    },
  );

  it(
    "surfaces a disconnect mid-turn as 'disconnected - outcome unknown'",
    { timeout: 120_000 },
    async () => {
      const local = await spawnClient();
      const api = createMcpAppsGateway(local, join(root, "ws"));
      const { token } = await api.beginTurn(O, SLOW, model);
      let accepted = 0;
      for (let i = 0; i < 200 && accepted === 0; i += 1) {
        for (const approval of api.poll(token, O).approvals) {
          api.resolve(token, O, approval.id, "accept");
          accepted += 1;
        }
        await tick(250);
      }
      await tick(2000);
      local.close();
      const result = done(api.poll(token, O));
      assert.equal(result.outcome.turnStatus, "disconnected");
      assert.equal(result.outcome.toolError, "disconnected - outcome unknown");
    },
  );
});
