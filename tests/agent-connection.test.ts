import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  agentFetchOptions,
  agentHeaders,
  isAgentEndpoint,
  agentUrl,
  bearerAllowed,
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
  it("accepts http(s) endpoints without URL credentials or query", () => {
    for (const url of [
      "ftp://example.com/agent",
      "http://example.com/agent",
      "https://user:pw@example.com/agent",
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
      "https://example.com/agent",
    ])
      assert.equal(isAgentEndpoint(url), true);
  });
  it("routes remote agents through the same-origin proxy and loopback directly", () => {
    const app = "http://localhost:3000";
    assert.equal(agentUrl("http://127.0.0.1:8000/agent", app), "http://127.0.0.1:8000/agent");
    const enc = (value: string) => Buffer.from(value).toString("base64url");
    for (const value of [
      "https://heym.run",
      "https://heym.run/",
      "https://heym.run/a2a/",
      "https://example.com:81/x",
    ])
      assert.equal(agentUrl(value, app), `${app}/api/agent-proxy/${enc(value)}`);
    assert.equal(/[/=+]/.test(agentUrl("https://h/ä?", app).slice(app.length + 17)), false);
  });
  it("allows bearer tokens only over https or loopback", () => {
    assert.equal(bearerAllowed("https://heym.run"), true);
    assert.equal(bearerAllowed("http://127.0.0.1:9"), true);
    assert.equal(bearerAllowed("http://example.com"), false);
    assert.equal(bearerAllowed("HTTPS://heym.run"), true);
    assert.equal(bearerAllowed("hTTp://example.com"), false);
    assert.equal(bearerAllowed("not a url"), false);
    assert.equal(isAgentEndpoint("https://example.com/a?"), false);
    assert.equal(isAgentEndpoint("https://example.com/a#"), false);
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
        JSON.stringify([profile, profile, { ...profile, url: "ftp://evil.example/" }]),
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
