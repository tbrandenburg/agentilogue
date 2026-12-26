import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

it(
  "closes the v2 HTTP event stream through its signal lifecycle under Node",
  { timeout: 20_000 },
  () => {
    const result = spawnSync(
      "node",
      [
        "--test",
        "--test-reporter=tap",
        fileURLToPath(new URL("./native-events-runtime.mjs", import.meta.url)),
      ],
      {
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", NODE_ENV: "test" },
        timeout: 15_000,
      },
    );
    assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /# pass 1\b/);
    assert.match(result.stdout, /# fail 0\b/);
  },
);
