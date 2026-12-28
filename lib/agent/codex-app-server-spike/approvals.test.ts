import assert from "node:assert/strict";
import { it } from "node:test";
import { MAX_PENDING_APPROVALS, createApprovals } from "./approvals";

it("given the pending limit reached by any source, then ask rejects with 429 and nothing is queued", async () => {
  const approvals = createApprovals(5000);
  const first = Array.from({ length: MAX_PENDING_APPROVALS }, (_, i) =>
    approvals.ask({
      kind: i % 2 ? "elicitation" : "app-tool-call",
      prompt: "p",
      server: "s",
    }),
  );
  await assert.rejects(approvals.ask({ kind: "elicitation", prompt: "p", server: "s" }), {
    status: 429,
  });
  assert.equal(approvals.list().length, MAX_PENDING_APPROVALS);
  approvals.denyAll("session-ended");
  assert.equal((await Promise.all(first)).length, MAX_PENDING_APPROVALS);
});
