"use client";

import { Select } from "@base-ui/react/select";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { runTargets, type RunTargetId } from "@/lib/run-target";
import { useAuiState } from "@assistant-ui/react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentConnectionsDialog, useExternalConnections } from "@/components/agent-connections";
import { protocolLabel } from "@/lib/agent-connection";

export type SessionControlsConfig = {
  projectName: string;
  openCodeProjectName: string;
  runTarget: RunTargetId | null;
  model?: string;
  codexProjectName?: string;
  connectionId?: string;
};
type Props = {
  config: SessionControlsConfig;
  hasOpenAIKey: boolean;
  hasOpenCodeApi: boolean;
  hasCodexApi?: boolean;
  hasCodexNativeApi?: boolean;
  providerControls?: ReactNode;
  onChange: (patch: Partial<SessionControlsConfig>) => void;
};

const buttonClass =
  "inline-flex max-w-40 items-center gap-1 rounded px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:text-muted-foreground/55";
const popupClass =
  "z-50 min-w-52 max-w-[min(22rem,calc(100vw-2rem))] max-h-[min(22rem,var(--available-height))] overflow-y-auto overscroll-contain rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg";
const itemClass =
  "flex cursor-pointer items-center gap-2 rounded px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-accent data-[disabled]:cursor-not-allowed data-[disabled]:text-muted-foreground/70";

export function Picker({
  label,
  value,
  disabled,
  hint,
  children,
  formatValue,
  onValueChange,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  hint?: string;
  children: ReactNode;
  formatValue: (value: string) => string;
  onValueChange?: (value: string) => void;
}) {
  return (
    <Select.Root
      value={value}
      onValueChange={(next) => onValueChange?.(next ?? "")}
      disabled={disabled}
    >
      <TooltipProvider delay={400}>
        <Tooltip>
          <TooltipTrigger
            disabled={!hint}
            render={
              <span
                className="inline-flex min-w-0"
                tabIndex={disabled && hint ? 0 : undefined}
                aria-label={disabled && hint ? `${label} details` : undefined}
              />
            }
          >
            <Select.Trigger className={buttonClass} aria-label={label}>
              <span className="truncate">
                {label} ·{" "}
                <Select.Value>{(selected) => formatValue(String(selected ?? ""))}</Select.Value>
              </span>
              <ChevronDownIcon className="size-3 shrink-0" />
            </Select.Trigger>
          </TooltipTrigger>
          {hint && <TooltipContent>{hint}</TooltipContent>}
        </Tooltip>
      </TooltipProvider>
      <Select.Portal>
        <Select.Positioner
          className="z-50 outline-none"
          sideOffset={6}
          collisionPadding={16}
          alignItemWithTrigger={false}
        >
          <Select.Popup className={popupClass}>
            <Select.List>{children}</Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}

export function Option({
  value,
  children,
  disabled,
}: {
  value: string;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <Select.Item value={value} disabled={disabled} className={itemClass}>
      <Select.ItemText className="min-w-0 flex-1 truncate">{children}</Select.ItemText>
      <Select.ItemIndicator>
        <CheckIcon className="size-3.5" />
      </Select.ItemIndicator>
    </Select.Item>
  );
}

export function SessionControls({
  config,
  hasOpenAIKey,
  hasOpenCodeApi,
  hasCodexApi,
  hasCodexNativeApi,
  providerControls,
  onChange,
}: Props) {
  const hasMessages = useAuiState((state) => state.thread.messages.length > 0);
  const isRunning = useAuiState((state) => state.thread.isRunning);
  const external = useExternalConnections();
  const locked = hasMessages || isRunning;
  const [manageAgentsOpen, setManageAgentsOpen] = useState(false);
  const availableTargets = runTargets.filter((target) =>
    target.id === "openai:vercel-ai"
      ? hasOpenAIKey
      : target.id === "opencode:cli"
        ? hasOpenCodeApi
        : target.id === "codex:cli"
          ? hasCodexApi
          : target.id === "codex:native"
            ? hasCodexNativeApi
            : false,
  );
  const selectedRunTarget =
    config.runTarget && runTargets.some((target) => target.id === config.runTarget)
      ? config.runTarget
      : availableTargets[0]?.id;
  const selectedExternal = config.connectionId
    ? external?.connections.find((connection) => connection.id === config.connectionId)
    : undefined;
  const selectedValue = selectedExternal
    ? `external:${selectedExternal.id}`
    : (selectedRunTarget ?? "");
  const hasAvailableTarget = Boolean(selectedExternal || selectedRunTarget);
  useEffect(() => {
    if (!locked && !config.runTarget && !config.connectionId && selectedRunTarget) {
      onChange({ runTarget: selectedRunTarget });
    }
  }, [config.connectionId, config.runTarget, locked, onChange, selectedRunTarget]);

  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-1 sm:flex-nowrap">
      <Picker
        label="Run with"
        value={selectedValue}
        disabled={!hasAvailableTarget && !external}
        hint={
          config.runTarget === "codex:native"
            ? "Trusted single-user preview. One turn per tab; guest network isolation unverified."
            : !hasCodexApi
              ? "codex requires trusted-local server configuration, a pinned executable and a server-owned API key."
              : undefined
        }
        formatValue={(value) =>
          value.startsWith("external:")
            ? (external?.connections.find((connection) => `external:${connection.id}` === value)
                ?.name ?? "External agent")
            : value === ""
              ? "No agents available"
              : (runTargets.find((runTarget) => runTarget.id === value)?.label ?? value)
        }
        onValueChange={(value) => {
          if (value === "manage-external-agents") {
            setManageAgentsOpen(true);
            return;
          }
          if (locked) return;
          const connection = external?.connections.find((item) => `external:${item.id}` === value);
          if (value.startsWith("external:") && !connection) return;
          if (!connection && !availableTargets.some((target) => target.id === value)) return;
          onChange({
            runTarget: connection
              ? connection.protocol === "a2a"
                ? "a2a:http"
                : "ag-ui:http"
              : (value as RunTargetId),
            connectionId: connection?.id,
            model: undefined,
          });
        }}
      >
        <Select.Group className="my-1 border-y py-1">
          <Select.GroupLabel className="px-2.5 py-1 text-xs font-medium text-foreground/80">
            External agents
          </Select.GroupLabel>
          {external?.available &&
            external.connections.map((connection) => (
              <Option
                key={connection.id}
                value={`external:${connection.id}`}
                disabled={locked || !external.available}
              >
                {connection.name} · {protocolLabel(connection.protocol)}
              </Option>
            ))}
          <Option value="manage-external-agents">Manage External Agents…</Option>
        </Select.Group>
        {runTargets
          .filter((target) => target.id !== "codex:native" || hasCodexNativeApi)
          .map((runTarget) => (
            <Option
              key={runTarget.id}
              value={runTarget.id}
              disabled={locked || !availableTargets.some((target) => target.id === runTarget.id)}
            >
              {runTarget.label}
            </Option>
          ))}
      </Picker>
      <AgentConnectionsDialog open={manageAgentsOpen} onOpenChange={setManageAgentsOpen} />
      {providerControls}
    </div>
  );
}
