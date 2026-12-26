// Opt-in live acceptance: production Next.js, real browser and public A2A agent.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { expect } from "playwright/test";

const security = process.argv.includes("--security");
let remote = "https://heym.run";
const output = resolve(security ? "e2e-artifacts/security" : "e2e-artifacts/heym");
const prefix = "/api/agent-proxy/";
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const timeout = 90_000;
const prompts = ["Heym", "agent", "zz-agentilogue-e2e-no-matching-result-zz"];
const summary = { status: "failed", turns: [], contextChecks: 0, pageErrors: 0, screenshots: [] };
let browser, page, child, scratch, log, fixture;
const probeRequests = [];

await mkdir(output, { recursive: true });

async function screenshot(name) {
  await page.screenshot({ path: join(output, name + ".png"), animations: "disabled" });
  summary.screenshots.push(name + ".png");
}

async function stop() {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  process.kill(-child.pid, "SIGTERM");
  await Promise.race([exited, delay(3000)]);
  if (child.exitCode === null && child.signalCode === null) {
    process.kill(-child.pid, "SIGKILL");
    await exited;
  }
}

function target(url) {
  const path = new URL(url).pathname.slice(prefix.length);
  const [encoded, ...rest] = path.split("/");
  const base = new URL(Buffer.from(encoded, "base64url").toString("utf8"));
  if (rest.length) base.pathname = base.pathname.replace(/\/$/, "") + "/" + rest.join("/");
  return base;
}

try {
  await access(".next/BUILD_ID");
  if (security) {
    fixture = createHttpServer(async (req, res) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Headers", "content-type, a2a-version, a2a-extensions");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      if (req.method === "OPTIONS") return res.writeHead(204).end();
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/.well-known/agent-card.json") {
        return res.end(
          JSON.stringify({
            name: "Security fixture",
            version: "1",
            description: "Local regression fixture",
            capabilities: { streaming: false },
            defaultInputModes: ["text/plain"],
            defaultOutputModes: ["text/plain"],
            skills: [],
            supportedInterfaces: [
              { url: remote + "/rpc", protocolBinding: "JSONRPC", protocolVersion: "1.0" },
            ],
          }),
        );
      }
      if (req.url === "/probe") return res.writeHead(200).end("{}");
      let data = "";
      for await (const chunk of req) data += String(chunk);
      const rpc = JSON.parse(data);
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            message: {
              messageId: "fixture-reply",
              role: "ROLE_AGENT",
              parts: [
                {
                  text:
                    "Security fixture response\n\n![tracking image](" +
                    remote +
                    "/probe)\n\n![relative image](/security-e2e-probe)\n\n[External link](https://example.com)",
                },
                { url: remote + "/probe", mediaType: "image/png" },
                { url: remote + "/probe", mediaType: "audio/mpeg", filename: "audio" },
              ],
            },
          },
        }),
      );
    });
    fixture.listen(0, "127.0.0.1");
    await once(fixture, "listening");
    remote = "http://127.0.0.1:" + fixture.address().port;
  }
  const cardUrl = remote + "/.well-known/agent-card.json";
  // A direct, read-only preflight distinguishes an unavailable third-party service
  // from a proxy regression. Never silently report a skipped live check as passed.
  let preflight;
  try {
    preflight = await fetch(cardUrl, { signal: AbortSignal.timeout(10_000), redirect: "error" });
  } catch {
    summary.status = "external-unavailable";
    throw new Error("Heym Agent Card preflight failed (external network/service)");
  }
  if (!preflight.ok) {
    summary.status = "external-unavailable";
    throw new Error("Heym Agent Card preflight HTTP " + preflight.status);
  }
  const card = await preflight.json();
  assert.ok(card.name, "Heym Agent Card must have a name");

  scratch = await mkdtemp(join(tmpdir(), "agentilogue-heym-"));
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((done) => socket.close(done));
  const app = "http://127.0.0.1:" + port;
  const env = Object.fromEntries(
    ["PATH", "LANG", "LC_ALL", "LD_LIBRARY_PATH"]
      .filter((key) => process.env[key])
      .map((key) => [key, process.env[key]]),
  );
  Object.assign(env, {
    HOME: scratch,
    XDG_CONFIG_HOME: join(scratch, "config"),
    XDG_DATA_HOME: join(scratch, "data"),
    XDG_CACHE_HOME: join(scratch, "cache"),
    NEXT_TELEMETRY_DISABLED: "1",
  });
  // Keep service output in the disposable directory, not in uploaded artifacts.
  log = createWriteStream(join(scratch, "next.log"));
  child = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)],
    { env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  let startupError;
  child.on("error", (error) => (startupError = error));
  const deadline = Date.now() + 90_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (startupError) throw startupError;
    assert.equal(child.exitCode, null, "Next.js exited during startup");
    try {
      ready = (await fetch(app, { signal: AbortSignal.timeout(2000) })).ok;
      if (ready) break;
    } catch {
      // Retry only startup, never a user message.
    }
    await delay(250);
  }
  assert.ok(ready, "Production server did not start");
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const sends = [];
  let directRequests = 0;
  page.on("pageerror", () => summary.pageErrors++);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === remote) directRequests++;
    if (url.pathname === "/probe" || url.pathname === "/security-e2e-probe")
      probeRequests.push(url.pathname);
    if (url.origin === app && url.pathname.startsWith(prefix) && request.method() === "POST") {
      sends.push(request);
    }
  });

  await page.goto(app);
  await screenshot("00a-startup");
  const runWith = page.getByRole("combobox", { name: "Run with", exact: true });
  await expect(runWith).toBeEnabled();
  await runWith.click();
  await page.getByRole("option", { name: "Manage External Agents…", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName("External agents");
  await expect(dialog.getByText("No external agents yet")).toBeVisible();
  await screenshot("00b-agents-dialog");
  await dialog.getByRole("button", { name: "Add agent" }).click();
  await expect(dialog).toHaveAccessibleName("Add agent");
  await dialog.getByLabel("Protocol").selectOption("a2a");
  await dialog.getByLabel("Name", { exact: true }).fill("Heym E2E");
  await dialog.getByLabel("Server or Agent Card URL").fill(cardUrl);
  await expect(dialog.getByLabel("Authentication")).toHaveValue("none");
  await screenshot("00c-agent-configuration");
  await dialog.getByRole("button", { name: "Save agent" }).click();
  await expect(dialog).toHaveAccessibleName("External agents");
  await expect(dialog.getByText("Heym E2E", { exact: true })).toBeVisible();
  await expect(dialog.getByText(cardUrl, { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Edit Heym E2E" })).toBeEnabled();
  await screenshot("00d-agent-saved");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.getByRole("combobox", { name: "Run with", exact: true }).click();
  const heym = page.getByRole("option", { name: "Heym E2E · A2A", exact: true });
  await expect(
    page.getByRole("option", { name: "Manage External Agents…", exact: true }),
  ).toBeVisible();
  await expect(heym).toBeVisible();
  await expect(page.getByRole("group", { name: "External agents" })).toBeVisible();
  const popup = page.getByRole("listbox");
  const bounds = await popup.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(bounds && viewport, "Runtime popup has measurable bounds");
  assert.ok(bounds.y >= 8 && bounds.y + bounds.height <= viewport.height - 8);
  assert.ok(bounds.x >= 8 && bounds.x + bounds.width <= viewport.width - 8);
  await screenshot("00e-runtime-selection");
  const discovery = page.waitForResponse(
    (response) =>
      (security ? response.url() === cardUrl : response.url().startsWith(app + prefix)) &&
      response.request().method() === "GET",
    { timeout: 15_000 },
  );
  await heym.click();
  const discovered = await discovery;
  assert.equal(discovered.status(), 200);
  assert.equal(security ? discovered.url() : target(discovered.url()).href, cardUrl);
  assert.equal((await discovered.json()).name, card.name);
  await expect(page.getByText("A2A ready", { exact: true })).toBeVisible();
  await screenshot("01-ready");

  const composer = page.getByRole("textbox", { name: "Message input" });
  const send = page.getByRole("button", { name: "Send message", exact: true });
  const users = page.locator('[data-slot="aui_user-message-root"]');
  const assistants = page.locator('[data-slot="aui_assistant-message-root"]');
  if (security) {
    await composer.fill("Check remote content");
    await send.click();
    await expect(assistants.first()).toContainText("Security fixture response");
    await expect(assistants.first().getByText("Blocked media URL")).toBeVisible();
    await expect(assistants.first().getByRole("link", { name: /Open image/ })).toHaveCount(2);
    await expect(assistants.first().getByRole("link", { name: /Open audio/ })).toBeVisible();
    const link = assistants.first().getByRole("link", { name: /External link/ });
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect(send).toBeVisible({ timeout });
    assert.deepEqual(probeRequests, [], "External media must not generate browser requests");
    assert.equal(summary.pageErrors, 0);
    await screenshot("02-security");
    summary.status = "passed";
    console.log("SECURITY_E2E_OK no automatic media requests");
  } else {
    const ids = new Set();
    let contextId;
    for (const [index, prompt] of prompts.entries()) {
      await expect(composer).toBeEnabled();
      await composer.fill(prompt);
      await expect(send).toBeEnabled();
      const responsePromise = page.waitForResponse(
        (response) =>
          response.url().startsWith(app + prefix) && response.request().method() === "POST",
        { timeout },
      );
      await send.click();
      const response = await responsePromise;
      const request = response.request();
      assert.equal(target(request.url()).origin, remote);
      const rpc = request.postDataJSON();
      assert.equal(rpc.method, "SendMessage");
      const message = rpc.params.message;
      assert.ok(message.messageId && !ids.has(message.messageId), "Unique message identity");
      ids.add(message.messageId);
      assert.ok(
        message.parts.some((part) => part.text === prompt),
        "Expected turn sent",
      );
      if (contextId) {
        assert.equal(message.contextId, contextId, "A2A context carried into the next turn");
        summary.contextChecks++;
      }
      assert.equal(response.status(), 200);
      const body = await response.json();
      assert.ok(!body.error && body.result, "Expected successful JSON-RPC result");
      const result = body.result.task ?? body.result.message ?? body.result;
      contextId = result.contextId ?? result.context_id ?? contextId;
      await expect(users).toHaveCount(index + 1);
      await expect(users.nth(index)).toContainText(prompt);
      await expect(assistants).toHaveCount(index + 1, { timeout });
      await expect(
        assistants.nth(index).locator('[data-slot="aui_assistant-message-content"]'),
      ).toContainText(/\S/, { timeout });
      // The public search agent can legitimately return zero matches. Verify that
      // either result state is rendered as readable text, not its raw envelope.
      await expect(assistants.nth(index)).toContainText(/No results found|\d+ results?/, {
        timeout,
      });
      await expect(assistants.nth(index)).not.toContainText('"results":');
      await expect(send).toBeVisible({ timeout });
      await expect(composer).toBeEnabled();
      await expect(page.getByText("Backend outcome unknown", { exact: true })).toHaveCount(0);
      assert.equal(sends.length, index + 1, "Exactly one POST per turn");
      summary.turns.push({
        turn: index + 1,
        status: response.status(),
        context: Boolean(contextId),
      });
      await screenshot("0" + (index + 2) + "-turn");
    }
    for (const [index, prompt] of prompts.entries()) {
      await expect(users.nth(index)).toContainText(prompt);
      await expect(assistants.nth(index)).toContainText(/\S/);
    }
    assert.equal(sends.length, prompts.length);
    assert.equal(directRequests, 0, "Browser must use the same-origin proxy");
    assert.equal(summary.pageErrors, 0, "No uncaught browser errors");
    await expect(page.locator(".aui-message-error-root")).toHaveCount(0);
    await page.getByRole("combobox", { name: "Run with", exact: true }).click();
    await page.getByRole("option", { name: "Manage External Agents…", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "External agents" })).toBeVisible();
    await page.keyboard.press("Escape");
    summary.status = "passed";
    console.log("E2E_OK three live Heym turns; context checks: " + summary.contextChecks);
  }
} catch (error) {
  if (page) await screenshot("failure").catch(() => {});
  throw error;
} finally {
  try {
    await browser?.close();
  } finally {
    try {
      await stop();
    } finally {
      fixture?.closeAllConnections();
      fixture?.close();
      log?.end();
      if (scratch) await rm(scratch, { recursive: true, force: true });
      await writeFile(join(output, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
    }
  }
}
