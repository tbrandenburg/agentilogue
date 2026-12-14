import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { A2AAgentCard } from "@assistant-ui/react-a2a";
import { a2aCardUrl, selectA2AInterface, supportsA2ACard } from "@/lib/a2a-connection";
import {
  parseAgentConnection,
  parseAgentConnections,
  serializeAgentConnections,
} from "@/lib/agent-connection";

describe("A2A external connection", () => {
  const url = "http://127.0.0.1:9999";
  const entry = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Agent",
    protocol: "a2a",
    url,
    authType: "none",
  } as const;
  const card: A2AAgentCard = {
    name: "Agent",
    description: "",
    version: "1",
    supportedInterfaces: [{ url, protocolBinding: "HTTP+JSON", protocolVersion: "1.0" }],
    capabilities: { streaming: true },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    skills: [],
  };
  it("preserves old AG-UI profiles and accepts safe A2A path URLs", () => {
    assert.equal(
      parseAgentConnection({ ...entry, url: url + "/a2a/agents/foo/agent-card.json" })?.url,
      url + "/a2a/agents/foo/agent-card.json",
    );
    for (const bad of [
      "http://user:pw@127.0.0.1:9999/a",
      url + "/a?x=1",
      url + "/a#h",
      "ftp://example.com/a",
    ])
      assert.equal(parseAgentConnection({ ...entry, url: bad }), null, bad);
    const agui = {
      ...entry,
      id: "00000000-0000-4000-8000-000000000002",
      protocol: "ag-ui",
      url: url + "/agent",
    } as const;
    assert.deepEqual(parseAgentConnections(serializeAgentConnections([entry, agui])), [
      entry,
      agui,
    ]);
  });
  it("accepts remote same-origin interfaces only", () => {
    const remote = "https://agent.example.com";
    const at = (iface: string) => ({
      ...card,
      supportedInterfaces: [
        { url: iface, protocolBinding: "JSONRPC" as const, protocolVersion: "1.0" },
      ],
    });
    assert.deepEqual(selectA2AInterface(at(remote + "/a2a"), remote, false), {
      binding: "JSONRPC",
      url: remote + "/a2a",
    });
    assert.equal(selectA2AInterface(at("https://evil.example.com/a2a"), remote, false), null);
  });
  it("only accepts the explicitly configured compatible HTTP binding", () => {
    assert.equal(supportsA2ACard(card, url, false), true);
    for (const entry of [
      { url: "http://localhost:9000", protocolBinding: "HTTP+JSON", protocolVersion: "1.0" },
      { url, protocolBinding: "GRPC", protocolVersion: "1.0" },
      { url, protocolBinding: "JSONRPC", protocolVersion: "0.3" },
      { url: "http://127.0.0.1:1/x", protocolBinding: "JSONRPC", protocolVersion: "1.0" },
      { url, tenant: "t", protocolBinding: "JSONRPC", protocolVersion: "1.0" },
      { url, protocolBinding: "HTTP+JSON", protocolVersion: "0.3" },
    ])
      assert.equal(supportsA2ACard({ ...card, supportedInterfaces: [entry] }, url, false), false);
    assert.equal(
      supportsA2ACard(
        { ...card, capabilities: { extensions: [{ uri: "urn:required", required: true }] } },
        url,
        false,
      ),
      false,
    );
  });
  it("does not negotiate unsupported required authentication", () => {
    const protectedCard = {
      ...card,
      securityRequirements: [{ schemes: { auth: { list: [] } } }],
      securitySchemes: { auth: { httpAuthSecurityScheme: { scheme: "bearer" } } },
    };
    assert.equal(supportsA2ACard(protectedCard, url, false), false);
    assert.equal(supportsA2ACard(protectedCard, url, true), true);
  });
  it("selects interfaces deterministically and derives card URLs", () => {
    const rpc = { url: url + "/rpc/v1", protocolBinding: "JSONRPC", protocolVersion: "1.0" };
    const rest = { url, protocolBinding: "HTTP+JSON", protocolVersion: "1.0" };
    const pick = (supportedInterfaces: A2AAgentCard["supportedInterfaces"]) =>
      selectA2AInterface({ ...card, supportedInterfaces }, url + "/a2a/foo/agent-card.json", false);
    assert.deepEqual(pick([rpc]), { binding: "JSONRPC", url: url + "/rpc/v1" });
    assert.deepEqual(pick([rpc, rest]), { binding: "HTTP+JSON", url });
    assert.equal(pick([{ ...rpc, protocolBinding: "GRPC" }]), null);
    assert.equal(a2aCardUrl(url + "/"), url + "/.well-known/agent-card.json");
    assert.equal(a2aCardUrl(url + "/a2a/foo/agent-card.json"), url + "/a2a/foo/agent-card.json");
  });
});
