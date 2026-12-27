import assert from "node:assert/strict";
import { it } from "node:test";
import { createSpikeHandler } from "./http";
import { Denied, type McpAppsGateway } from "./gateway";
import { MAX_REQUEST_BYTES } from "./policy";

const unreachable = async (): Promise<never> => {
  throw new Error("must not be reached");
};
const seen: unknown[][] = [];
const gateway: McpAppsGateway = {
  start: unreachable,
  beginTurn: unreachable,
  poll: (token, owner) => {
    if (token !== "good" || owner !== "http://127.0.0.1:8143")
      throw new Denied("unknown session", 403);
    return { approvals: [], turn: undefined };
  },
  resolve: (...args) => {
    seen.push(args);
    if (args[2] === "replayed") throw new Denied("approval unknown or already resolved", 409);
  },
  interrupt: async () => undefined,
  handle: async (token, owner, body) => {
    if (token !== "good" || owner !== "http://127.0.0.1:8143")
      throw new Denied("unknown session", 403);
    if ((body as { method?: string }).method !== "tools/call")
      throw new Denied("unsupported method", 400);
    return { ok: true };
  },
  end: async () => ({ unsubscribed: true }),
};
const post = (headers: Record<string, string>, body: unknown = { method: "tools/call" }) =>
  new Request("http://127.0.0.1:8143/api/spikes/codex-mcp-apps", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      host: "127.0.0.1:8143",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const local = { origin: "http://127.0.0.1:8143" };
const on = () =>
  createSpikeHandler(
    async () => gateway,
    () => true,
  );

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
  const handler = on();
  assert.equal((await handler(post({ origin: "http://evil.example" }))).status, 403);
  assert.equal((await handler(post(local))).status, 403);
  assert.equal((await handler(post({ ...local, "x-spike-session": "other" }))).status, 403);
  assert.equal((await handler(post({ ...local, "x-spike-session": "good" }))).status, 200);
  const poll = { method: "session/poll" };
  assert.equal((await handler(post({ ...local, "x-spike-session": "good" }, poll))).status, 200);
  assert.equal((await handler(post(local, poll))).status, 403);
});

it("rejects oversized and malformed bodies before the gateway sees them", async () => {
  const handler = on();
  const headers = { ...local, "x-spike-session": "good" };
  const big = { method: "tools/call", pad: "x".repeat(MAX_REQUEST_BYTES) };
  assert.equal((await handler(post(headers, big))).status, 413);
  assert.equal(
    (await handler(post({ ...headers, "content-length": String(MAX_REQUEST_BYTES + 1) }, "{}")))
      .status,
    413,
  );
  assert.equal((await handler(post(headers, "{not json"))).status, 400);
});

it("maps a replayed approval id to 409 and forwards the decision with token and origin", async () => {
  const handler = on();
  const headers = { ...local, "x-spike-session": "good" };
  const resolve = (id: string) =>
    post(headers, { method: "approval/resolve", id, decision: "decline" });
  assert.equal((await handler(resolve("a1"))).status, 200);
  assert.deepEqual(seen.at(-1), ["good", "http://127.0.0.1:8143", "a1", "decline"]);
  assert.equal((await handler(resolve("replayed"))).status, 409);
  assert.equal(
    (
      await handler(
        post(headers, {
          method: "approval/resolve",
          id: "a1",
          decision: "maybe",
        }),
      )
    ).status,
    400,
  );
});

it("keeps the real-model turn endpoint off, without spawning the gateway, unless an auth source is set", async () => {
  let built = 0;
  const handler = createSpikeHandler(
    async () => (built++, gateway),
    () => true,
  );
  assert.equal(process.env.AGENTILOGUE_SPIKE_CODEX_REAL_TURN, undefined);
  const response = await handler(post(local, { method: "spike/turn" }));
  assert.equal(response.status, 404);
  assert.equal(built, 0);
});

it("answers a null or malformed origin/referer with 403, never a 500", async () => {
  const handler = on();
  for (const headers of [{ origin: "null" }, { referer: "not a url" }] as Record<string, string>[])
    assert.equal((await handler(post({ ...headers, "x-spike-session": "good" }))).status, 403);
  assert.equal((await handler(post({ ...local, "x-spike-session": "good" }))).status, 200);
});
