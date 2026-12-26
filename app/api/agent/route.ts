import { createGetHandler, createPostHandler } from "@/lib/agent/http-handlers";
import { createOpenCodeProviderFromEnvironment } from "@/lib/agent/opencode/provider";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const provider = createOpenCodeProviderFromEnvironment();
const trustedExternalOrigin = process.env.AGENT_TRUSTED_APP_ORIGIN;

export const GET = createGetHandler(provider, trustedExternalOrigin);
export const POST = createPostHandler(provider, trustedExternalOrigin);
