import assert from "node:assert/strict";
import { it } from "node:test";
import { createGetHandler, createPostHandler } from "@/lib/agent/http-handlers";
import type { AgentProvider } from "@/lib/agent/contracts/provider";

const startBody = JSON.stringify({
  conversationId: "conversation-1",
  input: [{ type: "text", text: "hello" }],
});
const controlBody = JSON.stringify({
  kind: "cancel",
  runId: "00000000-0000-4000-8000-000000000000",
  conversationId: "conversation-1",
});

function setup() {
  const calls = {
    start: 0,
    observe: 0,
    cancel: 0,
    respond: 0,
    configOptions: undefined as unknown,
  };
  const provider = {
    id: "test",
    describe: () => ({}),
    start: async (run: {
      runId: string;
      configOptions?: Readonly<Record<string, string | boolean>>;
    }) => {
      calls.start++;
      calls.configOptions = run.configOptions;
      return { runId: run.runId };
    },
    observe: () => {
      calls.observe++;
      return (async function* () {})();
    },
    cancel: async () => {
      calls.cancel++;
      return "dispatched" as const;
    },
    respond: async () => {
      calls.respond++;
      return "dispatched" as const;
    },
  } as unknown as AgentProvider;
  return {
    calls,
    provider,
    post: createPostHandler(provider),
    get: createGetHandler(provider),
  };
}

function request(
  body: string,
  headers: Record<string, string>,
  url = "http://localhost:3000/api/agent",
) {
  return new Request(url, { method: "POST", headers, body });
}

const sameOriginHeaders = {
  host: "localhost:3000",
  origin: "http://localhost:3000",
  "content-type": "application/json",
};

it("accepts a valid same-origin localhost JSON start request", async () => {
  const { calls, post } = setup();
  const response = await post(request(startBody, sameOriginHeaders));

  assert.equal(response.status, 202);
  assert.deepEqual(calls, {
    start: 1,
    observe: 0,
    cancel: 0,
    respond: 0,
    configOptions: undefined,
  });
});

it("passes advertised config values through the shared ACP route handler", async () => {
  const { calls, post } = setup();
  const response = await post(
    request(
      JSON.stringify({
        conversationId: "conversation-1",
        input: [{ type: "text", text: "hello" }],
        configOptions: { model: "model-2", brave_mode: true },
      }),
      sameOriginHeaders,
    ),
  );
  assert.equal(response.status, 202);
  assert.deepEqual(calls.configOptions, { model: "model-2", brave_mode: true });

  const invalid = await post(
    request(
      JSON.stringify({
        conversationId: "conversation-1",
        input: [{ type: "text", text: "hello" }],
        configOptions: { model: ["model-2"] },
      }),
      sameOriginHeaders,
    ),
  );
  assert.equal(invalid.status, 400);
  assert.equal(calls.start, 1);
});

it("accepts the configured loopback application host", async () => {
  const { calls, post } = setup();
  const response = await post(
    request(
      startBody,
      {
        host: "127.0.0.1:3000",
        origin: "http://127.0.0.1:3000",
        "content-type": "application/json; charset=utf-8",
      },
      "http://127.0.0.1:3000/api/agent",
    ),
  );

  assert.equal(response.status, 202);
  assert.equal(calls.start, 1);
});

it("accepts only the explicitly configured forwarded HTTPS app origin", async () => {
  const { calls, provider } = setup();
  const headers = {
    host: "127.0.0.1:8020",
    origin: "https://agentilogue.test",
    "x-forwarded-host": "agentilogue.test",
    "x-forwarded-proto": "https",
    "content-type": "application/json",
  };
  const post = createPostHandler(provider, "https://agentilogue.test");
  const localResponse = await post(request(startBody, sameOriginHeaders));
  assert.equal(localResponse.status, 202);
  assert.equal(calls.start, 1);

  const response = await post(request(startBody, headers));

  assert.equal(response.status, 202);
  assert.equal(calls.start, 2);
  const browserControlledLaunch = await post(
    request(
      JSON.stringify({
        conversationId: "conversation-2",
        input: [{ type: "text", text: "hello" }],
        executable: "/tmp/attacker",
        args: ["--unsafe"],
        cwd: "/tmp",
        environment: { CODEX_API_KEY: "browser-value" },
        sessionId: "native-session",
      }),
      headers,
    ),
  );
  assert.equal(browserControlledLaunch.status, 400);
  assert.equal(calls.start, 2);
  for (const invalid of [
    { ...headers, origin: "https://other.test" },
    { ...headers, "x-forwarded-host": "other.test" },
    { ...headers, "x-forwarded-proto": "http" },
    { ...headers, "x-forwarded-host": "agentilogue.test, other.test" },
  ]) {
    const rejected = await post(request(startBody, invalid));
    assert.equal(rejected.status, 403);
  }
  assert.equal(calls.start, 2);
});

it("rejects the external origin when no explicit policy is configured", async () => {
  const { calls, post } = setup();
  const response = await post(
    request(startBody, {
      host: "127.0.0.1:8020",
      origin: "https://agentilogue.test",
      "x-forwarded-host": "agentilogue.test",
      "x-forwarded-proto": "https",
      "content-type": "application/json",
    }),
  );
  assert.equal(response.status, 403);
  assert.equal(calls.start, 0);
});

it("applies the configured external origin policy to observation requests", async () => {
  const { calls, provider } = setup();
  const get = createGetHandler(provider, "https://agentilogue.test");
  const url = "http://127.0.0.1:8020/api/agent?runId=00000000-0000-4000-8000-000000000000";
  const local = await get(
    new Request(url, {
      headers: {
        host: "127.0.0.1:8020",
        origin: "http://127.0.0.1:8020",
      },
    }),
  );
  assert.equal(local.status, 404);
  assert.equal(calls.observe, 1);

  const valid = await get(
    new Request(url, {
      headers: {
        host: "127.0.0.1:8020",
        origin: "https://agentilogue.test",
        "x-forwarded-host": "agentilogue.test",
        "x-forwarded-proto": "https",
      },
    }),
  );
  assert.equal(valid.status, 404);
  assert.equal(calls.observe, 2);
  const invalid = await get(
    new Request(url, {
      headers: {
        host: "127.0.0.1:8020",
        origin: "https://unconfigured.test",
        "x-forwarded-host": "agentilogue.test",
        "x-forwarded-proto": "https",
      },
    }),
  );
  assert.equal(invalid.status, 403);
  assert.equal(calls.observe, 2);
});

it("accepts same-origin browser requests that omit Origin but send a matching Referer", async () => {
  const { calls, post } = setup();
  const headers = { ...sameOriginHeaders, referer: "http://localhost:3000/" };
  delete (headers as Partial<typeof headers>).origin;
  const response = await post(request(startBody, headers));

  assert.equal(response.status, 202);
  assert.equal(calls.start, 1);
});

it("rejects foreign or missing Origin before start and control dispatch", async () => {
  for (const origin of ["https://attacker.example", undefined]) {
    const { calls, post } = setup();
    const headers = { ...sameOriginHeaders };
    if (origin === undefined) delete (headers as Partial<typeof headers>).origin;
    else headers.origin = origin;

    const start = await post(request(startBody, headers));
    const control = await post(request(controlBody, headers));

    assert.equal(start.status, 403);
    assert.equal(control.status, 403);
    assert.deepEqual(calls, {
      start: 0,
      observe: 0,
      cancel: 0,
      respond: 0,
      configOptions: undefined,
    });
  }
});

it("rejects a missing Origin and Referer or a foreign Referer", async () => {
  const invalidHeaders: Record<string, string>[] = [
    { host: "localhost:3000", "content-type": "application/json" },
    {
      host: "localhost:3000",
      "content-type": "application/json",
      referer: "https://attacker.example/",
    },
  ];
  for (const headers of invalidHeaders) {
    const { calls, post } = setup();
    const response = await post(request(startBody, headers));
    assert.equal(response.status, 403);
    assert.equal(calls.start, 0);
  }
});

it("rejects unsupported content type before provider calls", async () => {
  const { calls, post } = setup();
  const response = await post(
    request(startBody, { ...sameOriginHeaders, "content-type": "text/plain" }),
  );

  assert.equal(response.status, 403);
  assert.deepEqual(calls, {
    start: 0,
    observe: 0,
    cancel: 0,
    respond: 0,
    configOptions: undefined,
  });
});

it("rejects unexpected or mismatched Host before provider calls", async () => {
  for (const host of ["attacker.example", "localhost:3001"]) {
    const { calls, post } = setup();
    const response = await post(request(startBody, { ...sameOriginHeaders, host }));

    assert.equal(response.status, 403);
    assert.deepEqual(calls, {
      start: 0,
      observe: 0,
      cancel: 0,
      respond: 0,
      configOptions: undefined,
    });
  }
});

it("rejects cross-origin and source-less observation GETs before provider lookup", async () => {
  const invalidHeaders: Record<string, string>[] = [
    { host: "localhost:3000", origin: "https://attacker.example" },
    { host: "localhost:3000" },
  ];
  for (const headers of invalidHeaders) {
    const { calls, get } = setup();
    const response = await get(
      new Request("http://localhost:3000/api/agent?runId=00000000-0000-4000-8000-000000000000", {
        headers,
      }),
    );
    assert.equal(response.status, 403);
    assert.equal(calls.observe, 0);
  }
});
