import { A2A_PROTOCOL_VERSION, type A2AAgentCard } from "@assistant-ui/react-a2a";
import { isAgentEndpoint } from "./agent-connection";

export type A2AInterface = { binding: "HTTP+JSON" | "JSONRPC"; url: string };

// Bare origins use well-known discovery; a URL with a path is the Agent Card itself.
export function a2aCardUrl(value: string) {
  const url = new URL(value);
  return url.pathname === "/" ? `${url.origin}/.well-known/agent-card.json` : url.href;
}

// Deterministic choice: HTTP+JSON (streaming capable) first, else JSONRPC. The endpoint must be a
// tenant-less loopback URL on the configured origin; its path is free.
export function selectA2AInterface(
  card: A2AAgentCard,
  baseUrl: string,
  hasToken: boolean,
): A2AInterface | null {
  if (!isAgentEndpoint(baseUrl)) return null;
  const origin = new URL(baseUrl).origin;
  const usable = (binding: A2AInterface["binding"]) =>
    card.supportedInterfaces.find(
      (entry) =>
        entry.protocolVersion === A2A_PROTOCOL_VERSION &&
        entry.protocolBinding === binding &&
        !entry.tenant &&
        isAgentEndpoint(entry.url) &&
        new URL(entry.url).origin === origin,
    );
  const found = usable("HTTP+JSON") ?? usable("JSONRPC");
  if (!found) return null;
  const binding = found.protocolBinding === "JSONRPC" ? "JSONRPC" : "HTTP+JSON";
  if (card.capabilities.extensions?.some((extension) => extension.required)) return null;
  const requirements = card.securityRequirements ?? [];
  if (!requirements.length) return { binding, url: found.url };
  const authorized = requirements.some((requirement) => {
    const schemes = Object.entries(requirement.schemes ?? {});
    return (
      schemes.length === 0 ||
      (hasToken &&
        schemes.every(
          ([key, scopes]) =>
            card.securitySchemes?.[key]?.httpAuthSecurityScheme?.scheme?.toLowerCase() ===
              "bearer" && !scopes?.list?.length,
        ))
    );
  });
  return authorized ? { binding, url: found.url } : null;
}

export const supportsA2ACard = (card: A2AAgentCard, baseUrl: string, hasToken: boolean) =>
  selectA2AInterface(card, baseUrl, hasToken) !== null;
