import type { OpenCodeClient } from "@opencode/client";

export type NativeSelection = {
  nativeModel?: { providerID: string; modelID: string };
  nativeAgent?: string;
};

export type NativeCatalog = {
  models: { id: string; name: string; model: NonNullable<NativeSelection["nativeModel"]> }[];
  agents: string[];
};

export const nativeModelId = (model: NonNullable<NativeSelection["nativeModel"]>) =>
  JSON.stringify([model.providerID, model.modelID]);

export function nativeCatalog(
  providers: { connected: string[]; all: { id: string; models: Record<string, { id: string }> }[] },
  agents: { name: string; hidden?: boolean; mode: "primary" | "subagent" | "all" }[],
): NativeCatalog {
  return {
    models: providers.all
      .filter((provider) => providers.connected.includes(provider.id))
      .flatMap((provider) =>
        Object.values(provider.models).map((model) => {
          const pair = { providerID: provider.id, modelID: model.id };
          return { id: nativeModelId(pair), name: `${provider.id}/${model.id}`, model: pair };
        }),
      )
      .sort((left, right) => left.name.localeCompare(right.name)),
    agents: agents
      .filter((agent) => !agent.hidden && agent.mode !== "subagent")
      .map((agent) => agent.name)
      .sort(),
  };
}

export async function discoverNativeCatalog(client: OpenCodeClient, signal: AbortSignal) {
  const [models, agents] = await Promise.all([
    client.model.list({}, { signal }),
    client.agent.list({}, { signal }),
  ]);
  return nativeCatalog(
    {
      connected: [
        ...new Set(models.data.filter((model) => model.enabled).map((model) => model.providerID)),
      ],
      all: Object.values(
        models.data
          .filter((model) => model.enabled)
          .reduce<Record<string, { id: string; models: Record<string, { id: string }> }>>(
            (providers, model) => {
              const provider = providers[model.providerID] ?? { id: model.providerID, models: {} };
              provider.models[model.modelID] = { id: model.modelID };
              providers[model.providerID] = provider;
              return providers;
            },
            {},
          ),
      ),
    },
    agents.data.map((agent) => ({
      name: agent.name,
      hidden: agent.hidden,
      mode: agent.mode,
    })),
  );
}

export function nativeSelectionAvailable(
  catalog: NativeCatalog | undefined,
  selection: NativeSelection,
) {
  if (!selection.nativeModel && !selection.nativeAgent) return true;
  if (!catalog) return false;
  const model = selection.nativeModel;
  return (
    (!model || catalog.models.some((option) => option.id === nativeModelId(model))) &&
    (!selection.nativeAgent || catalog.agents.includes(selection.nativeAgent))
  );
}
