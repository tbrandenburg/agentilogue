import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { once } from "node:events";
import { chromium, expect } from "playwright/test";

const root = process.cwd();
assert.ok(
  existsSync(resolve(root, ".next/BUILD_ID")),
  "Run bun run build before the ACP browser proof",
);

async function freePort(port) {
  const socket = createServer();
  await new Promise((resolveListen, rejectListen) => {
    socket.once("error", rejectListen);
    socket.listen(port, "127.0.0.1", () => {
      socket.close((error) => (error ? rejectListen(error) : resolveListen()));
    });
  });
}

async function findFreePort() {
  for (const port of Array.from({ length: 60 }, (_, index) => 14461 + index)) {
    try {
      await freePort(port);
      return port;
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "EADDRINUSE")
        continue;
      throw error;
    }
  }
  throw new Error("No free ACP browser-proof port in 14461-14520");
}

const port = await findFreePort();
const origin = `http://127.0.0.1:${port}`;
const scratch = mkdtempSync(join("/tmp/opencode", "agentilogue-acp-selection-"));
const project = resolve(scratch, "project");
mkdirSync(project);
const projectName = basename(root);
const openCodeProjectName = basename(project);
const legacyRecord = JSON.stringify({
  version: 1,
  projectName,
  openCodeProjectName,
  activeId: "legacy-native-session",
  sessions: [
    {
      id: "legacy-native-session",
      title: "Old native conversation",
      projectName,
      openCodeProjectName,
      runTarget: "opencode:native",
      nativeSessionId: "legacy-server-session",
    },
  ],
});

const server = spawn(
  process.execPath,
  [
    resolve(root, "node_modules/next/dist/bin/next"),
    "start",
    "-H",
    "127.0.0.1",
    "-p",
    String(port),
  ],
  {
    cwd: root,
    env: {
      ...process.env,
      HOSTNAME: "127.0.0.1",
      PORT: String(port),
      OPENAI_API_KEY: "",
      OPENCODE_ACP_ENABLED: "1",
      AGENT_TRUSTED_LOCAL: "1",
      OPENCODE_ACP_CWD: project,
    },
    stdio: "inherit",
  },
);
const exited = once(server, "exit");
let browser;

try {
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (server.exitCode !== null) throw new Error("Next.js server exited before becoming ready");
    try {
      const response = await fetch(origin, { signal: AbortSignal.timeout(1000) });
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      await new Promise((done) => setTimeout(done, 250));
    }
  }
  assert.ok(ready, "Next.js server did not become ready");

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const agentPrompts = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/agent" && request.method() === "POST")
      agentPrompts.push(request.method());
  });
  await page.addInitScript(
    `window.sessionStorage.setItem("agentilogue:native-sessions:v1", ${JSON.stringify(legacyRecord)});`,
  );
  await page.goto(origin);
  await expect(page.getByRole("tablist", { name: "Chat sessions" }).getByRole("tab")).toHaveCount(
    1,
  );
  await expect(page.getByText("Old native conversation")).toHaveCount(0);
  await page.waitForFunction(
    () => window.sessionStorage.getItem("agentilogue:native-sessions:v1") === null,
  );
  assert.deepEqual(agentPrompts, [], "Legacy native session triggered an ACP prompt");

  const runWith = page.getByRole("combobox", { name: "Run with" });
  await expect(runWith).toBeVisible();
  await runWith.click();
  const acp = page.getByRole("option", { name: "opencode (ACP)", exact: true });
  await expect(acp).toBeVisible();
  await expect(acp).toBeEnabled();
  await acp.click();
  await expect(runWith).toContainText("opencode (ACP)");
  assert.deepEqual(agentPrompts, [], "Selecting ACP sent a prompt without an explicit action");
  console.log(
    "PASS fresh chat offers OpenCode ACP; legacy native session is ignored without a prompt",
  );
} finally {
  await browser?.close();
  if (server.exitCode === null && server.signalCode === null) {
    server.kill("SIGTERM");
    await Promise.race([exited, new Promise((done) => setTimeout(done, 3000))]);
  }
  if (server.exitCode === null && server.signalCode === null) {
    server.kill("SIGKILL");
    await Promise.race([exited, new Promise((done) => setTimeout(done, 1000))]);
  }
  rmSync(scratch, { recursive: true, force: true });
}
