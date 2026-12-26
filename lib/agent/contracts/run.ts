/**
 * Provider-neutral agent domain. These events are an internal application
 * observation model, NOT an ACP/AG-UI/A2A wire protocol. Native payloads must
 * be translated and redacted before they enter this model.
 */
import { z } from "zod";
import {
  ConversationIdSchema,
  MessageIdSchema,
  PermissionIdSchema,
  ProviderSessionIdSchema,
  RunIdSchema,
  ToolCallIdSchema,
} from "./identifiers";

// MIME inputs are bare type/subtype values; parameters are intentionally unsupported.
const MimeTypeSchema = z
  .string()
  .max(128)
  .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+\/[!#$%&'*+.^_`|~0-9A-Za-z-]+$/);

export const AgentInputSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string().min(1).max(65_536) }),
  z.strictObject({
    type: z.literal("file"),
    fileId: z.string().min(1).max(256),
    mimeType: MimeTypeSchema,
  }),
]);
export type AgentInput = z.infer<typeof AgentInputSchema>;

export const SessionConfigOptionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    id: z.string().min(1).max(256),
    name: z.string().min(1).max(512),
    description: z.string().max(2048).optional(),
    category: z.string().max(128).optional(),
    type: z.literal("select"),
    currentValue: z.string().min(1).max(256),
    options: z.array(
      z.strictObject({
        value: z.string().min(1).max(256),
        name: z.string().min(1).max(512),
        description: z.string().max(2048).optional(),
      }),
    ),
  }),
  z.strictObject({
    id: z.string().min(1).max(256),
    name: z.string().min(1).max(512),
    description: z.string().max(2048).optional(),
    category: z.string().max(128).optional(),
    type: z.literal("boolean"),
    currentValue: z.boolean(),
  }),
]);
export type SessionConfigOption = Readonly<z.infer<typeof SessionConfigOptionSchema>>;

/**
 * Capabilities describe the *configured integration*, not protocol branding.
 * "durable" is only true when the application has implemented persistence.
 */
export const AgentCapabilitiesSchema = z.strictObject({
  input: z.strictObject({ text: z.literal(true), files: z.boolean() }),
  interactions: z.strictObject({ permissions: z.boolean(), questions: z.boolean() }),
  session: z.strictObject({
    continuation: z.boolean(),
    coldReattach: z.boolean(),
    modelSelection: z.boolean(),
    agentSelection: z.boolean(),
  }),
  observation: z.strictObject({
    live: z.literal(true),
    reconnect: z.enum(["none", "same-process", "durable"]),
    toolUpdates: z.boolean(),
    reasoning: z.boolean(),
  }),
  cancellation: z.boolean(),
});
export type AgentCapabilities = Readonly<z.infer<typeof AgentCapabilitiesSchema>>;

export const PermissionOptionSchema = z.strictObject({
  id: z.string().min(1).max(256),
  label: z.string().min(1).max(512),
  intent: z.enum(["allow", "deny", "other"]),
});
export type PermissionOption = Readonly<z.infer<typeof PermissionOptionSchema>>;

export const PermissionRequestSchema = z
  .strictObject({
    id: PermissionIdSchema,
    toolCallId: ToolCallIdSchema.optional(),
    title: z.string().min(1).max(1024),
    options: z.array(PermissionOptionSchema).min(1).max(32),
  })
  .refine(
    (permission) =>
      new Set(permission.options.map((option) => option.id)).size === permission.options.length,
    {
      message: "Permission option IDs must be unique",
      path: ["options"],
    },
  );
export type PermissionRequest = Readonly<z.infer<typeof PermissionRequestSchema>>;

/** Only one of the native request's currently offered option IDs is valid. */
export const PermissionDecisionSchema = z.strictObject({
  permissionId: PermissionIdSchema,
  optionId: z.string().min(1).max(256),
});
export type PermissionDecision = Readonly<z.infer<typeof PermissionDecisionSchema>>;

const SuccessOutcomeSchema = z.strictObject({ kind: z.literal("success") });
const CancelledOutcomeSchema = z.strictObject({ kind: z.literal("cancelled") });
const StoppedOutcomeSchema = z.strictObject({
  kind: z.literal("stopped"),
  reason: z.enum(["max_tokens", "max_turn_requests", "refusal"]),
});
const FailedOutcomeSchema = z.strictObject({
  kind: z.literal("failed"),
  message: z.string().min(1).max(2048),
});
const UnknownOutcomeSchema = z.strictObject({
  kind: z.literal("unknown"),
  message: z.string().min(1).max(2048),
});
const ConfirmedOutcomeSchema = z.discriminatedUnion("kind", [
  SuccessOutcomeSchema,
  CancelledOutcomeSchema,
  StoppedOutcomeSchema,
  FailedOutcomeSchema,
]);
export const RunOutcomeSchema = z.discriminatedUnion("kind", [
  SuccessOutcomeSchema,
  CancelledOutcomeSchema,
  StoppedOutcomeSchema,
  FailedOutcomeSchema,
  UnknownOutcomeSchema,
]);
export type RunOutcome = Readonly<z.infer<typeof RunOutcomeSchema>>;

export const ToolStatusSchema = z.enum(["pending", "running", "completed", "failed"]);
export type ToolStatus = z.infer<typeof ToolStatusSchema>;

/**
 * Deltas append; tool updates merge by toolCallId. An omitted patch field
 * means unchanged. The UI must never re-execute a provider-owned tool.
 */
export const AgentRunEventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("message.delta"),
    messageId: MessageIdSchema,
    segmentId: z.string().min(1).max(256),
    channel: z.enum(["assistant", "reasoning"]),
    text: z.string().min(1),
  }),
  z.strictObject({
    type: z.literal("tool.updated"),
    toolCallId: ToolCallIdSchema,
    title: z.string().min(1).max(1024).optional(),
    status: ToolStatusSchema.optional(),
    summary: z.string().max(8192).optional(),
  }),
  z.strictObject({ type: z.literal("permission.requested"), permission: PermissionRequestSchema }),
  z.strictObject({ type: z.literal("permission.resolved"), permissionId: PermissionIdSchema }),
  z.strictObject({
    type: z.literal("session.bound"),
    providerSessionId: ProviderSessionIdSchema,
    configOptions: z.array(SessionConfigOptionSchema),
  }),
  z.strictObject({ type: z.literal("run.finished"), outcome: RunOutcomeSchema }),
]);
export type AgentRunEvent = Readonly<z.infer<typeof AgentRunEventSchema>>;

export const RunMessageSchema = z.strictObject({
  id: MessageIdSchema,
  segmentId: z.string().min(1).max(256),
  channel: z.enum(["assistant", "reasoning"]),
  text: z.string(),
});
export type RunMessage = Readonly<z.infer<typeof RunMessageSchema>>;

/** Ordered references to materialized text segments and tool calls. */
export const RunPartSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("message"),
    messageId: MessageIdSchema,
    segmentId: z.string().min(1).max(256),
  }),
  z.strictObject({ type: z.literal("tool"), toolCallId: ToolCallIdSchema }),
]);
export type RunPart = Readonly<z.infer<typeof RunPartSchema>>;

export const RunToolSchema = z.strictObject({
  id: ToolCallIdSchema,
  title: z.string().min(1).max(1024).optional(),
  status: ToolStatusSchema.optional(),
  summary: z.string().max(8192).optional(),
});
export type RunTool = Readonly<z.infer<typeof RunToolSchema>>;

/** Materialized state through lastSequence, NOT an unbounded event log. */
const SnapshotBaseSchema = z.strictObject({
  runId: RunIdSchema,
  conversationId: ConversationIdSchema,
  providerSessionId: ProviderSessionIdSchema.optional(),
  configOptions: z.array(SessionConfigOptionSchema).default([]),
  lastSequence: z.number().int().nonnegative(),
  messages: z.array(RunMessageSchema),
  tools: z.array(RunToolSchema),
  parts: z.array(RunPartSchema),
  pendingPermissions: z.array(PermissionRequestSchema),
});

/** Running snapshots have no outcome; terminal/unknown states require one. */
export const RunSnapshotSchema = z
  .discriminatedUnion("phase", [
    SnapshotBaseSchema.extend({ phase: z.literal("running") }),
    SnapshotBaseSchema.extend({
      phase: z.literal("finished"),
      outcome: ConfirmedOutcomeSchema,
    }),
    SnapshotBaseSchema.extend({
      phase: z.literal("unknown"),
      outcome: UnknownOutcomeSchema,
    }),
  ])
  .superRefine((snapshot, context) => {
    const addUniquenessIssue = (path: string, label: string, values: readonly string[]) => {
      if (new Set(values).size !== values.length) {
        context.addIssue({ code: "custom", message: `${label} must be unique`, path: [path] });
      }
    };
    addUniquenessIssue(
      "messages",
      "Message segment keys",
      snapshot.messages.map((message) => JSON.stringify([message.id, message.segmentId])),
    );
    addUniquenessIssue(
      "tools",
      "Tool IDs",
      snapshot.tools.map((tool) => tool.id),
    );
    addUniquenessIssue(
      "pendingPermissions",
      "Pending permission IDs",
      snapshot.pendingPermissions.map((permission) => permission.id),
    );

    if (snapshot.phase !== "running" && snapshot.pendingPermissions.length > 0) {
      context.addIssue({
        code: "custom",
        message: "Terminal snapshots cannot retain pending permissions",
        path: ["pendingPermissions"],
      });
    }

    const messageKeys = new Set(
      snapshot.messages.map((message) => JSON.stringify([message.id, message.segmentId])),
    );
    const messagePartKeys = snapshot.parts
      .filter((part) => part.type === "message")
      .map((part) => JSON.stringify([part.messageId, part.segmentId]));
    const toolIds = new Set(snapshot.tools.map((tool) => tool.id));
    const toolPartIds = snapshot.parts
      .filter((part) => part.type === "tool")
      .map((part) => part.toolCallId);
    if (
      messageKeys.size !== messagePartKeys.length ||
      new Set(messagePartKeys).size !== messagePartKeys.length ||
      messagePartKeys.some((key) => !messageKeys.has(key)) ||
      toolIds.size !== toolPartIds.length ||
      new Set(toolPartIds).size !== toolPartIds.length ||
      toolPartIds.some((id) => !toolIds.has(id))
    ) {
      context.addIssue({
        code: "custom",
        message: "Snapshot parts must reference each message segment and tool exactly once",
        path: ["parts"],
      });
    }
  });
export type RunSnapshot = Readonly<z.infer<typeof RunSnapshotSchema>>;

export const RunObservationSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("snapshot"), snapshot: RunSnapshotSchema }),
  z.strictObject({
    type: z.literal("event"),
    sequence: z.number().int().positive(),
    event: AgentRunEventSchema,
  }),
]);
export type RunObservation = Readonly<z.infer<typeof RunObservationSchema>>;

/** A local control receipt is not a native terminal outcome. */
export type ControlReceipt = "dispatched" | "already-ended";
