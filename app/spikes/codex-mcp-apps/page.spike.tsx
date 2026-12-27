import { notFound } from "next/navigation";
import { spikeEnabled } from "@/lib/agent/codex-app-server-spike/http";
import { Demo } from "./demo";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<{ mode?: string }> }) {
  if (!spikeEnabled()) notFound();
  return <Demo fixture={(await searchParams).mode !== "turn"} />;
}
