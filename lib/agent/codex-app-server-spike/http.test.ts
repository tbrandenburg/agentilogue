import assert from "node:assert/strict";
import { it } from "node:test";
import { createSpikeHandler } from "./http";
import type { McpAppsGateway } from "./gateway";
import { Denied } from "./gateway";

const gateway: McpAppsGateway = {
  start: async () => {
    throw new Error("must not be reached");
  },
  handle: async (token) => {
    if (token !== "good") throw new Denied("unknown session", 403);
    return { ok: true };
  },
  end: async () => ({ unsubscribed: true }),
};
const post = (headers: Record<string, string>, body: unknown = { method: "tools/call" }) =>
  new Request("http://127.0.0.1:8143/api/spikes/codex-mcp-apps", {
    method: "POST",
    headers: { "content-type": "application/json", host: "127.0.0.1:8143", ...headers },
    body: JSON.stringify(body),
  });
const local = { origin: "http://127.0.0.1:8143" };

it("is disabled by default and does not construct a gateway", async () => {
  let built = 0;
  const handler = createSpikeHandler(
    async () => (built++, gateway),
    () => false,
  );
  assert.equal((await handler(post(local))).status, 404);
  assert.equal(built, 0);
});

it("rejects cross-origin callers and unknown sessions, and passes only the allowed session", async () => {
  const handler = createSpikeHandler(
    async () => gateway,
    () => true,
  );
  assert.equal((await handler(post({ origin: "http://evil.example" }))).status, 403);
  assert.equal((await handler(post(local))).status, 403);
  assert.equal((await handler(post({ ...local, "x-spike-session": "other" }))).status, 403);
  assert.equal((await handler(post({ ...local, "x-spike-session": "good" }))).status, 200);
});
