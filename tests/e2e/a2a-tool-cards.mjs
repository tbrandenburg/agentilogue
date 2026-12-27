// Opt-in acceptance: production Next.js, real browser and a loopback JSON-RPC agent streaming tool-call updates.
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
    const ids = { taskId: "t1", contextId: "c1" };
    const tool = (id, status, text) =>
      frame({
        statusUpdate: {
          ...ids,
          status: {
            state: "TASK_STATE_WORKING",
            message: {
              messageId: `${id}-${status}`,
              role: "ROLE_AGENT",
              parts: [
                { text },
                { data: { toolCall: { id, kind: "execute", status, title: "execute" } } },
              ],
            },
          },
        },
      });
    res.write(
      frame({ task: { id: "t1", contextId: "c1", status: { state: "TASK_STATE_WORKING" } } }),
    );
    res.write(tool("call-a", "in_progress", "Running execute"));
    res.write(tool("call-b", "in_progress", "Running execute"));
    res.write(tool("call-a", "completed", "Finished execute"));
    await gate;
    res.write(tool("call-b", "failed", "Failed execute"));
    res.write(
      frame({
        artifactUpdate: {
          ...ids,
          artifact: {
            artifactId: "a",
            parts: [
              {
                text: `Final answer PINEAPPLE\n\n${Array.from(
                  { length: 120 },
                  (_, index) =>
                    `Response detail ${index + 1}: A2A fixture content for viewport overflow.`,
                ).join("\n\n")}`,
                mediaType: "text/plain",
              },
            ],
          },
        },
      }),
    );
    res.write(frame({ statusUpdate: { ...ids, status: { state: "TASK_STATE_COMPLETED" } } }));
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
  await dialog.getByLabel("Name", { exact: true }).fill("Tool E2E");
  await dialog.getByLabel("Server or Agent Card URL").fill(remote + "/.well-known/agent-card.json");
  await dialog.getByRole("button", { name: "Save agent" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("combobox", { name: "Run with", exact: true }).click();
  await page.getByRole("option", { name: "Tool E2E · A2A", exact: true }).click();
  await expect(page.getByText("A2A ready", { exact: true })).toBeVisible();

  await page.getByRole("textbox", { name: "Message input" }).fill("hello");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const reply = page.locator('[data-slot="aui_assistant-message-root"]').first();
  // The run is held open, so cards must already show while working, without raw payload JSON.
  await expect(reply).toContainText("execute");
  await expect(reply).not.toContainText("toolCall");
  await expect(reply).not.toContainText("Running execute");
  release();
  await expect(reply).toContainText("Final answer PINEAPPLE");
  const viewport = page.locator('[data-slot="aui_thread-viewport"]');
  await expect
    .poll(() => viewport.evaluate((element) => element.scrollHeight > element.clientHeight))
    .toBe(true);
  assert.equal(await reply.getByText("execute", { exact: true }).count(), 2, "one card per call");
  await expect(reply).not.toContainText("toolCall");
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeVisible();
  await viewport.hover();
  await expect
    .poll(() =>
      viewport.evaluate(
        (element) => getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundColor,
      ),
    )
    .not.toBe("rgba(0, 0, 0, 0)");
  const keyboardFocusable = await viewport.evaluate((element) => element.tabIndex >= 0);
  if (keyboardFocusable) {
    await page.keyboard.press("Tab");
    await expect(viewport).toBeFocused();
    await expect
      .poll(() =>
        viewport.evaluate(
          (element) => getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundColor,
        ),
      )
      .not.toBe("rgba(0, 0, 0, 0)");
  }
  await page.mouse.wheel(0, 700);
  await expect(viewport).toHaveAttribute("data-scrolling", "true");
  await expect(viewport).toHaveAttribute("data-scrolling", "false", { timeout: 2_000 });
  assert.deepEqual(methods, ["SendStreamingMessage"], "prompt must be sent exactly once");
  await page.screenshot({ path: ".playwright-mcp/a2a-tool-cards.png" });
  console.log(
    `A2A_TOOL_CARDS_E2E_OK two cards and long final answer; viewport overflow, hover thumb, ${
      keyboardFocusable ? "keyboard focus" : "viewport not keyboard-focusable"
    }, transient scrollbar state`,
  );
} finally {
  release?.();
  await browser?.close();
  if (child?.pid && child.exitCode === null) process.kill(-child.pid, "SIGTERM");
  fixture?.close();
  if (scratch) await rm(scratch, { recursive: true, force: true });
}
