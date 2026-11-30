import { z } from "zod";

export function isLocalAgentOrigin(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

export function isAgentEndpoint(value: string) {
  if (!isLocalAgentOrigin(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && !url.hash && !url.search;
}

export function isA2ABaseUrl(value: string) {
  return isAgentEndpoint(value) && new URL(value).pathname === "/";
}

export const protocolLabel = (protocol: "ag-ui" | "a2a") => (protocol === "a2a" ? "A2A" : "AG-UI");

const connectionSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(80),
    protocol: z.enum(["ag-ui", "a2a"]),
    url: z.string().trim().max(2048).refine(isAgentEndpoint),
    authType: z.enum(["none", "bearer"]),
  })
  .refine((value) => value.protocol !== "a2a" || isA2ABaseUrl(value.url));

export type AgentConnection = z.infer<typeof connectionSchema>;

export function parseAgentConnection(value: unknown): AgentConnection | null {
  const result = connectionSchema.safeParse(value);
  return result.success ? result.data : null;
}

export function parseAgentConnections(raw: string | null): AgentConnection[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(value)) return [];
    const connections = value.flatMap((entry) => {
      const connection = parseAgentConnection(entry);
      return connection ? [connection] : [];
    });
    return [...new Map(connections.map((connection) => [connection.id, connection])).values()];
  } catch {
    return [];
  }
}

export function serializeAgentConnections(connections: readonly AgentConnection[]) {
  return JSON.stringify(
    connections.flatMap((entry) => {
      const connection = parseAgentConnection(entry);
      return connection ? [connection] : [];
    }),
  );
}

export const agentHeaders = (token?: string): Record<string, string> =>
  token ? { Authorization: `Bearer ${token}` } : {};

export const agentFetchOptions = { redirect: "error", credentials: "omit" } as const;
