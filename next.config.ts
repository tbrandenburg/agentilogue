import { withAui } from "@assistant-ui/next";
import type { NextConfig } from "next";

const allowedDevOrigins = (process.env.AGENTILOGUE_ALLOWED_DEV_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter((origin) => origin.length > 0);

// Experiment #143: *.spike.tsx / *.spike.ts files are only discovered when the flag is set at dev/build time.
const spikeRoutes = process.env.AGENTILOGUE_SPIKE_CODEX_MCP_APPS === "1";

const nextConfig: NextConfig = {
  allowedDevOrigins,
  ...(spikeRoutes ? { pageExtensions: ["tsx", "ts", "jsx", "js", "spike.tsx", "spike.ts"] } : {}),
};

export default withAui(nextConfig);
