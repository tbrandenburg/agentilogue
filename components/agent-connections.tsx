"use client";

import { createContext, useContext, useEffect, useState, type PropsWithChildren } from "react";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  bearerAllowed,
  isLocalAgentOrigin,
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
    if (!isLocalAgentOrigin(window.location.origin)) return;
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

export function AgentConnectionsDialog() {
  const external = useExternalConnections();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<AgentConnection>();
  const [error, setError] = useState("");
  if (!external?.available) return null;
  const inputClass = "w-full rounded-md border bg-background px-2 py-1.5 text-sm";
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        setDraft(undefined);
        setError("");
      }}
    >
      <DialogTrigger render={<Button type="button" variant="ghost" size="sm" />}>
        Agents
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>External agents</DialogTitle>
        {external.connections.map((connection) => (
          <div key={connection.id} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate" title={connection.url}>
              {connection.name} · {protocolLabel(connection.protocol)}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={external.boundIds.includes(connection.id)}
              onClick={() => {
                setDraft(connection);
                setError("");
              }}
            >
              Edit
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={external.boundIds.includes(connection.id)}
              onClick={() => {
                external.remove(connection.id);
                if (draft?.id === connection.id) setDraft(undefined);
              }}
            >
              Remove
            </Button>
          </div>
        ))}
        {!draft ? (
          <Button
            type="button"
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
            Add agent
          </Button>
        ) : (
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const connection = parseAgentConnection(draft);
              if (!connection) {
                setError("Enter a name and an http(s) URL without credentials, query or fragment.");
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
              setDraft(undefined);
              setError("");
            }}
          >
            <label>
              Protocol
              <select
                className={inputClass}
                value={draft.protocol}
                onChange={(event) => {
                  const protocol = event.target.value === "a2a" ? "a2a" : "ag-ui";
                  setDraft({
                    ...draft,
                    protocol,
                    url:
                      protocol === "a2a" ? "http://127.0.0.1:9999" : "http://127.0.0.1:8000/agent",
                  });
                }}
              >
                <option value="ag-ui">AG-UI</option>
                <option value="a2a">A2A</option>
              </select>
            </label>
            <label>
              Name
              <input
                className={inputClass}
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                required
              />
            </label>
            <label>
              {draft.protocol === "a2a" ? "Server or Agent Card URL" : "Endpoint URL"}
              <input
                className={inputClass}
                type="url"
                value={draft.url}
                onChange={(event) => setDraft({ ...draft, url: event.target.value })}
                required
              />
            </label>
            <label>
              Authentication
              <select
                className={inputClass}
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
            </label>
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            <Button type="submit">Save agent</Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setDraft(undefined);
                setError("");
              }}
            >
              Cancel
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
