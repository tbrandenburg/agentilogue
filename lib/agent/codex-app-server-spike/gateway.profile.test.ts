import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { spawnCodexAppServer, type RpcClient } from "./client";
import { createMcpAppsGateway, type McpAppsGateway } from "./gateway";

// Opt-in: real model inference on an existing, operator-selected Codex profile (read in place, never
// copied) with a disposable workspace. Text-only prompts: nothing generated is ever rendered.
const profile = process.env.AGENTILOGUE_SPIKE_CODEX_PROFILE;
const enabled = process.env.AGENTILOGUE_SPIKE_CODEX_PROFILE_E2E === "1" && Boolean(profile);
if (!enabled)
  console.log(
    "SKIP gateway.profile.test: set AGENTILOGUE_SPIKE_CODEX_PROFILE_E2E=1 and AGENTILOGUE_SPIKE_CODEX_PROFILE to run",
  );
const O = "http://127.0.0.1:8143";
const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let rpc: RpcClient;
let gateway: McpAppsGateway;
let workspace = "";
const requests: string[] = [];
before(async () => {
  if (!enabled || !profile) return;
  await mkdir("/tmp/opencode", { recursive: true });
  workspace = await mkdtemp("/tmp/opencode/codex-profile-ws-");
  const real = await spawnCodexAppServer({ codexHome: profile });
  rpc = {
    ...real,
    request: (method, params) => (requests.push(method), real.request(method, params)),
  };
  gateway = createMcpAppsGateway(rpc, workspace);
});
after(async () => {
  rpc?.close();
  if (workspace) await rm(workspace, { recursive: true, force: true });
});

const settled = async (token: string) => {
  for (let i = 0; i < 240; i += 1) {
    const poll = gateway.poll(token, O);
    if (poll.approvals.length) throw new Error("unexpected approval for a text-only prompt");
    if (poll.turn?.status === "done") return poll;
    await tick(500);
  }
  throw new Error("turn did not finish");
};
const reply = (poll: ReturnType<McpAppsGateway["poll"]>) =>
  poll.turn?.status === "done"
    ? poll.turn.items.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n")
    : "";

describe("real Codex multi-turn continuity (existing profile)", { skip: !enabled }, () => {
  it(
    "answers a follow-up that depends on the first answer on the same thread",
    { timeout: 240_000 },
    async () => {
      const { token } = await gateway.beginTurn(
        O,
        "Remember the secret word PINEAPPLE-7. Reply only with: stored. Do not use any tools.",
      );
      const first = await settled(token);
      assert.equal(first.canContinue, true);
      assert.equal(first.seq, 1);
      gateway.continueTurn(
        token,
        O,
        "What was the secret word? Reply with only the word. Do not use any tools.",
        1,
      );
      const second = await settled(token);
      assert.equal(second.seq, 2);
      assert.match(reply(second), /PINEAPPLE-7/);
      assert.equal(requests.filter((m) => m === "thread/start").length, 1);
      assert.equal(requests.filter((m) => m === "turn/start").length, 2);
      await gateway.end(token, O);
    },
  );
});
