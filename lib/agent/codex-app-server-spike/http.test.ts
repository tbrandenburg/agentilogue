import assert from "node:assert/strict";
import { it } from "node:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSpikeHandler,
  nativePreviewAvailable,
  prepareCodexDirectory,
  resolveCodexDirectory,
} from "./http";
import { Denied, type McpAppsGateway } from "./gateway";
import { MAX_REQUEST_BYTES } from "./policy";

const unreachable = async (): Promise<never> => {
  throw new Error("must not be reached");
};
const seen: unknown[][] = [];
const gateway: McpAppsGateway = {
  start: unreachable,
  beginTurn: unreachable,
  continueTurn: (token, owner, prompt, expectedSeq) => {
    seen.push([token, owner, prompt, expectedSeq]);
    if (token !== "good" || owner !== "http://127.0.0.1:8143")
      throw new Denied("unknown session", 403);
    if (expectedSeq !== 1) throw new Denied("stale turn sequence", 409);
    return { seq: 2 };
  },
  poll: (token, owner) => {
    if (token !== "good" || owner !== "http://127.0.0.1:8143")
      throw new Denied("unknown session", 403);
    return { approvals: [], turn: undefined, seq: 0, canContinue: false, maxTurns: 8 };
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
const call = { method: "tools/call", params: { name: "t", serverId: "s" } };
const post = (headers: Record<string, string>, body: unknown = call) =>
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

it("given multibyte and misleading or absent content-length, then oversize is 413 before JSON parse", async () => {
  const handler = on();
  const headers = { ...local, "x-spike-session": "good" };
  const multibyte = JSON.stringify({
    method: "tools/call",
    pad: "€".repeat(MAX_REQUEST_BYTES / 3),
  });
  assert.ok(multibyte.length < MAX_REQUEST_BYTES);
  assert.equal(
    (await handler(post({ ...headers, "content-length": "10" }, multibyte))).status,
    413,
  );
  assert.equal((await handler(post(headers, "x".repeat(MAX_REQUEST_BYTES + 1)))).status, 413);
});

it("given an unsupported method, then it is rejected before the gateway is constructed", async () => {
  let built = 0;
  const handler = createSpikeHandler(
    async () => (built++, gateway),
    () => true,
  );
  const headers = { ...local, "x-spike-session": "good" };
  assert.equal((await handler(post(headers, { method: "nope" }))).status, 400);
  assert.equal(built, 0);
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
  const response = await handler(post(local, { method: "spike/turn", prompt: "hi" }));
  assert.equal(response.status, 404);
  assert.equal(built, 0);
});

it("given REAL_TURN unset, empty, 0 or other than 1, then spike/turn is 404 without a gateway", async () => {
  let built = 0;
  const handler = createSpikeHandler(
    async () => (built++, gateway),
    () => true,
  );
  const key = "AGENTILOGUE_SPIKE_CODEX_REAL_TURN";
  try {
    for (const value of ["", "0", "true"]) {
      process.env[key] = value;
      assert.equal(
        (await handler(post(local, { method: "spike/turn", prompt: "hi" }))).status,
        404,
      );
    }
  } finally {
    delete process.env[key];
  }
  assert.equal(built, 0);
});

it("given spike/continue, then it needs REAL_TURN, a strict body, and forwards only token, origin, prompt and sequence", async () => {
  const key = "AGENTILOGUE_SPIKE_CODEX_REAL_TURN";
  const handler = on();
  const headers = { ...local, "x-spike-session": "good" };
  const next = { method: "spike/continue", prompt: "more", expectedSeq: 1 };
  assert.equal((await handler(post(headers, next))).status, 404);
  process.env[key] = "1";
  try {
    seen.length = 0;
    const ok = await handler(post(headers, next));
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { seq: 2 });
    assert.deepEqual(seen, [["good", "http://127.0.0.1:8143", "more", 1]]);
    for (const bad of [
      { ...next, threadId: "th-other" },
      { ...next, model: "x" },
      { ...next, cwd: "/" },
      { ...next, expectedSeq: 0 },
      { ...next, expectedSeq: 1.5 },
      { ...next, prompt: "" },
      { method: "spike/continue", prompt: "more" },
    ])
      assert.equal((await handler(post(headers, bad))).status, 400);
    assert.equal((await handler(post(headers, { ...next, expectedSeq: 9 }))).status, 409);
    assert.equal((await handler(post(local, next))).status, 403);
    assert.equal(
      (await handler(post({ ...headers, origin: "http://evil.example" }, next))).status,
      403,
    );
  } finally {
    delete process.env[key];
  }
});

it("answers a null or malformed origin/referer with 403, never a 500", async () => {
  const handler = on();
  for (const headers of [{ origin: "null" }, { referer: "not a url" }] as Record<string, string>[])
    assert.equal((await handler(post({ ...headers, "x-spike-session": "good" }))).status, 403);
  assert.equal((await handler(post({ ...local, "x-spike-session": "good" }))).status, 200);
});

it("preserves caller-owned native Codex configuration and keeps the fixture default", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-preview-config-"));
  try {
    const config = join(root, "home", "config.toml");
    const { home, cwd } = await prepareCodexDirectory(root, true);
    assert.equal(home, join(root, "home"));
    assert.equal(cwd, join(root, "workspace"));
    const fixture = await readFile(config, "utf8");
    assert.match(fixture, /\[mcp_servers\.fixture\]/);
    const supplied = '# preserve exact bytes\n[mcp_servers.example]\ncommand = "example"\n';
    await writeFile(config, supplied);
    await prepareCodexDirectory(root, true);
    assert.equal(await readFile(config, "utf8"), supplied);
    await prepareCodexDirectory(root, false);
    assert.equal(await readFile(config, "utf8"), fixture);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects a caller-owned config path that is not a regular file", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-preview-config-"));
  try {
    const home = join(root, "home");
    await mkdir(home);
    const target = join(root, "target.toml");
    await writeFile(target, "unchanged");
    await symlink(target, join(home, "config.toml"));
    await assert.rejects(prepareCodexDirectory(root, true));
    assert.equal(await readFile(target, "utf8"), "unchanged");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("uses a deliberately selected existing Codex profile without modifying it", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-preview-profile-"));
  try {
    const config = join(root, "config.toml");
    const auth = join(root, "auth.json");
    await writeFile(config, "# caller-owned profile");
    await writeFile(auth, "synthetic credential");
    const resolved = await resolveCodexDirectory(true, undefined, root);
    assert.equal(resolved.home, root);
    assert.equal(resolved.homeDir, undefined);
    assert.equal(await readFile(config, "utf8"), "# caller-owned profile");
    assert.equal(await readFile(auth, "utf8"), "synthetic credential");
    await assert.rejects(resolveCodexDirectory(false, undefined, root));
    await assert.rejects(resolveCodexDirectory(true, root, root));
    await assert.rejects(resolveCodexDirectory(true, undefined, join(root, "missing")));
    await assert.rejects(resolveCodexDirectory(true, undefined, "relative"));
    await assert.rejects(resolveCodexDirectory(true));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("does not start the fixture against an existing Codex profile", async () => {
  const key = "AGENTILOGUE_SPIKE_CODEX_PROFILE";
  const previous = process.env[key];
  process.env[key] = "/synthetic/profile";
  try {
    let built = 0;
    const handler = createSpikeHandler(
      async () => (built++, gateway),
      () => true,
    );
    assert.equal((await handler(post(local, { method: "spike/start" }))).status, 404);
    assert.equal(built, 0);
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});

it("offers the preview locally and accepts remote origins only with explicit proxy trust", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-native-origin-"));
  const env = {
    AGENTILOGUE_SPIKE_CODEX_MCP_APPS: "1",
    AGENTILOGUE_SPIKE_CODEX_REAL_TURN: "1",
    AGENTILOGUE_SPIKE_CODEX_PROFILE: root,
    AGENTILOGUE_SPIKE_CODEX_TRUSTED_PROXY: "0",
    AGENT_TRUSTED_LOCAL: "1",
    AGENT_TRUSTED_APP_ORIGIN: "https://chat.example.org",
  };
  const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    let built = 0;
    const handler = createSpikeHandler(async () => {
      built++;
      return {
        ...gateway,
        poll: () => ({ approvals: [], turn: undefined, seq: 0, canContinue: false, maxTurns: 8 }),
      };
    });
    const proxy = {
      host: "chat.example.org",
      origin: "https://chat.example.org",
      "x-forwarded-host": "chat.example.org",
      "x-forwarded-proto": "https",
    };
    const poll = { method: "session/poll" };
    assert.equal(nativePreviewAvailable(new Headers({ host: "127.0.0.1:8143" })), true);
    assert.equal(nativePreviewAvailable(new Headers(proxy)), false);
    assert.equal((await handler(post(proxy, poll))).status, 403);
    assert.equal(built, 0);
    process.env.AGENTILOGUE_SPIKE_CODEX_TRUSTED_PROXY = "1";
    assert.equal(nativePreviewAvailable(new Headers(proxy)), true);
    assert.equal((await handler(post(proxy, poll))).status, 200);
    assert.equal(
      (await handler(post({ ...proxy, origin: "https://evil.example" }, poll))).status,
      403,
    );
    assert.equal(
      (await handler(post({ ...proxy, "x-forwarded-host": "evil.example" }, poll))).status,
      403,
    );
    process.env.AGENT_TRUSTED_LOCAL = "0";
    assert.equal(nativePreviewAvailable(new Headers(proxy)), false);
    assert.equal((await handler(post(proxy, poll))).status, 403);
    process.env.AGENTILOGUE_SPIKE_CODEX_MCP_APPS = "0";
    assert.equal(nativePreviewAvailable(new Headers(proxy)), false);
    assert.equal((await handler(post(proxy, poll))).status, 404);
    assert.equal(built, 1);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
});
