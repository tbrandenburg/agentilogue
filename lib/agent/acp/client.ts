import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { SessionConfigOptionSchema } from "../contracts/run";
import type { SessionConfigOption } from "../contracts/run";

export interface AcpCallbacks {
  readonly onUpdate: (update: acp.SessionUpdate) => void;
  readonly onPermission: (
    params: acp.RequestPermissionRequest,
  ) => Promise<acp.RequestPermissionResponse>;
  readonly onSession: (
    sessionId: string,
    cancel: () => Promise<void>,
    configOptions?: readonly SessionConfigOption[],
  ) => void;
}

export interface AcpPromptConfig {
  readonly cwd: string;
  readonly executable: string;
  readonly args: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
  readonly authenticate?: boolean;
  readonly processGroup?: boolean;
  readonly providerSessionId?: string;
  readonly configOptions?: Readonly<Record<string, string | boolean>>;
}

export class AcpConfigurationError extends Error {
  constructor() {
    super("ACP session configuration was not accepted");
  }
}

function toSessionConfigOptions(
  options: readonly acp.SessionConfigOption[],
): SessionConfigOption[] {
  return options.map((option) => {
    const common = {
      id: option.id,
      name: option.name,
      ...(typeof option.description === "string" ? { description: option.description } : {}),
      ...(typeof option.category === "string" ? { category: option.category } : {}),
    };
    if (option.type === "boolean")
      return SessionConfigOptionSchema.parse({
        ...common,
        type: "boolean",
        currentValue: option.currentValue,
      });
    return SessionConfigOptionSchema.parse({
      ...common,
      type: "select",
      currentValue: option.currentValue,
      options: option.options
        .flatMap((item) => ("value" in item ? [item] : item.options))
        .map((item) => ({
          value: item.value,
          name: item.name,
          ...(typeof item.description === "string" ? { description: item.description } : {}),
        })),
    });
  });
}

export async function runAcpPrompt(
  config: AcpPromptConfig,
  prompt: string,
  callbacks: AcpCallbacks,
): Promise<acp.StopReason> {
  const child = spawn(config.executable, [...config.args], {
    cwd: config.cwd,
    env: config.env ?? process.env,
    detached: config.processGroup,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const input = child.stdout;
  const output = child.stdin;
  if (!input || !output) {
    child.kill("SIGTERM");
    throw new Error("ACP stdio unavailable");
  }
  let childExited = false;
  let cancellationRequested = false;
  const exit = new Promise<void>((resolveExit) => {
    child.once("close", () => {
      childExited = true;
      resolveExit();
    });
    child.once("error", () => resolveExit());
  });
  let acceptUpdates = false;
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  const startup = new Promise<never>((_resolve, reject) => {
    startupTimer = setTimeout(() => reject(new Error("ACP startup timed out")), 120_000);
  });
  const client = acp
    .client({ name: "agentilogue" })
    .onNotification(acp.methods.client.session.update, ({ params }) =>
      acceptUpdates ? callbacks.onUpdate(params.update) : undefined,
    )
    .onRequest(acp.methods.client.session.requestPermission, ({ params }) =>
      callbacks.onPermission(params),
    );

  try {
    const connection = client.connectWith(
      acp.ndJsonStream(
        Writable.toWeb(output) as WritableStream<Uint8Array>,
        Readable.toWeb(input) as ReadableStream<Uint8Array>,
      ),
      async (context) => {
        const initialized = await context.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: { session: { configOptions: { boolean: {} } } },
          clientInfo: { name: "agentilogue", version: "0.1.0" },
        });
        if (initialized.protocolVersion !== acp.PROTOCOL_VERSION)
          throw new Error("Unsupported ACP protocol version");
        if (config.authenticate) {
          const apiKeyMethod = ["api-key", "codex-api-key"]
            .map((id) => initialized.authMethods?.find((method) => method.id === id))
            .find((method) => method !== undefined);
          if (!apiKeyMethod) throw new Error("ACP API-key authentication unavailable");
          await context.request(acp.methods.agent.authenticate, { methodId: apiKeyMethod.id });
        }
        if (config.providerSessionId && !initialized.agentCapabilities?.loadSession)
          throw new Error("ACP does not support loading this conversation");
        let sessionId: string;
        let configOptions: readonly acp.SessionConfigOption[];
        if (config.providerSessionId) {
          const loaded = await context.request(acp.methods.agent.session.load, {
            cwd: config.cwd,
            mcpServers: [],
            sessionId: config.providerSessionId,
          });
          sessionId = config.providerSessionId;
          configOptions = loaded.configOptions ?? [];
        } else {
          const session = await context.request(acp.methods.agent.session.new, {
            cwd: config.cwd,
            mcpServers: [],
          });
          sessionId = session.sessionId;
          configOptions = session.configOptions ?? [];
        }
        const cancel = () => {
          cancellationRequested = true;
          return context.notify(acp.methods.agent.session.cancel, { sessionId });
        };
        callbacks.onSession(sessionId, cancel, toSessionConfigOptions(configOptions));
        for (const [configId, value] of Object.entries(config.configOptions ?? {})) {
          const option = configOptions.find((candidate) => candidate.id === configId);
          const valid =
            option?.type === "select"
              ? typeof value === "string" &&
                option.options.some((item) =>
                  "value" in item
                    ? item.value === value
                    : item.options.some((grouped) => grouped.value === value),
                )
              : option?.type === "boolean" && typeof value === "boolean";
          if (!valid) throw new AcpConfigurationError();
          const changed = await context.request(acp.methods.agent.session.setConfigOption, {
            sessionId,
            configId,
            ...(typeof value === "boolean" ? { type: "boolean" as const, value } : { value }),
          });
          configOptions = changed.configOptions;
          if (cancellationRequested) return "cancelled";
          const confirmed = configOptions.find((candidate) => candidate.id === configId);
          if (confirmed?.currentValue !== value) throw new AcpConfigurationError();
        }
        // session/load replays the full history before its response. The browser
        // already owns that transcript; only updates after load belong to this run.
        if (cancellationRequested) return "cancelled";
        acceptUpdates = true;
        clearTimeout(startupTimer);
        callbacks.onSession(sessionId, cancel, toSessionConfigOptions(configOptions));
        const promptResult = context.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: "text", text: prompt }],
        });
        return (await promptResult).stopReason;
      },
    );
    return await Promise.race([
      connection,
      startup,
      exit.then(() => {
        throw new Error("ACP process exited before prompt completion");
      }),
    ]);
  } finally {
    clearTimeout(startupTimer);
    output.end();
    const wait = () =>
      Promise.race([exit, new Promise<void>((resolveExit) => setTimeout(resolveExit, 1000))]);
    const kill = (signal: NodeJS.Signals) => {
      try {
        if (config.processGroup && child.pid) process.kill(-child.pid, signal);
        else if (!childExited) child.kill(signal);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      }
    };
    await wait();
    if (!childExited || config.processGroup) kill("SIGTERM");
    await wait();
    if (!childExited || config.processGroup) kill("SIGKILL");
    await wait();
  }
}
