import { createAgentProxyHandler } from "@/lib/agent-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const handler = createAgentProxyHandler();

export const GET = handler;
export const POST = handler;
export const DELETE = handler;
