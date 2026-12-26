import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { Children, createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AiSdkSessionControls } from "@/components/assistant-ui/elements/ai-sdk-session-controls";
import {
  AgentilogueSessionControlsSlot,
  SessionControlsProvider,
} from "@/components/assistant-ui/elements/session-controls-slot";
import type { SessionControlsConfig } from "@/components/assistant-ui/elements/session-controls";
import {
  Option,
  Picker,
  SessionControls,
} from "@/components/assistant-ui/elements/session-controls";
import { ExternalConnectionsProvider } from "@/components/agent-connections";

type RenderOptions = {
  runTarget: SessionControlsConfig["runTarget"];
  providerControls?: ReactNode;
  messages?: ThreadMessageLike[];
  hasOpenAIKey?: boolean;
  hasOpenCodeApi?: boolean;
  hasCodexApi?: boolean;
};

function containsOption(children: ReactNode, value: string): boolean {
  return Children.toArray(children).some((child) => {
    if (!isValidElement<{ children?: ReactNode; value?: string }>(child)) return false;
    if (child.type === Option) return child.props.value === value;
    return containsOption(child.props.children, value);
  });
}

function renderControls(options: RenderOptions) {
  const config: SessionControlsConfig = {
    projectName: "test-project",
    openCodeProjectName: "test-project",
    runTarget: options.runTarget,
  };

  function Harness() {
    const runtime = useExternalStoreRuntime<ThreadMessageLike>({
      messages: options.messages ?? [],
      convertMessage: (message) => message,
      onNew: async () => {},
    });

    return createElement(
      AssistantRuntimeProvider,
      { runtime },
      createElement(
        ExternalConnectionsProvider,
        { boundIds: [] },
        createElement(
          SessionControlsProvider,
          {
            config,
            providerControls: options.providerControls,
            hasOpenAIKey: options.hasOpenAIKey ?? true,
            hasOpenCodeApi: options.hasOpenCodeApi ?? true,
            hasCodexApi: options.hasCodexApi,
            onChange: () => {},
          },
          createElement(AgentilogueSessionControlsSlot),
        ),
      ),
    );
  }

  return renderToStaticMarkup(createElement(Harness));
}

describe("provider-local session controls render state", () => {
  it("enables codex only when configured", () => {
    for (const enabled of [true, false]) {
      function Inspect() {
        const tree = SessionControls({
          config: {
            projectName: "test-project",
            openCodeProjectName: "test-project",
            runTarget: "opencode:cli",
          },
          hasOpenAIKey: true,
          hasOpenCodeApi: true,
          hasCodexApi: enabled,
          onChange: () => {},
        });
        const picker = Children.toArray(tree.props.children).find(
          (child) => isValidElement(child) && child.type === Picker,
        );
        assert.ok(isValidElement<Parameters<typeof Picker>[0]>(picker));
        assert.equal(picker.props.disabled, false);
        assert.equal(
          picker.props.hint,
          enabled
            ? undefined
            : "codex requires trusted-local server configuration, a pinned executable and a server-owned API key.",
        );
        const codex = Children.toArray(picker.props.children).find(
          (child) =>
            isValidElement<Parameters<typeof Option>[0]>(child) &&
            child.type === Option &&
            child.props.value === "codex:cli",
        );
        assert.ok(isValidElement<Parameters<typeof Option>[0]>(codex));
        assert.equal(codex.props.disabled, !enabled);
        return tree;
      }
      function Harness() {
        const runtime = useExternalStoreRuntime<ThreadMessageLike>({
          messages: [],
          convertMessage: (message) => message,
          onNew: async () => {},
        });
        return createElement(AssistantRuntimeProvider, { runtime }, createElement(Inspect));
      }
      assert.match(renderToStaticMarkup(createElement(Harness)), /Run with/);
    }
  });

  it("keeps supported targets, labels ACP consistently, and removes placeholders and the project label", () => {
    const html = renderControls({ runTarget: "codex:cli", hasOpenAIKey: false });

    assert.match(html, /codex \(ACP\)/);
    assert.doesNotMatch(html, />pi</);
    assert.doesNotMatch(html, /claude code|github copilot/);
    assert.doesNotMatch(html, /Project ·/);
    assert.match(html, /flex-wrap/);
    assert.match(html, /sm:flex-nowrap/);
  });

  it("keeps external-agent management visible before profiles load and when no run target is configured", () => {
    function Inspect() {
      const tree = SessionControls({
        config: {
          projectName: "test-project",
          openCodeProjectName: "test-project",
          runTarget: null,
        },
        hasOpenAIKey: false,
        hasOpenCodeApi: false,
        hasCodexApi: false,
        onChange: () => {},
      });
      const picker = Children.toArray(tree.props.children).find(
        (child) => isValidElement(child) && child.type === Picker,
      );
      assert.ok(isValidElement<Parameters<typeof Picker>[0]>(picker));
      assert.equal(picker.props.disabled, false);
      assert.equal(containsOption(picker.props.children, "manage-external-agents"), true);
      return tree;
    }

    function Harness() {
      const runtime = useExternalStoreRuntime<ThreadMessageLike>({
        messages: [],
        convertMessage: (message) => message,
        onNew: async () => {},
      });
      return createElement(
        AssistantRuntimeProvider,
        { runtime },
        createElement(ExternalConnectionsProvider, { boundIds: [] }, createElement(Inspect)),
      );
    }
    const html = renderToStaticMarkup(createElement(Harness));

    assert.match(html, /No agents available/);
    assert.doesNotMatch(html, />None</);
  });

  it("requires an assistant runtime around provider-specific controls", () => {
    const controls = createElement(AiSdkSessionControls, {
      config: {
        projectName: "test-project",
        openCodeProjectName: "test-project",
        runTarget: "openai:vercel-ai",
      },
      hasOpenAIKey: true,
      onChange: () => {},
    });

    assert.throws(() => renderToStaticMarkup(controls), /AssistantRuntimeProvider|AuiProvider/);
  });

  it("shows only explicitly supplied ACP config options and no fabricated agent selector", () => {
    const configControl = (label: string, value: string) =>
      createElement(Picker, {
        key: label,
        label,
        value,
        formatValue: (selected) => selected,
        onValueChange: () => {},
        children: createElement(Option, { value, children: value }),
      });
    const html = renderControls({
      runTarget: "opencode:cli",
      providerControls: [configControl("Model", "model-2"), configControl("Session Mode", "code")],
    });
    assert.match(html, /Run with/);
    assert.match(html, /opencode \(ACP\)/);
    assert.doesNotMatch(html, /opencode · Native|useOpenCodeRuntime/);
    assert.doesNotMatch(html, /aria-label="Agent"/);
    assert.match(html, /aria-label="Model"/);
    assert.match(html, /aria-label="Session Mode"/);
  });

  it("keeps Run with available for management while an existing conversation is locked", () => {
    function Inspect() {
      const tree = SessionControls({
        config: {
          projectName: "test-project",
          openCodeProjectName: "test-project",
          runTarget: "opencode:cli",
        },
        hasOpenAIKey: true,
        hasOpenCodeApi: true,
        onChange: () => {},
      });
      const picker = Children.toArray(tree.props.children).find(
        (child) => isValidElement(child) && child.type === Picker,
      );
      assert.ok(isValidElement<Parameters<typeof Picker>[0]>(picker));
      assert.equal(picker.props.disabled, false);
      const opencode = Children.toArray(picker.props.children).find(
        (child) =>
          isValidElement<Parameters<typeof Option>[0]>(child) &&
          child.type === Option &&
          child.props.value === "opencode:cli",
      );
      assert.ok(isValidElement<Parameters<typeof Option>[0]>(opencode));
      assert.equal(opencode.props.disabled, true);
      return tree;
    }

    function Harness() {
      const runtime = useExternalStoreRuntime<ThreadMessageLike>({
        messages: [{ id: "existing", role: "user", content: [{ type: "text", text: "Existing" }] }],
        convertMessage: (message) => message,
        onNew: async () => {},
      });
      return createElement(AssistantRuntimeProvider, { runtime }, createElement(Inspect));
    }
    assert.match(renderToStaticMarkup(createElement(Harness)), /Run with/);
  });

  it("renders AI SDK model controls only in the AI SDK provider slot", () => {
    const controls = createElement(AiSdkSessionControls, {
      config: {
        projectName: "test-project",
        openCodeProjectName: "test-project",
        runTarget: "openai:vercel-ai",
      },
      hasOpenAIKey: true,
      onChange: () => {},
    });
    const html = renderControls({ runTarget: "openai:vercel-ai", providerControls: controls });

    assert.match(html, /aria-label="Agent"/);
    assert.match(html, /aria-label="Model"/);
  });
});
