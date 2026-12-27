import { notFound } from "next/navigation";
import { spikeEnabled } from "@/lib/agent/codex-app-server-spike/http";
import { Demo } from "./demo";

export const dynamic = "force-dynamic";

export default function Page() {
  if (!spikeEnabled()) notFound();
  return <Demo />;
}
