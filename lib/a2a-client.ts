import {
  A2AClient,
  type A2AAgentCard,
  type A2AMessage,
  type A2AStreamEvent,
  type A2ATask,
} from "@assistant-ui/react-a2a";
import { a2aCardUrl, type A2AInterface } from "./a2a-connection";
import { withArtifactText, withResultArtifacts } from "./a2a-artifact-text";
import { withToolCards, withoutForgedCards } from "./a2a-tool-calls";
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

  // The runtime picks streamMessage or sendMessage from the card, so JSON-RPC streams only when
  // the card advertises it.
  override async getAgentCard() {
    if (this.iface.binding === "HTTP+JSON") return this.card;
    return {
      ...this.card,
      capabilities: {
        ...this.card.capabilities,
        streaming: this.card.capabilities.streaming === true,
      },
    };
  }

  override streamMessage(...args: Parameters<A2AClient["streamMessage"]>) {
    if (this.iface.binding === "HTTP+JSON")
      return withToolCards(withArtifactText(super.streamMessage(...args)));
    return withToolCards(withArtifactText(requireTerminal(this.rpcStream(...args), args[3])));
  }

  private async *rpcStream(...args: Parameters<A2AClient["streamMessage"]>) {
    const [message, configuration, metadata, signal] = args;
    const headers = await this["getHeaders"](true, signal);
    const response = await fetch(this["baseUrl"], {
      ...this["fetchOptions"],
      method: "POST",
      headers: { ...headers, Accept: "text/event-stream", "Content-Type": "application/json" },
      body: rpcBody("SendStreamingMessage", sendParams(message, configuration, metadata)),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) await this["throwResponseError"](response);
    if (!response.headers.get("content-type")?.includes("text/event-stream")) {
      const body: unknown = await response
        .clone()
        .json()
        .catch(() => undefined);
      const error = isRecord(body) ? body.error : undefined;
      if (isRecord(error) && typeof error.message === "string")
        throw Object.assign(new Error(error.message), {
          code: typeof error.code === "number" ? error.code : undefined,
        });
    }
    return yield* this["parseSSE"](response);
  }

  override async sendMessage(
    ...args: Parameters<A2AClient["sendMessage"]>
  ): Promise<A2ATask | A2AMessage> {
    if (this.iface.binding === "HTTP+JSON")
      return withoutForgedCards(withResultArtifacts(await super.sendMessage(...args)));
    const [message, configuration, metadata, signal] = args;
    const result = await this.call(
      "SendMessage",
      sendParams(message, configuration, metadata),
      signal,
    );
    const value = isRecord(result) ? (result.task ?? result.message ?? result) : result;
    if (isTask(value)) return withoutForgedCards(withResultArtifacts(value));
    if (isMessage(value)) return withoutForgedCards(withResultArtifacts(value));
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
      body: rpcBody(method, params),
      ...(signal ? { signal } : {}),
    });
  }
}

const rpcBody = (method: string, params: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params });

const sendParams = (
  message: A2AMessage,
  configuration: Parameters<A2AClient["sendMessage"]>[1],
  metadata: Parameters<A2AClient["sendMessage"]>[2],
) => ({
  message: { ...message, role: `ROLE_${message.role.toUpperCase()}` },
  ...(configuration ? { configuration } : {}),
  ...(metadata ? { metadata } : {}),
});

const TERMINAL = new Set([
  "completed",
  "failed",
  "canceled",
  "rejected",
  "input_required",
  "auth_required",
]);

// An agent message ends the run only for a message-only reply; after a task or status event the
// task state decides.
const isTerminal = (event: A2AStreamEvent, tasked: boolean) =>
  (event.type === "message" && !tasked) ||
  (event.type === "task" && TERMINAL.has(event.task.status.state)) ||
  (event.type === "statusUpdate" && TERMINAL.has(event.event.status.state));

// The base client ends silently when the connection drops. Without a terminal event the run
// would look complete, so fail it; the prompt is never resent.
async function* requireTerminal<R>(
  source: AsyncGenerator<A2AStreamEvent, R>,
  signal: AbortSignal | undefined,
): AsyncGenerator<A2AStreamEvent, R> {
  let finished = false;
  let tasked = false;
  for (;;) {
    const next = await source.next();
    if (next.done) {
      if (!finished && !signal?.aborted) {
        const reason = typeof next.value === "string" ? ` (${next.value})` : "";
        throw new Error(
          `A2A stream disconnected before a terminal event (premature disconnect)${reason}.`,
        );
      }
      return next.value;
    }
    finished ||= isTerminal(next.value, tasked);
    tasked ||= next.value.type === "task" || next.value.type === "statusUpdate";
    yield next.value;
  }
}

const isTask = (value: unknown): value is A2ATask =>
  isRecord(value) && typeof value.id === "string" && isRecord(value.status);

const isMessage = (value: unknown): value is A2AMessage =>
  isRecord(value) && typeof value.messageId === "string" && Array.isArray(value.parts);
