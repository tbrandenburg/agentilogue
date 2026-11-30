import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { A2AAgentCard } from "@assistant-ui/react-a2a";
import { supportsA2ACard } from "@/lib/a2a-connection";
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
  it("preserves old AG-UI profiles and requires an origin for A2A", () => {
    assert.equal(parseAgentConnection({ ...entry, url: url + "/agent" }), null);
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
  it("only accepts the explicitly configured compatible HTTP binding", () => {
    assert.equal(supportsA2ACard(card, url, false), true);
    for (const entry of [
      { url: "http://localhost:9000", protocolBinding: "HTTP+JSON", protocolVersion: "1.0" },
      { url, protocolBinding: "JSONRPC", protocolVersion: "1.0" },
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
});
