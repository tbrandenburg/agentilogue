import { statSync } from "node:fs";
import { lstat, mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { isTrustedLocalRequest } from "@/lib/agent/http-handlers";
import { spawnCodexAppServer } from "./client";
import { Denied, createMcpAppsGateway, type McpAppsGateway } from "./gateway";
import { HostRequest, MAX_REQUEST_BYTES } from "./policy";

export const SPIKE_FLAG = "AGENTILOGUE_SPIKE_CODEX_MCP_APPS";
export const REAL_TURN = "AGENTILOGUE_SPIKE_CODEX_REAL_TURN";
const MODEL = "AGENTILOGUE_SPIKE_CODEX_MODEL";
export const selectedCodexProfile = () => process.env.AGENTILOGUE_SPIKE_CODEX_PROFILE || undefined;
export const realTurnEnabled = () => process.env[REAL_TURN] === "1";
export const spikeEnabled = () => process.env[SPIKE_FLAG] === "1";

// The existing HTTPS origin policy is not authentication. A separate operator assertion is
// required before exposing a real profile through a protected single-user reverse proxy.
export const trustedNativeOrigin = () =>
  process.env.AGENTILOGUE_SPIKE_CODEX_TRUSTED_PROXY === "1" &&
  process.env.AGENT_TRUSTED_LOCAL === "1" &&
  realTurnEnabled() &&
  selectedCodexProfile()
    ? process.env.AGENT_TRUSTED_APP_ORIGIN
    : undefined;

export function nativePreviewAvailable(headers: Pick<Headers, "get">) {
  const profile = selectedCodexProfile();
  if (!spikeEnabled() || !realTurnEnabled() || !profile || !path.isAbsolute(profile)) return false;
  try {
    if (!statSync(profile).isDirectory()) return false;
    const host = headers.get("host") ?? "";
    const forwardedHost = headers.get("x-forwarded-host") ?? host;
    const proto = headers.get("x-forwarded-proto") ?? "http";
    const loopback = /^localhost(?::\d+)?$|^127\.0\.0\.1(?::\d+)?$/i;
    if (loopback.test(host) && loopback.test(forwardedHost) && proto === "http") return true;
    const origin = trustedNativeOrigin();
    if (!origin) return false;
    const configured = new URL(origin);
    return (
      configured.protocol === "https:" &&
      configured.origin === origin &&
      !configured.username &&
      !configured.password &&
      forwardedHost.toLowerCase() === configured.host.toLowerCase() &&
      (host.toLowerCase() === configured.host.toLowerCase() || loopback.test(host)) &&
      proto === "https"
    );
  } catch {
    return false;
  }
}

const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

const Start = z.object({ method: z.literal("spike/start") });
const Turn = z.object({
  method: z.literal("spike/turn"),
  prompt: z.string().min(1).max(2000),
});
const Continue = z.strictObject({
  method: z.literal("spike/continue"),
  prompt: z.string().min(1).max(2000),
  expectedSeq: z.number().int().min(1),
});
const Poll = z.object({ method: z.literal("session/poll") });
const Interrupt = z.object({ method: z.literal("session/interrupt") });
const Resolve = z.object({
  method: z.literal("approval/resolve"),
  id: z.string(),
  decision: z.enum(["accept", "decline"]),
});
const End = z.object({ method: z.literal("spike/end") });
const FIXTURE_SERVER = "fixture";
const FIXTURE_TOOL = "show_counter";

const originOf = (request: Request) => {
  try {
    return new URL(request.headers.get("origin") ?? request.headers.get("referer") ?? "").origin;
  } catch {
    throw new Denied("forbidden", 403);
  }
};

const readBody = async (request: Request): Promise<unknown> => {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_REQUEST_BYTES) throw new Denied("request too large", 413);
  // Content-Length may be absent or wrong: count actual bytes and stop reading at the cap.
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = request.body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
    total += part.value.byteLength;
    if (total > MAX_REQUEST_BYTES) {
      await reader?.cancel();
      throw new Denied("request too large", 413);
    }
    chunks.push(part.value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Denied("invalid json", 400);
  }
};

// The browser identity is the (token, origin) pair: the origin guard is the existing
// isTrustedLocalRequest (trusted-local only, no caller authentication), and a session only answers
// the origin that created it.
export const createSpikeHandler =
  (gateway: () => Promise<McpAppsGateway>, enabled: () => boolean = spikeEnabled) =>
  async (request: Request): Promise<Response> => {
    if (!enabled()) return json({ error: "not found" }, 404);
    if (!isTrustedLocalRequest(request, true, trustedNativeOrigin()))
      return json({ error: "forbidden" }, 403);
    const token = request.headers.get("x-spike-session");
    try {
      const owner = originOf(request);
      const body = await readBody(request);
      const turn = Turn.safeParse(body);
      const next = Continue.safeParse(body);
      if ((turn.success || next.success) && !realTurnEnabled())
        return json({ error: "not found" }, 404);
      if (
        ![Start, Turn, Continue, Poll, Interrupt, Resolve, End, HostRequest].some(
          (s) => s.safeParse(body).success,
        )
      )
        throw new Denied("unsupported method", 400);
      if (Start.safeParse(body).success && selectedCodexProfile())
        return json({ error: "fixture unavailable with an existing Codex profile" }, 404);
      const api = await gateway();
      if (Start.safeParse(body).success)
        return json(await api.start(owner, FIXTURE_SERVER, FIXTURE_TOOL));
      if (turn.success)
        return json(await api.beginTurn(owner, turn.data.prompt, process.env[MODEL]));
      if (next.success)
        return json(
          api.continueTurn(
            token,
            owner,
            next.data.prompt,
            next.data.expectedSeq,
            process.env[MODEL],
          ),
        );
      if (Poll.safeParse(body).success) return json(api.poll(token, owner));
      const resolve = Resolve.safeParse(body);
      if (resolve.success) {
        api.resolve(token, owner, resolve.data.id, resolve.data.decision);
        return json({ resolved: true });
      }
      if (Interrupt.safeParse(body).success) {
        await api.interrupt(token, owner);
        return json({ interrupted: true });
      }
      if (End.safeParse(body).success)
        return json({ ended: true, ...(await api.end(token, owner)) });
      return json(await api.handle(token, owner, body));
    } catch (error) {
      if (error instanceof Denied) return json({ error: error.message }, error.status);
      return json({ error: "spike request failed" }, 502);
    }
  };

let shared: Promise<McpAppsGateway> | undefined;

// Only an explicitly selected caller-owned directory may supply its own config.
export async function prepareCodexDirectory(root: string, preserveConfig: boolean) {
  const home = path.join(root, "home");
  const cwd = path.join(root, "workspace");
  await mkdir(home, { recursive: true, mode: 0o700 });
  await mkdir(cwd, { recursive: true });
  const config = path.join(home, "config.toml");
  const fixture = path.join(process.cwd(), "lib/agent/codex-app-server-spike/fixture-server.ts");
  const contents = `[mcp_servers.${FIXTURE_SERVER}]\ncommand = "node"\nargs = [${JSON.stringify(fixture)}]\n`;
  try {
    await writeFile(config, contents, { flag: preserveConfig ? "wx" : "w", mode: 0o600 });
  } catch (error) {
    if (
      !preserveConfig ||
      (error as NodeJS.ErrnoException).code !== "EEXIST" ||
      !(await lstat(config)).isFile()
    )
      throw error;
  }
  return { home, cwd };
}

// A deliberately selected existing profile is passed to Codex, never copied or written by Agentilogue.
export async function resolveCodexDirectory(real: boolean, callerDir?: string, profile?: string) {
  if (profile) {
    if (!real || callerDir)
      throw new Error("existing Codex profile requires real turns and no test directory");
    if (!path.isAbsolute(profile) || !(await stat(profile)).isDirectory())
      throw new Error("existing Codex profile must be an absolute directory");
    return {
      home: profile,
      cwd: "/tmp/opencode/codex-mcp-apps-spike/workspace",
      homeDir: undefined,
    };
  }
  if (real && !callerDir)
    throw new Error(`${REAL_TURN} requires a selected profile or test directory`);
  const root = callerDir ?? "/tmp/opencode/codex-mcp-apps-spike";
  return { ...(await prepareCodexDirectory(root, !!callerDir)), homeDir: callerDir };
}

export const sharedGateway = () => {
  shared ??= (async () => {
    const real = realTurnEnabled();
    const callerDir = process.env.AGENTILOGUE_SPIKE_CODEX_DIR;
    const { home, cwd, homeDir } = await resolveCodexDirectory(
      real,
      callerDir,
      selectedCodexProfile(),
    );
    await mkdir(cwd, { recursive: true });
    const client = await spawnCodexAppServer({
      codexHome: home,
      ...(homeDir ? { homeDir } : {}),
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
