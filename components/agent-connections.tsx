"use client";

import { createContext, useContext, useEffect, useState, type PropsWithChildren } from "react";
import { BotIcon, ChevronDownIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  bearerAllowed,
  parseAgentConnection,
  parseAgentConnections,
  protocolLabel,
  serializeAgentConnections,
  type AgentConnection,
} from "@/lib/agent-connection";

const key = "agentilogue:agent-connections:v1";
type Connections = {
  available: boolean;
  connections: AgentConnection[];
  boundIds: readonly string[];
  save: (connection: AgentConnection) => void;
  remove: (id: string) => void;
};
const Context = createContext<Connections | null>(null);
export const useExternalConnections = () => useContext(Context);

export function ExternalConnectionsProvider({
  children,
  boundIds,
}: PropsWithChildren<{ boundIds: readonly string[] }>) {
  const [connections, setConnections] = useState<AgentConnection[]>([]);
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    try {
      setConnections(parseAgentConnections(localStorage.getItem(key)));
    } catch {
      /* Storage is optional. */
    }
    setAvailable(true);
  }, []);
  useEffect(() => {
    if (!available) return;
    try {
      localStorage.setItem(key, serializeAgentConnections(connections));
    } catch {
      /* In-memory connections remain usable. */
    }
  }, [available, connections]);
  return (
    <Context.Provider
      value={{
        available,
        connections,
        boundIds,
        save: (connection) => {
          const valid = parseAgentConnection(connection);
          if (!available || !valid || boundIds.includes(valid.id)) return;
          setConnections((current) => [...current.filter((item) => item.id !== valid.id), valid]);
        },
        remove: (id) => {
          if (!available || boundIds.includes(id)) return;
          setConnections((current) => current.filter((item) => item.id !== id));
        },
      }}
    >
      {children}
    </Context.Provider>
  );
}

const fieldClass = "grid min-w-0 gap-1.5 text-sm font-medium";
const selectClass =
  "h-10 w-full appearance-none rounded-lg border border-input bg-background px-3 pr-9 text-sm font-normal outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

export function AgentConnectionsDialog({
  open,
  onOpenChange,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
} = {}) {
  const external = useExternalConnections();
  const [internalOpen, setInternalOpen] = useState(false);
  const [draft, setDraft] = useState<AgentConnection>();
  const [error, setError] = useState("");
  if (!external) return null;
  const editing = draft && external.connections.some((item) => item.id === draft.id);
  const dialogOpen = open ?? internalOpen;
  const setDialogOpen = (value: boolean) => {
    setInternalOpen(value);
    onOpenChange?.(value);
  };
  const reset = () => {
    setDraft(undefined);
    setError("");
  };
  return (
    <Dialog
      open={dialogOpen}
      onOpenChange={(value) => {
        setDialogOpen(value);
        reset();
      }}
    >
      {open === undefined && (
        <DialogTrigger render={<Button type="button" variant="ghost" size="sm" />}>
          Agents
        </DialogTrigger>
      )}
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-5 overflow-y-auto p-6 sm:max-w-[30rem]">
        <DialogHeader className="gap-1.5 pr-6">
          <DialogTitle className="text-lg font-semibold">
            {draft ? (editing ? "Edit agent" : "Add agent") : "External agents"}
          </DialogTitle>
          <DialogDescription className="text-foreground/80">
            {draft
              ? "Configure a connection to an AG-UI or A2A agent."
              : "Manage agents you can use in new conversations."}
          </DialogDescription>
        </DialogHeader>
        {!external.available ? (
          <div role="status" className="rounded-xl border border-dashed py-8 text-center text-sm">
            Loading external agents…
          </div>
        ) : !draft ? (
          <>
            {external.connections.length ? (
              <div className="grid gap-2">
                {external.connections.map((connection) => {
                  const bound = external.boundIds.includes(connection.id);
                  return (
                    <div
                      key={connection.id}
                      className="flex items-center gap-3 rounded-xl border bg-background/40 p-3"
                    >
                      <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                        <BotIcon className="size-5" aria-hidden="true" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="max-w-full truncate font-medium">{connection.name}</span>
                          <span className="rounded-md bg-muted px-1.5 py-0.5 text-[0.6875rem] font-medium text-foreground/80">
                            {protocolLabel(connection.protocol)}
                          </span>
                        </div>
                        <p
                          className="mt-1 truncate text-xs text-foreground/80"
                          title={connection.url}
                        >
                          {connection.url}
                        </p>
                        {bound && <p className="mt-1 text-xs text-foreground/80">In use</p>}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          className="text-muted-foreground"
                          aria-label={`Edit ${connection.name}`}
                          title={
                            bound ? "Close conversations using this agent first" : "Edit agent"
                          }
                          disabled={bound}
                          onClick={() => {
                            setDraft(connection);
                            setError("");
                          }}
                        >
                          <PencilIcon />
                        </Button>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          className="text-muted-foreground hover:text-destructive"
                          aria-label={`Remove ${connection.name}`}
                          title={
                            bound ? "Close conversations using this agent first" : "Remove agent"
                          }
                          disabled={bound}
                          onClick={() => external.remove(connection.id)}
                        >
                          <Trash2Icon />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-8 text-center">
                <div className="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                  <BotIcon className="size-5" aria-hidden="true" />
                </div>
                <div className="grid gap-1 px-4">
                  <p className="font-medium">No external agents yet</p>
                  <p className="text-xs text-foreground/80">
                    Add an endpoint to connect your first agent.
                  </p>
                </div>
              </div>
            )}
            <DialogFooter className="border-t pt-4">
              <Button
                type="button"
                size="lg"
                onClick={() =>
                  setDraft({
                    id: crypto.randomUUID(),
                    name: "",
                    protocol: "ag-ui",
                    url: "http://127.0.0.1:8000/agent",
                    authType: "none",
                  })
                }
              >
                <PlusIcon />
                Add agent
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              const connection = parseAgentConnection(draft);
              if (!connection) {
                setError(
                  "Enter a name and an HTTPS URL (HTTP is allowed on loopback), without credentials, query or fragment.",
                );
                return;
              }
              if (connection.authType === "bearer" && !bearerAllowed(connection.url)) {
                setError("Bearer tokens require an https URL (or a loopback address).");
                return;
              }
              if (external.boundIds.includes(connection.id)) {
                setError("Close conversations using this connection before editing.");
                return;
              }
              external.save(connection);
              reset();
            }}
          >
            <label className={fieldClass}>
              Name
              <Input
                className="h-10 px-3 font-normal"
                placeholder="e.g. Heym"
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                maxLength={80}
                required
              />
            </label>
            <label className={fieldClass}>
              Protocol
              <div className="relative">
                <select
                  className={selectClass}
                  value={draft.protocol}
                  onChange={(event) => {
                    const protocol = event.target.value === "a2a" ? "a2a" : "ag-ui";
                    setDraft({
                      ...draft,
                      protocol,
                      url:
                        protocol === "a2a"
                          ? "http://127.0.0.1:9999"
                          : "http://127.0.0.1:8000/agent",
                    });
                  }}
                >
                  <option value="ag-ui">AG-UI</option>
                  <option value="a2a">A2A</option>
                </select>
                <ChevronDownIcon
                  className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
              </div>
            </label>
            <label className={fieldClass}>
              {draft.protocol === "a2a" ? "Server or Agent Card URL" : "Endpoint URL"}
              <Input
                className="h-10 px-3 font-normal"
                type="url"
                value={draft.url}
                onChange={(event) => setDraft({ ...draft, url: event.target.value })}
                required
              />
            </label>
            <label className={fieldClass}>
              Authentication
              <div className="relative">
                <select
                  className={selectClass}
                  value={draft.authType}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      authType: event.target.value === "bearer" ? "bearer" : "none",
                    })
                  }
                >
                  <option value="none">None</option>
                  <option value="bearer">Bearer token</option>
                </select>
                <ChevronDownIcon
                  className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
              </div>
            </label>
            {draft.authType === "bearer" && (
              <p className="text-xs text-foreground/80">
                The token is requested when you connect and is not saved.
              </p>
            )}
            {error && (
              <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter className="mt-1 border-t pt-4">
              <Button type="button" variant="outline" size="lg" onClick={reset}>
                Cancel
              </Button>
              <Button type="submit" size="lg">
                Save agent
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
