import { withAui } from "@assistant-ui/next";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["**.ngrok-free.dev", "**.ngrok.io", "**.ngrok.app", "**.org"],
};

export default withAui(nextConfig);
