import assert from "node:assert/strict";
import { it } from "node:test";
import { discardRetiredNativeSessions } from "./retired-native-session-storage";

it("discards legacy native mappings without reading or replaying their contents", () => {
  const removed: string[] = [];
  discardRetiredNativeSessions({
    removeItem: (key) => removed.push(key),
  });

  assert.deepEqual(removed, ["agentilogue:native-sessions:v1"]);
});
