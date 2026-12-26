"use client";

import { AssistantRuntimeProvider, useAuiState } from "@assistant-ui/react";
import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import { useOpenCodeRuntime } from "@assistant-ui/react-opencode";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { Thread } from "@/components/assistant-ui/elements/thread.aui";
import type { ThreadComponents } from "@/components/assistant-ui/elements/thread.aui";
import { ToolFallback as ThreadDefaultToolFallback } from "@/components/assistant-ui/elements/tool-fallback.aui";
import { SessionControlsProvider } from "@/components/assistant-ui/elements/session-controls-slot";
import { NativeOpenCodeSessionControls } from "@/components/assistant-ui/elements/native-opencode-session-controls";
import type { OpenCodeNativeAvailability } from "@/lib/opencode-native-config";
import { isOpenCodeNativeOriginAllowed } from "@/lib/opencode-native-config";
import { createOpenCodeRunGuard } from "@/lib/opencode-native-run-guard";
import { configureOpenCodeEvents } from "@/lib/opencode-native-events";
import { discoverNativeCatalog, nativeSelectionAvailable } from "@/lib/native-selection";
import type { NativeCatalog, NativeSelection } from "@/lib/native-selection";
import type { RunTargetId } from "@/lib/run-target";
import { AGENT_THREAD_COMPONENTS } from "./opencode-session";
import { NativeOpenCodeStatus } from "./opencode-native-status";

type NativeSession = NativeSelection & {
  id: string;
  projectName: string;
  openCodeProjectName: string;
  runTarget: RunTargetId | null;
  model?: string;
  nativeSessionId?: string;
};

type Props = {
  session: NativeSession;
  hasOpenAIKey: boolean;
  hasOpenCodeApi: boolean;
  hasCodexApi?: boolean;
  nativeOpenCode: OpenCodeNativeAvailability;
  isActive: boolean;
  onUpdate: (patch: Partial<NativeSession>) => void;
  onRunningChange: (id: string, running: boolean) => void;
};

export function OpenCodeNativeSessionRuntime(props: Props) {
  const [password, setPassword] = useState("");
  const [connectedPassword, setConnectedPassword] = useState<string>();
  const [connectionStatus, setConnectionStatus] = useState<
    "checking" | "password-required" | "connected" | "error"
  >("checking");
  const [probeAttempt, setProbeAttempt] = useState(0);
  const [error, setError] = useState<string>();
  const [originMatches, setOriginMatches] = useState(false);
  const availability = props.nativeOpenCode;

  useEffect(() => {
    setOriginMatches(
      availability.enabled &&
        Boolean(availability.appOrigin) &&
        isOpenCodeNativeOriginAllowed(availability.appOrigin ?? "", window.location.origin),
    );
  }, [availability]);

  useEffect(() => {
    if (!availability.enabled || !originMatches) return;
    let active = true;
    void createOpencodeClient({ baseUrl: availability.baseUrl })
      .global.health({ signal: AbortSignal.timeout(5_000) })
      .then((result) => {
        if (!active) return;
        if (result?.response?.status === 200) {
          setConnectedPassword("");
          setConnectionStatus("connected");
          return;
        }
        if (result?.response?.status === 401) {
          setConnectionStatus("password-required");
          return;
        }
        setError("Could not verify opencode server access");
        setConnectionStatus("error");
      })
      .catch(() => {
        if (!active) return;
        setError("Could not connect to opencode");
        setConnectionStatus("error");
      });
    return () => {
      active = false;
    };
  }, [availability, originMatches, probeAttempt]);

  if (!availability.enabled) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        opencode · Native unavailable: {availability.reason}.
      </p>
    );
  }

  if (!originMatches) {
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        opencode · Native unavailable: waiting for the configured app origin to be confirmed.
      </p>
    );
  }

  if (connectionStatus === "checking") {
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        Connecting to local opencode…
      </p>
    );
  }

  if (connectionStatus === "error") {
    return (
      <div className="mx-auto mt-8 flex max-w-md flex-col gap-3 rounded-lg border p-4">
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
        <button
          type="button"
          onClick={() => {
            setError(undefined);
            setConnectionStatus("checking");
            setProbeAttempt((attempt) => attempt + 1);
          }}
          className="self-start rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground"
        >
          Retry connection
        </button>
      </div>
    );
  }

  if (connectionStatus === "password-required") {
    return (
      <form
        className="mx-auto mt-8 flex max-w-md flex-col gap-3 rounded-lg border p-4"
        onSubmit={async (event) => {
          event.preventDefault();
          setError(undefined);
          try {
            const unauthenticated = createOpencodeClient({ baseUrl: availability.baseUrl });
            let unauthenticatedResult;
            try {
              unauthenticatedResult = await unauthenticated.global.health({
                signal: AbortSignal.timeout(5_000),
              });
            } catch {
              // SDK transport failures are not proof that Basic auth is enabled.
              throw new Error("Could not verify opencode Basic auth");
            }
            if (!unauthenticatedResult?.response) {
              throw new Error("Could not verify opencode Basic auth");
            }
            if (unauthenticatedResult.response.status === 200) {
              setConnectedPassword("");
              setConnectionStatus("connected");
              return;
            }
            if (unauthenticatedResult.response.status !== 401) {
              throw new Error("Could not verify opencode server access");
            }
            const authenticated = createAuthenticatedClient(availability.baseUrl, password);
            const authenticatedResult = await authenticated.global.health({
              signal: AbortSignal.timeout(5_000),
            });
            if (!authenticatedResult?.response) {
              throw new Error("Could not connect to opencode");
            }
            if (authenticatedResult.response.status !== 200 || authenticatedResult.error) {
              throw new Error("opencode rejected the password; check the server password");
            }
            setConnectedPassword(password);
            setConnectionStatus("connected");
            setPassword("");
          } catch (connectError) {
            setError(
              connectError instanceof Error
                ? connectError.message
                : "Could not connect to opencode",
            );
          }
        }}
      >
        <label className="text-sm font-medium" htmlFor={`opencode-password-${props.session.id}`}>
          opencode server password
        </label>
        <input
          id={`opencode-password-${props.session.id}`}
          type="password"
          autoComplete="off"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
          className="rounded-md border bg-background px-3 py-2 text-sm"
        />
        <p className="text-xs text-muted-foreground">
          Held in memory for this tab only. Re-enter after reloading to restore your native session.
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <button
          type="submit"
          className="self-start rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground"
        >
          Connect to opencode
        </button>
        <button
          type="button"
          disabled={Boolean(props.session.nativeSessionId)}
          onClick={() => props.onUpdate({ runTarget: null })}
          className="self-start rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted"
        >
          Choose another runtime
        </button>
      </form>
    );
  }

  return (
    <ConnectedOpenCodeSession
      {...props}
      baseUrl={availability.baseUrl}
      password={connectedPassword ?? ""}
      onDisconnect={() => setConnectedPassword(undefined)}
    />
  );
}

function createAuthenticatedClient(
  baseUrl: string,
  password: string,
  fetcher: typeof fetch = fetch,
) {
  const bytes = new TextEncoder().encode(`opencode:${password}`);
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  return configureOpenCodeEvents(
    createOpencodeClient({
      baseUrl,
      ...(password ? { headers: { Authorization: `Basic ${btoa(binary)}` } } : {}),
      fetch: fetcher,
    }),
  );
}

function ConnectedOpenCodeSession({
  session,
  hasOpenAIKey,
  hasOpenCodeApi,
  hasCodexApi,
  nativeOpenCode,
  isActive,
  onUpdate,
  onRunningChange,
  baseUrl,
  password,
  onDisconnect,
}: Props & { baseUrl: string; password: string; onDisconnect: () => void }) {
  const guard = useMemo(() => {
    const key = `agentilogue:native-cancellation:${baseUrl}:${session.id}`;
    return createOpenCodeRunGuard(fetch, {
      load: () => window.sessionStorage.getItem(key),
      save: (value) => window.sessionStorage.setItem(key, value),
    });
  }, [baseUrl, session.id]);
  const [client] = useState(() => createAuthenticatedClient(baseUrl, password, guard.fetch));
  const [catalog, setCatalog] = useState<NativeCatalog>();
  const [catalogError, setCatalogError] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    void discoverNativeCatalog(client, signal)
      .then((discovered) => {
        if (!controller.signal.aborted) setCatalog(discovered);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setCatalogError(
            "opencode catalog discovery failed. Default chat remains available; explicit choices require a verified catalog. Reconnect to retry discovery.",
          );
      });
    return () => controller.abort();
  }, [client]);
  const selectionAvailable = nativeSelectionAvailable(catalog, session);
  const runtime = useOpenCodeRuntime({
    client,
    defaultModel: session.nativeModel,
    defaultAgent: session.nativeAgent,
    isDisabled: !selectionAvailable,
    initialSessionId: session.nativeSessionId,
    onThreadIdChange: (nativeSessionId) => {
      if (nativeSessionId) onUpdate({ nativeSessionId });
    },
  });
  const reportRunning = useCallback(
    (running: boolean) => onRunningChange(session.id, running),
    [onRunningChange, session.id],
  );

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <NativeGuardContext.Provider value={guard}>
        <NativeRunningStateReporter onRunningChange={reportRunning} />
        <NativeOpenCodeStatus guard={guard} client={client} sessionId={session.nativeSessionId} />
        <SessionControlsProvider
          config={session}
          hasOpenAIKey={hasOpenAIKey}
          hasOpenCodeApi={hasOpenCodeApi}
          hasCodexApi={hasCodexApi}
          hasOpenCodeNative={nativeOpenCode.enabled}
          providerControls={
            <NativeOpenCodeSessionControls
              config={session}
              catalog={catalog}
              selectionReason={
                catalogError ??
                (catalog && !selectionAvailable
                  ? "Saved native selection is unavailable on this server. Start a new session to choose again."
                  : undefined)
              }
              onChange={onUpdate}
            />
          }
          onChange={onUpdate}
        >
          <div className="relative h-full">
            <button
              type="button"
              onClick={onDisconnect}
              className="absolute right-2 top-2 z-10 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
            >
              Disconnect
            </button>
            <Thread components={NATIVE_THREAD_COMPONENTS} autoFocus={isActive} />
          </div>
        </SessionControlsProvider>
      </NativeGuardContext.Provider>
    </AssistantRuntimeProvider>
  );
}

const NATIVE_THREAD_COMPONENTS: ThreadComponents = {
  ...AGENT_THREAD_COMPONENTS,
  ToolFallback: NativeToolFallback,
};

function NativeToolFallback(props: ToolCallMessagePartProps) {
  const guard = useGuardContext();
  useSyncExternalStore(guard.subscribe, guard.getSnapshot, guard.getSnapshot);
  const { isInvalidated } = guard;
  if (
    props.approval?.id &&
    props.approval.approved === undefined &&
    props.approval.resolution === undefined &&
    isInvalidated(props.approval.id)
  )
    return (
      <p className="text-xs text-muted-foreground">Cancelled — approval no longer available</p>
    );
  return <ThreadDefaultToolFallback {...props} />;
}

const NativeGuardContext = createContext<ReturnType<typeof createOpenCodeRunGuard> | null>(null);

function useGuardContext() {
  const guard = useContext(NativeGuardContext);
  if (!guard) throw new Error("opencode native run guard is unavailable");
  return guard;
}

function NativeRunningStateReporter({
  onRunningChange,
}: {
  onRunningChange: (running: boolean) => void;
}) {
  const isRunning = useAuiState((state) => state.thread.isRunning);
  useEffect(() => onRunningChange(isRunning), [isRunning, onRunningChange]);
  return null;
}
