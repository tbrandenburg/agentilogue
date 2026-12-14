import {
  A2AClient,
  type A2AAgentCard,
  type A2AMessage,
  type A2ATask,
} from "@assistant-ui/react-a2a";
import { a2aCardUrl, type A2AInterface } from "./a2a-connection";
import { withArtifactText, withResultArtifacts } from "./a2a-artifact-text";
import { agentFetchOptions, agentHeaders, agentUrl } from "./agent-connection";

type Fetcher = (path: string, init: RequestInit) => Promise<unknown>;

// The maintained client's private fetchJSON already sends auth headers, unwraps JSON-RPC
// envelopes and normalizes ProtoJSON keys and enums; reuse it instead of re-implementing that.
const fetcher = (client: A2AClient): Fetcher => client["fetchJSON"].bind(client);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export async function fetchA2ACard(
  url: string,
  token: string | undefined,
  signal: AbortSignal,
): Promise<A2AAgentCard> {
  const card = new URL(a2aCardUrl(url));
  const wellKnown = card.pathname === "/.well-known/agent-card.json";
  const discovery = new A2AClient({
    baseUrl: agentUrl(wellKnown ? card.origin : card.href),
    headers: agentHeaders(token),
    fetchOptions: agentFetchOptions,
  });
  if (wellKnown) return discovery.getAgentCard(signal);
  const raw = await fetcher(discovery)("", { signal });
  if (!isRecord(raw) || typeof raw.name !== "string" || !Array.isArray(raw.supportedInterfaces))
    throw new Error("Invalid A2A agent card response");
  return {
    description: "",
    version: "",
    defaultInputModes: [],
    defaultOutputModes: [],
    skills: [],
    ...raw,
    name: raw.name,
    supportedInterfaces: raw.supportedInterfaces,
    capabilities: isRecord(raw.capabilities) ? raw.capabilities : {},
  };
}

export class A2AInterfaceClient extends A2AClient {
  private readonly rpc: Fetcher;
  constructor(
    private readonly iface: A2AInterface,
    private readonly card: A2AAgentCard,
    token: string | undefined,
  ) {
    super({
      baseUrl: agentUrl(iface.url),
      headers: agentHeaders(token),
      fetchOptions: agentFetchOptions,
    });
    this.rpc = fetcher(this);
  }

  // The runtime reads the card through the client; JSON-RPC SSE is unsupported, so it must not
  // see streaming for that binding.
  override async getAgentCard() {
    if (this.iface.binding === "HTTP+JSON") return this.card;
    return { ...this.card, capabilities: { ...this.card.capabilities, streaming: false } };
  }

  override streamMessage(...args: Parameters<A2AClient["streamMessage"]>) {
    return withArtifactText(super.streamMessage(...args));
  }

  override async sendMessage(
    ...args: Parameters<A2AClient["sendMessage"]>
  ): Promise<A2ATask | A2AMessage> {
    if (this.iface.binding === "HTTP+JSON")
      return withResultArtifacts(await super.sendMessage(...args));
    const [message, configuration, metadata, signal] = args;
    const result = await this.call(
      "SendMessage",
      {
        message: { ...message, role: `ROLE_${message.role.toUpperCase()}` },
        ...(configuration ? { configuration } : {}),
        ...(metadata ? { metadata } : {}),
      },
      signal,
    );
    const value = isRecord(result) ? (result.task ?? result.message ?? result) : result;
    if (isTask(value)) return withResultArtifacts(value);
    if (isMessage(value)) return withResultArtifacts(value);
    throw new Error("Invalid A2A SendMessage response: expected a task or message.");
  }

  override async cancelTask(...args: Parameters<A2AClient["cancelTask"]>) {
    if (this.iface.binding === "HTTP+JSON") return super.cancelTask(...args);
    const [id, metadata, signal] = args;
    const result = await this.call("CancelTask", { id, ...(metadata ? { metadata } : {}) }, signal);
    if (isTask(result)) return result;
    throw new Error("Invalid A2A CancelTask response: expected a task.");
  }

  private call(method: string, params: unknown, signal?: AbortSignal) {
    return this.rpc("", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params }),
      ...(signal ? { signal } : {}),
    });
  }
}

const isTask = (value: unknown): value is A2ATask =>
  isRecord(value) && typeof value.id === "string" && isRecord(value.status);

const isMessage = (value: unknown): value is A2AMessage =>
  isRecord(value) && typeof value.messageId === "string" && Array.isArray(value.parts);
