import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  agentFetchOptions,
  agentHeaders,
  isAgentEndpoint,
  parseAgentConnection,
  parseAgentConnections,
  serializeAgentConnections,
} from "@/lib/agent-connection";
import { LocalHttpAgent } from "@/app/ag-ui-session";

describe("external agent connection", () => {
  const profile = {
    id: "00000000-0000-4000-8000-000000000001",
    protocol: "ag-ui",
    name: "Test",
    url: "http://127.0.0.1:8000/agent",
    authType: "bearer",
  } as const;
  it("only accepts loopback HTTP without URL credentials or query", () => {
    for (const url of [
      "https://example.com/agent",
      "http://127.0.0.1@example.com/agent",
      "http://user:pass@localhost/agent",
      "http://localhost/agent?key=secret",
      "http://localhost/agent#token",
      "file:///tmp/test",
    ])
      assert.equal(isAgentEndpoint(url), false);
    for (const url of [
      "http://localhost:8000/agent",
      "http://127.0.0.1:8000/agent",
      "http://[::1]:8000/agent",
    ])
      assert.equal(isAgentEndpoint(url), true);
  });
  it("only persists metadata and rejects malformed storage", () => {
    const parsed = parseAgentConnection({ ...profile, token: "secret" });
    assert.deepEqual(parsed, profile);
    const raw = serializeAgentConnections([{ ...profile, ...{ token: "secret" } }]);
    assert.ok(!raw.includes("secret"));
    assert.deepEqual(parseAgentConnections(raw), [profile]);
    assert.deepEqual(parseAgentConnections("broken"), []);
    assert.deepEqual(
      parseAgentConnections(
        JSON.stringify([profile, profile, { ...profile, url: "http://evil.example/" }]),
      ),
      [profile],
    );
  });
  it("uses the official client with isolated thread identities and explicit auth", () => {
    const one = new LocalHttpAgent({
      url: profile.url,
      threadId: "one",
      headers: agentHeaders("token"),
    });
    const two = new LocalHttpAgent({ url: profile.url, threadId: "two", headers: agentHeaders() });
    assert.notEqual(one.threadId, two.threadId);
    assert.deepEqual(one.headers, { Authorization: "Bearer token" });
    assert.deepEqual(two.headers, {});
    assert.deepEqual(agentFetchOptions, { redirect: "error", credentials: "omit" });
  });
});
