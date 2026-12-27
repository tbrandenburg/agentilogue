import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { isTrustedLocalRequest } from "@/lib/agent/http-handlers";
import { spawnCodexAppServer } from "./client";
import { Denied, createMcpAppsGateway, type McpAppsGateway } from "./gateway";

export const SPIKE_FLAG = "AGENTILOGUE_SPIKE_CODEX_MCP_APPS";
export const spikeEnabled = () => process.env[SPIKE_FLAG] === "1";

const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

const Start = z.object({ method: z.literal("spike/start") });
const End = z.object({ method: z.literal("spike/end") });
const FIXTURE_SERVER = "fixture";
const FIXTURE_TOOL = "show_counter";

export const createSpikeHandler =
  (gateway: () => Promise<McpAppsGateway>, enabled: () => boolean = spikeEnabled) =>
  async (request: Request): Promise<Response> => {
    if (!enabled()) return json({ error: "not found" }, 404);
    if (!isTrustedLocalRequest(request, true)) return json({ error: "forbidden" }, 403);
    const token = request.headers.get("x-spike-session");
    try {
      const body: unknown = await request.json();
      const api = await gateway();
      if (Start.safeParse(body).success) return json(await api.start(FIXTURE_SERVER, FIXTURE_TOOL));
      if (End.safeParse(body).success) return json({ ended: true, ...(await api.end(token)) });
      return json(await api.handle(token, body));
    } catch (error) {
      if (error instanceof Denied) return json({ error: error.message }, error.status);
      return json({ error: "spike request failed" }, 502);
    }
  };

let shared: Promise<McpAppsGateway> | undefined;

// Disposable CODEX_HOME + workspace; Codex runs the fixture MCP server from this config.
export const sharedGateway = () => {
  shared ??= (async () => {
    const root = process.env.AGENTILOGUE_SPIKE_CODEX_DIR ?? "/tmp/opencode/codex-mcp-apps-spike";
    const home = path.join(root, "home");
    const cwd = path.join(root, "workspace");
    await mkdir(home, { recursive: true });
    await mkdir(cwd, { recursive: true });
    const fixture = path.join(process.cwd(), "lib/agent/codex-app-server-spike/fixture-server.ts");
    await writeFile(
      path.join(home, "config.toml"),
      `[mcp_servers.${FIXTURE_SERVER}]\ncommand = "node"\nargs = [${JSON.stringify(fixture)}]\n`,
    );
    const client = await spawnCodexAppServer({
      codexHome: home,
      onExit: () => {
        shared = undefined;
      },
    });
    return createMcpAppsGateway(client, cwd);
  })();
  shared.catch(() => {
    shared = undefined;
  });
  return shared;
};
