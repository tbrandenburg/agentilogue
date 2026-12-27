import { chmod, copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { isTrustedLocalRequest } from "@/lib/agent/http-handlers";
import { spawnCodexAppServer } from "./client";
import { Denied, createMcpAppsGateway, type McpAppsGateway } from "./gateway";

export const SPIKE_FLAG = "AGENTILOGUE_SPIKE_CODEX_MCP_APPS";
export const AUTH_SOURCE = "AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE";
const MODEL = "AGENTILOGUE_SPIKE_CODEX_MODEL";
export const spikeEnabled = () => process.env[SPIKE_FLAG] === "1";

const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

const Start = z.object({ method: z.literal("spike/start") });
const Turn = z.object({ method: z.literal("spike/turn"), decision: z.enum(["accept", "decline"]) });
const TURN_PROMPT =
  "Call the show_counter tool from the fixture MCP server once, then reply with the word done.";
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
      const turn = Turn.safeParse(body);
      if (turn.success && !process.env[AUTH_SOURCE]) return json({ error: "not found" }, 404);
      const api = await gateway();
      if (Start.safeParse(body).success) return json(await api.start(FIXTURE_SERVER, FIXTURE_TOOL));
      if (turn.success) {
        return json(await api.runTurn(TURN_PROMPT, turn.data.decision, process.env[MODEL]));
      }
      if (End.safeParse(body).success) return json({ ended: true, ...(await api.end(token)) });
      return json(await api.handle(token, body));
    } catch (error) {
      if (error instanceof Denied) return json({ error: error.message }, error.status);
      return json({ error: "spike request failed" }, 502);
    }
  };

let shared: Promise<McpAppsGateway> | undefined;

// Disposable CODEX_HOME + workspace; Codex runs the fixture MCP server from this config.
// Without AUTH_SOURCE the fixed default dir is used (no credentials). With AUTH_SOURCE the caller must
// provide AGENTILOGUE_SPIKE_CODEX_DIR (a private temp dir it creates and deletes); the credential file is
// only copied into it, and the child runs with HOME set to that dir.
export const sharedGateway = () => {
  shared ??= (async () => {
    const auth = process.env[AUTH_SOURCE];
    const callerDir = process.env.AGENTILOGUE_SPIKE_CODEX_DIR;
    if (auth && !callerDir) throw new Error(`${AUTH_SOURCE} requires AGENTILOGUE_SPIKE_CODEX_DIR`);
    const root = callerDir ?? "/tmp/opencode/codex-mcp-apps-spike";
    const home = path.join(root, "home");
    const cwd = path.join(root, "workspace");
    await mkdir(home, { recursive: true, mode: 0o700 });
    await mkdir(cwd, { recursive: true });
    const fixture = path.join(process.cwd(), "lib/agent/codex-app-server-spike/fixture-server.ts");
    if (auth) {
      // opt-in real-model mode: copy only, never read, the credential file
      await copyFile(auth, path.join(home, "auth.json"));
      await chmod(path.join(home, "auth.json"), 0o600);
    }
    await writeFile(
      path.join(home, "config.toml"),
      `[mcp_servers.${FIXTURE_SERVER}]\ncommand = "node"\nargs = [${JSON.stringify(fixture)}]\n`,
    );
    const client = await spawnCodexAppServer({
      codexHome: home,
      ...(auth ? { homeDir: root } : {}),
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
