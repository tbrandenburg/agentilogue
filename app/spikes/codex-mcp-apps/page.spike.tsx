import { notFound } from "next/navigation";
import {
  realTurnEnabled,
  selectedCodexProfile,
  spikeEnabled,
} from "@/lib/agent/codex-app-server-spike/http";
import { Demo } from "./demo";

export const dynamic = "force-dynamic";
export const metadata = { title: "Codex Native — Preview" };

export default async function Page({ searchParams }: { searchParams: Promise<{ mode?: string }> }) {
  if (!spikeEnabled()) notFound();
  return (
    <Demo
      fixture={!selectedCodexProfile() && (await searchParams).mode !== "turn"}
      canSend={realTurnEnabled()}
    />
  );
}
