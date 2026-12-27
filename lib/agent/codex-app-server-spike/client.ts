import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type RpcClient = {
  request: (method: string, params: unknown) => Promise<unknown>;
  close: () => void;
  /** Child pid; the app-server stays in the caller's process group so a group stop reaches it. */
  pid: number | undefined;
  /** Methods of server-initiated requests (e.g. approvals) that were answered with an error. */
  rejectedServerRequests: string[];
  /** Observe notifications; returns unsubscribe. */
  subscribe: (listener: (method: string, params: unknown) => void) => () => void;
  /** Answer server-initiated requests (e.g. approvals); unset or throwing => JSON-RPC error. */
  setServerRequestHandler: (handler: ServerRequestHandler | undefined) => void;
};

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

const parseLine = (line: string): unknown => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export type ServerRequestHandler = (method: string, params: unknown) => unknown | Promise<unknown>;

export type CodexAppServerOptions = {
  executable?: string;
  codexHome: string;
  timeoutMs?: number;
  onExit?: () => void;
  /** Override HOME for the child (keeps it out of the real user profile). */
  homeDir?: string;
};

export const ENV_ALLOWLIST = ["PATH", "HOME", "LANG", "TMPDIR"] as const;
export const minimalEnv = (codexHome: string, homeDir?: string): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    ENV_ALLOWLIST.flatMap((key) => {
      const value = process.env[key];
      return value === undefined ? [] : [[key, value]];
    }),
  ),
  ...(homeDir ? { HOME: homeDir } : {}),
  CODEX_HOME: codexHome,
  NODE_ENV: process.env.NODE_ENV,
});

// Minimal newline-delimited JSON-RPC over `codex app-server` stdio. Not an MCP client.
export const spawnCodexAppServer = async (options: CodexAppServerOptions): Promise<RpcClient> => {
  const child = spawn(options.executable ?? "codex", ["app-server"], {
    env: minimalEnv(options.codexHome, options.homeDir),
    stdio: ["pipe", "pipe", "ignore"],
  });
  const rejectedServerRequests: string[] = [];
  const listeners = new Set<(method: string, params: unknown) => void>();
  let serverHandler: ServerRequestHandler | undefined;
  const pending = new Map<number, Pending>();
  let next = 0;
  let closed = false;
  const failAll = (reason: string) => {
    if (!closed) for (const listener of listeners) listener("app-server/disconnected", {});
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
      const { id, method } = message;
      const reply = (body: object) => child.stdin.write(`${JSON.stringify({ id, ...body })}\n`);
      void new Promise((resolve) => {
        if (!serverHandler) throw new Error("client does not handle requests");
        resolve(serverHandler(method, message.params));
      }).then(
        (result) => reply({ result }),
        (error: unknown) => {
          rejectedServerRequests.push(method);
          reply({
            error: {
              code: -32601,
              message: error instanceof Error ? error.message : "rejected",
            },
          });
        },
      );
      return;
    }
    if (typeof message.method === "string" && message.id === undefined) {
      for (const listener of listeners) listener(message.method, message.params);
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
  return {
    request,
    pid: child.pid,
    rejectedServerRequests,
    subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    setServerRequestHandler: (handler) => {
      serverHandler = handler;
    },
    close: () => (child.kill(), failAll("closed")),
  };
};
