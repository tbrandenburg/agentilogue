import { createSpikeHandler, sharedGateway } from "@/lib/agent/codex-app-server-spike/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = createSpikeHandler(sharedGateway);
