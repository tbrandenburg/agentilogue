import { withAui } from "@assistant-ui/next";
import type { NextConfig } from "next";

const allowedDevOrigins = (process.env.AGENTILOGUE_ALLOWED_DEV_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter((origin) => origin.length > 0);

const nextConfig: NextConfig = {
  allowedDevOrigins,
};

export default withAui(nextConfig);
