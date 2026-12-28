import { z } from "zod";

export const APP_MIME = "text/html;profile=mcp-app";
export const MAX_REQUEST_BYTES = 64 * 1024;
export const MAX_ARGUMENT_BYTES = 16 * 1024;
export const MAX_RESPONSE_BYTES = 1024 * 1024;

export class Denied extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 409 | 413 | 429 | 502,
  ) {
    super(message);
  }
}

const UiMeta = z.object({
  resourceUri: z.string().optional(),
  visibility: z.array(z.enum(["model", "app"])).optional(),
});
export const StatusList = z.object({
  data: z.array(
    z.object({
      name: z.string(),
      tools: z.record(
        z.string(),
        z.object({
          name: z.string(),
          _meta: z.object({ ui: UiMeta.optional() }).nullish(),
        }),
      ),
    }),
  ),
});
export const TurnStarted = z.object({ turn: z.object({ id: z.string() }) });
export const ThreadStarted = z.object({ thread: z.object({ id: z.string() }) });
export const ToolResult = z.object({
  content: z.array(z.unknown()),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});
export const ReadResult = z.object({
  contents: z.array(
    z.object({
      uri: z.string(),
      mimeType: z.string().nullish(),
      text: z.string().optional(),
      _meta: z.object({ ui: z.record(z.string(), z.unknown()).optional() }).nullish(),
    }),
  ),
});

// Strict: injected fields such as threadId or originCallId are rejected, never forwarded.
export const HostRequest = z.discriminatedUnion("method", [
  z.strictObject({
    method: z.literal("mcp-apps/read-resource"),
    params: z.strictObject({ uri: z.string(), serverId: z.string() }),
  }),
  z.strictObject({
    method: z.literal("resources/read"),
    params: z.strictObject({ uri: z.string(), serverId: z.string() }),
  }),
  z.strictObject({
    method: z.literal("tools/call"),
    params: z.strictObject({
      name: z.string(),
      serverId: z.string(),
      arguments: z.record(z.string(), z.unknown()).optional(),
    }),
  }),
]);

const CSP_KEYS = new Set(["connectDomains", "resourceDomains", "frameDomains", "baseUriDomains"]);
const ORIGIN = /^https:\/\/[A-Za-z0-9.*-]+(:\d+)?$/;

// CSP: only known keys with plain https origins reach the frame (no quotes, schemes, wildcards-only
// hosts or directive injection). Permissions (camera, microphone, ...) are never granted.
export const sanitizeUiMeta = (ui: Record<string, unknown>) => {
  const csp = ui.csp ?? undefined;
  if (csp !== undefined) {
    const valid =
      typeof csp === "object" &&
      csp !== null &&
      Object.entries(csp).every(
        ([key, value]) =>
          CSP_KEYS.has(key) &&
          Array.isArray(value) &&
          value.every(
            (item) => typeof item === "string" && ORIGIN.test(item) && item !== "https://*",
          ),
      );
    if (!valid) throw new Denied("invalid resource CSP", 403);
  }
  return { csp, prefersBorder: ui.prefersBorder === true };
};

export const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? "");

export const capped = <T>(value: T, max: number): T => {
  if (jsonBytes(value) > max) throw new Denied("response too large", 502);
  return value;
};
