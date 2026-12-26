import { randomUUID } from "node:crypto";
import { Assistant } from "./assistant";
import { getCodexConfig } from "@/lib/agent/codex/config";

export const dynamic = "force-dynamic";

export default function Home() {
  const hasOpenAIKey = Boolean(process.env.OPENAI_API_KEY);
  const codex = getCodexConfig();
  const hasOpenCodeApi =
    process.env.OPENCODE_ACP_ENABLED === "1" &&
    process.env.AGENT_TRUSTED_LOCAL === "1" &&
    Boolean(process.env.OPENCODE_ACP_CWD?.startsWith("/"));
  const projectName = process.cwd().split(/[\\/]/).filter(Boolean).at(-1) ?? "project";
  const openCodeProjectName =
    process.env.OPENCODE_ACP_CWD?.split(/[\\/]/).filter(Boolean).at(-1) ?? "project";
  return (
    <Assistant
      hasOpenAIKey={hasOpenAIKey}
      hasOpenCodeApi={hasOpenCodeApi}
      hasCodexApi={Boolean(codex)}
      codexProjectName={codex?.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? "project"}
      initialConversationId={randomUUID()}
      openCodeProjectName={openCodeProjectName}
      projectName={projectName}
    />
  );
}
