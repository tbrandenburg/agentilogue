import { A2A_PROTOCOL_VERSION, type A2AAgentCard } from "@assistant-ui/react-a2a";
import { isA2ABaseUrl } from "./agent-connection";

export function supportsA2ACard(card: A2AAgentCard, baseUrl: string, hasToken: boolean) {
  if (!isA2ABaseUrl(baseUrl)) return false;
  const origin = new URL(baseUrl).origin;
  if (
    !card.supportedInterfaces.some(
      (entry) =>
        entry.protocolVersion === A2A_PROTOCOL_VERSION &&
        entry.protocolBinding === "HTTP+JSON" &&
        !entry.tenant &&
        isA2ABaseUrl(entry.url) &&
        new URL(entry.url).origin === origin,
    )
  )
    return false;
  if (card.capabilities.extensions?.some((extension) => extension.required)) return false;
  const requirements = card.securityRequirements ?? [];
  if (!requirements.length) return true;
  return requirements.some((requirement) => {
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
}
