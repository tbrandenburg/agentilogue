import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type RpcClient = {
  request: (method: string, params: unknown) => Promise<unknown>;
  close: () => void;
  /** Methods of server-initiated requests (e.g. approvals) that were answered with an error. */
  rejectedServerRequests: string[];
};

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };

const parseLine = (line: string): unknown => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export type CodexAppServerOptions = {
  executable?: string;
  codexHome: string;
  timeoutMs?: number;
  onExit?: () => void;
};

const ENV_ALLOWLIST = ["PATH", "HOME", "LANG", "TMPDIR"] as const;
const minimalEnv = (codexHome: string): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    ENV_ALLOWLIST.flatMap((key) => {
      const value = process.env[key];
      return value === undefined ? [] : [[key, value]];
    }),
  ),
  CODEX_HOME: codexHome,
  NODE_ENV: process.env.NODE_ENV,
});

// Minimal newline-delimited JSON-RPC over `codex app-server` stdio. Not an MCP client.
export const spawnCodexAppServer = async (options: CodexAppServerOptions): Promise<RpcClient> => {
  const child = spawn(options.executable ?? "codex", ["app-server"], {
    env: minimalEnv(options.codexHome),
    stdio: ["pipe", "pipe", "ignore"],
  });
  const rejectedServerRequests: string[] = [];
  const pending = new Map<number, Pending>();
  let next = 0;
  let closed = false;
  const failAll = (reason: string) => {
    closed = true;
    for (const entry of pending.values()) entry.reject(new Error(reason));
    pending.clear();
  };
  child.on("error", (error) => failAll(`app-server failed: ${error.message}`));
  child.on("exit", () => {
    failAll("app-server disconnected; outcome unknown");
    options.onExit?.();
  });
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = parseLine(line);
    if (!isRecord(message)) return;
    if (message.id !== undefined && typeof message.method === "string") {
      rejectedServerRequests.push(message.method);
      const reply = {
        id: message.id,
        error: { code: -32601, message: "client does not handle requests" },
      };
      child.stdin.write(`${JSON.stringify(reply)}\n`);
      return;
    }
    if (typeof message.id !== "number") return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (isRecord(message.error)) entry.reject(new Error(String(message.error.message)));
    else entry.resolve(message.result);
  });
  const request: RpcClient["request"] = (method, params) =>
    new Promise((resolve, reject) => {
      if (closed) return reject(new Error("app-server disconnected; outcome unknown"));
      const id = ++next;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out; outcome unknown (App Server has no cancel for it)`));
      }, options.timeoutMs ?? 15_000);
      pending.set(id, {
        resolve: (value) => (clearTimeout(timer), resolve(value)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  await request("initialize", {
    clientInfo: { name: "agentilogue-spike", version: "0" },
    capabilities: null,
  });
  child.stdin.write(`${JSON.stringify({ method: "initialized" })}\n`);
  return { request, rejectedServerRequests, close: () => (child.kill(), failAll("closed")) };
};
