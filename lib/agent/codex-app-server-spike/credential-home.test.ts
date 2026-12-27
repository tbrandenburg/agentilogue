import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { ENV_ALLOWLIST, minimalEnv } from "./client";

const scratch: string[] = [];
const temp = async (prefix: string) => {
  await mkdir("/tmp/opencode", { recursive: true });
  const dir = await mkdtemp(prefix);
  scratch.push(dir);
  return dir;
};

describe("credential ownership", () => {
  after(() =>
    Promise.all(scratch.map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 10 }))),
  );

  it("never forwards ambient credentials to the app-server child", () => {
    process.env.OPENAI_API_KEY = "synthetic-not-a-secret";
    const env = minimalEnv("/tmp/opencode/home");
    delete process.env.OPENAI_API_KEY;
    assert.deepEqual(
      Object.keys(env)
        .filter((key) => key !== "NODE_ENV" && key !== "CODEX_HOME")
        .every((key) => (ENV_ALLOWLIST as readonly string[]).includes(key)),
      true,
    );
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.CODEX_HOME, "/tmp/opencode/home");
  });

  // A synthetic file stands in for auth.json; the helper only copies it.
  for (const [signal, code] of [
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ] as const)
    it(
      `copies with private modes and removes the copy on ${signal}`,
      { timeout: 20_000 },
      async () => {
        const dir = await temp("/tmp/opencode/codex-cred-test-");
        const source = join(dir, "auth.json");
        writeFileSync(source, "synthetic");
        const child = spawn(
          "bun",
          [
            "-e",
            `const { createCredentialHome } = await import(${JSON.stringify(join(import.meta.dirname, "credential-home.ts"))});
           const c = createCredentialHome(${JSON.stringify(source)}, () => {});
           console.log(c.root); setInterval(() => {}, 1000);`,
          ],
          { stdio: ["ignore", "pipe", "inherit"] },
        );
        const [chunk] = (await once(child.stdout, "data")) as [Buffer];
        const root = chunk.toString().trim();
        assert.equal(statSync(root).mode & 0o777, 0o700);
        assert.equal(statSync(join(root, "home/auth.json")).mode & 0o777, 0o600);
        child.kill(signal);
        const [exit] = (await once(child, "exit")) as [number];
        assert.equal(exit, code);
        assert.equal(existsSync(root), false);
        assert.equal(existsSync(source), true, "the original is never touched");
      },
    );

  // The owner waits for children to exit instead of sleeping a fixed time before removing the directory.
  for (const [name, child, expectedMs] of [
    ["a child that ignores SIGTERM for 1.5s", "setTimeout(() => process.exit(0), 1500)", 400],
    ["a child that never exits on SIGTERM (SIGKILL after grace)", "setInterval(() => {}, 1000)", 0],
  ] as const)
    it(`removes the directory only after ${name} is gone`, { timeout: 30_000 }, async () => {
      const dir = await temp("/tmp/opencode/codex-cred-test-");
      const source = join(dir, "auth.json");
      writeFileSync(source, "synthetic");
      const owner = spawn(
        "bun",
        [
          "-e",
          `const { createCredentialHome } = await import(${JSON.stringify(join(import.meta.dirname, "credential-home.ts"))});
           const { stopAndWait } = await import(${JSON.stringify(join(import.meta.dirname, "process-stop.ts"))});
           const { spawn } = await import("node:child_process");
           const kid = spawn("node", ["-e", "process.on('SIGTERM', () => {}); ${child}"], { stdio: "ignore" });
           const c = createCredentialHome(${JSON.stringify(source)}, () => {
             const left = stopAndWait([{ pid: kid.pid }], 2500, 2000);
             if (left.length) throw new Error("child survived");
           });
           console.log(c.root + " " + kid.pid); setInterval(() => {}, 1000);`,
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let stderr = "";
      owner.stderr.on("data", (data: Buffer) => (stderr += data.toString()));
      const [chunk] = (await once(owner.stdout, "data")) as [Buffer];
      const [root, pid] = chunk.toString().trim().split(" ") as [string, string];
      await new Promise((resolve) => setTimeout(resolve, 700)); // child has installed its SIGTERM handler
      const started = Date.now();
      owner.kill("SIGTERM");
      const [exit] = (await once(owner, "exit")) as [number];
      assert.equal(exit, 143, stderr);
      assert.equal(stderr, "", "teardown logged no error");
      assert.equal(existsSync(root), false);
      for (let i = 0; i < 20 && existsSync(`/proc/${pid}`); i += 1)
        await new Promise((resolve) => setTimeout(resolve, 50)); // init reaps the orphan
      assert.equal(existsSync(`/proc/${pid}`), false, "child is gone when the owner exits");
      assert.ok(Date.now() - started >= expectedMs, "waited for the child rather than racing it");
    });
});
