"use client";

import type { FileMessagePartComponent, ImageMessagePartComponent } from "@assistant-ui/react";
import type { ComponentProps } from "react";
import { ExternalLinkIcon } from "lucide-react";
import { File, getFileHref } from "@/components/assistant-ui/upstream/elements/file";
import { Image } from "@/components/assistant-ui/upstream/elements/image";
import { MarkdownText } from "@/components/assistant-ui/upstream/elements/markdown-text";
import { ToolFallback } from "@/components/assistant-ui/upstream/elements/tool-fallback.aui";
import { canPreload, safeHref } from "@/components/assistant-ui/upstream/utils/href";
import { TOOL_CARD_MEDIA_TYPE, decodeToolCard } from "@/lib/a2a-tool-calls";

// Unlike trusted local replies, external agent content must not load even relative
// URLs: those would address Agentilogue itself, not the originating agent.
function destination(value: string | undefined) {
  const href = safeHref(value);
  if (!href) return;
  try {
    const url = new URL(href);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {
    // Relative or malformed URL: not a remote resource we can safely identify.
  }
}

const embedded = (src: string | undefined) =>
  typeof src === "string" && /^data:(image|audio|video)\//i.test(src) && canPreload(src, undefined);

function MediaLink({ src, label }: { src: string | undefined; label: string }) {
  const url = destination(src);
  if (!url) return <span className="text-sm text-muted-foreground">Blocked media URL</span>;
  return (
    <a
      href={url.href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex max-w-full items-center gap-2 rounded-lg border px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
    >
      <ExternalLinkIcon className="size-4 shrink-0" />
      <span className="min-w-0 wrap-break-word">
        Open {label} · {url.host}
      </span>
    </a>
  );
}

function MarkdownImage({ src, alt }: ComponentProps<"img">) {
  const value = typeof src === "string" ? src : undefined;
  if (embedded(value)) {
    return (
      <Image type="image" image={value!} filename={alt || "Image"} status={{ type: "complete" }} />
    );
  }
  return <MediaLink src={value} label="image" />;
}

function MarkdownLink({ href, children }: ComponentProps<"a">) {
  const url = destination(href);
  if (!url) return <span>{children}</span>;
  return (
    <a
      href={url.href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-primary underline underline-offset-2"
      title={url.href}
    >
      {children} <span className="text-xs text-muted-foreground">({url.host})</span>
    </a>
  );
}

const components = { img: MarkdownImage, a: MarkdownLink };

export function ExternalText() {
  return <MarkdownText components={components} />;
}

export const ExternalImage: ImageMessagePartComponent = (part) =>
  embedded(part.image) ? <Image {...part} /> : <MediaLink src={part.image} label="image" />;

// Tool lifecycle updates recognized by the A2A client travel as file parts; display only.
function ToolCard({ data }: { data: string }) {
  const card = decodeToolCard(data);
  if (!card) return null;
  const input = card.input;
  const record = typeof input === "object" && input !== null && !Array.isArray(input);
  return (
    <ToolFallback
      {...({
        type: "tool-call",
        toolCallId: card.id,
        toolName: card.title,
        args: record ? input : {},
        argsText: input === undefined ? "" : JSON.stringify(input, null, 2),
        status:
          card.status === "in_progress"
            ? { type: "running" }
            : card.status === "completed"
              ? { type: "complete" }
              : { type: "incomplete", reason: "error" },
        isError: card.status === "failed",
      } as ComponentProps<typeof ToolFallback>)}
    />
  );
}

export const ExternalFile: FileMessagePartComponent = (part) => {
  if (part.mimeType === TOOL_CARD_MEDIA_TYPE && typeof part.data === "string")
    return <ToolCard data={part.data} />;
  const href =
    typeof part.data === "string" && typeof part.mimeType === "string"
      ? getFileHref(part.data, part.mimeType, part.sourceType)
      : null;
  if (href && /^data:/i.test(href)) return <File {...part} />;
  return <MediaLink src={href ?? undefined} label={part.filename || "attachment"} />;
};
