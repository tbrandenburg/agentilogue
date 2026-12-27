// Opt-in acceptance: production Next.js, real browser and a loopback JSON-RPC A2A streaming agent.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { expect } from "playwright/test";

const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const methods = [];
let release;
const gate = new Promise((done) => (release = done));
let remote = "";
let browser, child, scratch, fixture;

const frame = (result) => `data: ${JSON.stringify({ jsonrpc: "2.0", id: "1", result })}\n\n`;

try {
  fixture = createHttpServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "content-type, a2a-version, a2a-extensions");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    if (req.url === "/.well-known/agent-card.json") {
      res.setHeader("Content-Type", "application/json");
      return res.end(
        JSON.stringify({
          name: "Stream fixture",
          version: "1",
          description: "JSON-RPC streaming fixture",
          capabilities: { streaming: true },
          defaultInputModes: ["text/plain"],
          defaultOutputModes: ["text/plain"],
          skills: [],
          supportedInterfaces: [
            { url: remote + "/rpc", protocolBinding: "JSONRPC", protocolVersion: "1.0" },
          ],
        }),
      );
    }
    let data = "";
    for await (const chunk of req) data += String(chunk);
    methods.push(JSON.parse(data).method);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const task = { id: "t1", contextId: "c1" };
    res.write(frame({ task: { ...task, status: { state: "TASK_STATE_WORKING" } } }));
    res.write(
      frame({
        artifactUpdate: {
          ...{ taskId: "t1", contextId: "c1" },
          artifact: { artifactId: "a", parts: [{ text: "Streamed progress PINEAPPLE" }] },
        },
      }),
    );
    await gate;
    res.write(
      frame({
        artifactUpdate: {
          taskId: "t1",
          contextId: "c1",
          artifact: { artifactId: "d", parts: [{ data: { answer: 42 } }] },
        },
      }),
    );
    res.write(
      frame({
        statusUpdate: {
          ...{ taskId: "t1", contextId: "c1" },
          status: { state: "TASK_STATE_COMPLETED" },
        },
      }),
    );
    res.end();
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  remote = "http://127.0.0.1:" + fixture.address().port;

  scratch = await mkdtemp(join(tmpdir(), "agentilogue-jsonrpc-"));
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((done) => socket.close(done));
  const app = "http://127.0.0.1:" + port;
  const env = { ...process.env, HOME: scratch, NEXT_TELEMETRY_DISABLED: "1" };
  child = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)],
    { env, detached: true, stdio: "ignore" },
  );
  for (let i = 0; ; i++) {
    assert.ok(i < 360, "Production server did not start");
    try {
      if ((await fetch(app, { signal: AbortSignal.timeout(2000) })).ok) break;
    } catch {
      await delay(250);
    }
  }

  browser = await chromium.launch({ headless: true });
  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(app);
  await page.getByRole("combobox", { name: "Run with", exact: true }).click();
  await page.getByRole("option", { name: "Manage External Agents…", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Add agent" }).click();
  await dialog.getByLabel("Protocol").selectOption("a2a");
  await dialog.getByLabel("Name", { exact: true }).fill("Stream E2E");
  await dialog.getByLabel("Server or Agent Card URL").fill(remote + "/.well-known/agent-card.json");
  await dialog.getByRole("button", { name: "Save agent" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("combobox", { name: "Run with", exact: true }).click();
  await page.getByRole("option", { name: "Stream E2E · A2A", exact: true }).click();
  await expect(page.getByText("A2A ready", { exact: true })).toBeVisible();

  await page.getByRole("textbox", { name: "Message input" }).fill("hello");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const reply = page.locator('[data-slot="aui_assistant-message-root"]').first();
  // The terminal event is withheld, so this proves progress is rendered incrementally.
  await expect(reply).toContainText("Streamed progress PINEAPPLE");
  assert.deepEqual(methods, ["SendStreamingMessage"]);
  release();
  await expect(reply).toContainText('"answer": 42');
  await expect(reply).toContainText("Streamed progress PINEAPPLE");
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeVisible();
  assert.deepEqual(methods, ["SendStreamingMessage"], "prompt must be sent exactly once");
  console.log(
    "JSONRPC_STREAM_E2E_OK progress before terminal, data artifact rendered, one request",
  );
} finally {
  release?.();
  await browser?.close();
  if (child?.pid && child.exitCode === null) process.kill(-child.pid, "SIGTERM");
  fixture?.close();
  if (scratch) await rm(scratch, { recursive: true, force: true });
}
