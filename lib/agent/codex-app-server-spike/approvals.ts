import { randomUUID } from "node:crypto";
import { Denied } from "./policy";

export type Decision = "accept" | "decline";
export type DecidedBy =
  | "user"
  | "timeout"
  | "session-ended"
  | "turn-ended"
  | "unsupported-form"
  | "pending-limit";
export const MAX_PENDING_APPROVALS = 5;

// Data shape follows assistant-ui's tool-call `approval` ({ id, prompt }) plus what a user needs to decide.
export type Approval = {
  id: string;
  kind: "app-tool-call" | "elicitation";
  prompt: string;
  server: string;
  tool?: string | undefined;
  arguments?: unknown;
};

// Per-session pending-approval store. Nothing is ever auto-accepted: an unanswered request is
// declined on timeout or when the session ends, and an id resolves exactly once.
export const createApprovals = (timeoutMs: number) => {
  const open = new Map<
    string,
    {
      approval: Approval;
      settle: (result: { decision: Decision; by: DecidedBy }) => void;
    }
  >();
  return {
    ask: (request: Omit<Approval, "id">) =>
      new Promise<{ decision: Decision; by: DecidedBy }>((resolve) => {
        if (open.size >= MAX_PENDING_APPROVALS) throw new Denied("too many pending approvals", 429);
        const id = randomUUID();
        const timer = setTimeout(() => settle({ decision: "decline", by: "timeout" }), timeoutMs);
        const settle = (result: { decision: Decision; by: DecidedBy }) => {
          clearTimeout(timer);
          open.delete(id);
          resolve(result);
        };
        open.set(id, { approval: { id, ...request }, settle });
      }),
    list: (): Approval[] => [...open.values()].map((entry) => entry.approval),
    resolve: (id: string, decision: Decision) => {
      const entry = open.get(id);
      if (!entry) throw new Denied("approval unknown or already resolved", 409);
      entry.settle({ decision, by: "user" });
    },
    denyAll: (by: DecidedBy, kind?: Approval["kind"]) =>
      [...open.values()]
        .filter((entry) => !kind || entry.approval.kind === kind)
        .forEach((entry) => entry.settle({ decision: "decline", by })),
  };
};
export type Approvals = ReturnType<typeof createApprovals>;
