export type RunTargetId =
  | "openai:vercel-ai"
  | "opencode:cli"
  | "codex:cli"
  | "codex:native"
  | "ag-ui:http"
  | "a2a:http";

export type RunTargetDefinition = {
  id: RunTargetId;
  label: string;
};

export const runTargets: readonly RunTargetDefinition[] = [
  { id: "openai:vercel-ai", label: "AI SDK · OpenAI" },
  { id: "opencode:cli", label: "opencode (ACP)" },
  { id: "codex:cli", label: "codex (ACP)" },
  { id: "codex:native", label: "Codex Native · Preview" },
];
