// Real browser proof for external-agent management through a non-loopback HTTPS origin.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { expect } from "playwright/test";

const host = "agentilogue.test";
const remote = "https://heym.run";
const connectionKey = "agentilogue:agent-connections:v1";
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const findPort = async () => {
  const server = createNetServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
};
const cardUrl = `${remote}/.well-known/agent-card.json`;
const preflight = await fetch(cardUrl, { signal: AbortSignal.timeout(10_000) });
assert.equal(preflight.status, 200, "public Heym Agent Card preflight");
assert.ok((await preflight.json()).name, "public Heym Agent Card has a name");

const scratch = await mkdtemp(join(tmpdir(), "agentilogue-origin-e2e-"));
const cert = join(scratch, "origin.crt");
const key = join(scratch, "origin.key");
const appPort = await findPort();
const originPort = await findPort();
const origin = `https://${host}:${originPort}`;
const app = `http://127.0.0.1:${appPort}`;
const buildId = (await readFile(".next/BUILD_ID", "utf8")).trim();
let next;
let browser;
let proxy;
const forwardedOrigins = [];

const stopNext = async () => {
  if (!next?.pid || next.exitCode !== null || next.signalCode !== null) return;
  const exited = once(next, "exit");
  process.kill(-next.pid, "SIGTERM");
  await Promise.race([exited, pause(3000)]);
  if (next.exitCode === null && next.signalCode === null) {
    process.kill(-next.pid, "SIGKILL");
    await exited;
  }
};

try {
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      `/CN=${host}`,
      "-addext",
      `subjectAltName=DNS:${host}`,
    ],
    { stdio: "ignore" },
  );

  const env = { ...process.env, AGENT_TRUSTED_APP_ORIGIN: origin };
  next = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(appPort)],
    { detached: true, stdio: "ignore", env },
  );
  next.on("error", (error) => {
    throw error;
  });

  proxy = createHttpsServer(
    { key: await readFile(key), cert: await readFile(cert) },
    (request, response) => {
      if (request.method === "POST" && request.url?.startsWith("/api/agent-proxy/"))
        forwardedOrigins.push({ host: request.headers.host, origin: request.headers.origin });
      const forwarded = httpRequest(
        {
          hostname: "127.0.0.1",
          port: appPort,
          method: request.method,
          path: request.url,
          headers: {
            ...request.headers,
            host: `${host}:${originPort}`,
            "x-forwarded-host": `${host}:${originPort}`,
            "x-forwarded-proto": "https",
          },
        },
        (upstream) => {
          response.writeHead(upstream.statusCode ?? 502, upstream.headers);
          upstream.pipe(response);
        },
      );
      forwarded.on("error", () => {
        if (!response.headersSent) response.writeHead(502);
        response.end();
      });
      request.pipe(forwarded);
    },
  );
  proxy.listen(originPort, "127.0.0.1");
  await once(proxy, "listening");

  let ready = false;
  const startupDeadline = Date.now() + 90_000;
  while (Date.now() < startupDeadline) {
    if (next.exitCode !== null) throw new Error("Next.js exited during startup");
    try {
      ready = (await fetch(app, { signal: AbortSignal.timeout(2000) })).ok;
      if (ready) break;
    } catch {
      await pause(250);
    }
  }
  assert.ok(ready, "production Next.js app started");

  browser = await chromium.launch({
    headless: true,
    args: [`--host-resolver-rules=MAP ${host} 127.0.0.1`],
  });
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 393, height: 852 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors = [];
  const proxyPosts = [];
  const proxyResponses = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.origin === origin &&
      url.pathname.startsWith("/api/agent-proxy/") &&
      request.method() === "POST"
    )
      proxyPosts.push(request);
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.origin === origin && url.pathname.startsWith("/api/agent-proxy/"))
      proxyResponses.push({ method: response.request().method(), status: response.status() });
  });

  await page.goto(origin);
  assert.equal(new URL(page.url()).origin, origin);
  const picker = page.getByRole("combobox", { name: "Run with", exact: true });
  await expect(picker).toBeEnabled();
  await picker.click();
  await expect(
    page.getByRole("option", { name: "Manage External Agents…", exact: true }),
  ).toBeVisible();
  await page.getByRole("option", { name: "Manage External Agents…", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName("External agents");
  await expect(dialog.getByText("No external agents yet")).toBeVisible();

  await dialog.getByRole("button", { name: "Add agent" }).click();
  await expect(dialog).toHaveAccessibleName("Add agent");
  await dialog.getByLabel("Protocol").selectOption("a2a");
  await dialog.getByLabel("Name", { exact: true }).fill("Heym Origin E2E");
  await dialog.getByLabel("Server or Agent Card URL").fill(cardUrl);
  await dialog.getByRole("button", { name: "Save agent" }).click();
  await expect(dialog).toHaveAccessibleName("External agents");
  await expect(dialog.getByText("Heym Origin E2E", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Edit Heym Origin E2E" }).click();
  await expect(dialog).toHaveAccessibleName("Edit agent");
  await dialog.getByLabel("Name", { exact: true }).fill("Heym Origin E2E Edited");
  await dialog.getByRole("button", { name: "Save agent" }).click();
  await expect(dialog.getByText("Heym Origin E2E Edited", { exact: true })).toBeVisible();

  await dialog.getByRole("button", { name: "Add agent" }).click();
  await dialog.getByLabel("Name", { exact: true }).fill("Remove me");
  await dialog.getByRole("button", { name: "Save agent" }).click();
  await expect(dialog.getByText("Remove me", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Remove Remove me" }).click();
  await expect(dialog.getByText("Remove me", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  const stored = await page.evaluate(
    (storageKey) => localStorage.getItem(storageKey),
    connectionKey,
  );
  assert.ok(stored, "agent profile persisted in localStorage");
  assert.doesNotMatch(stored, /bearer|token|password|secret|credential/i);
  const profiles = JSON.parse(stored);
  assert.equal(profiles.length, 1);
  assert.deepEqual(Object.keys(profiles[0]).sort(), ["authType", "id", "name", "protocol", "url"]);
  assert.equal(profiles[0].authType, "none");
  await page.reload();
  await expect(picker).toBeEnabled();
  await picker.click();
  const selectedAgent = page.getByRole("option", {
    name: "Heym Origin E2E Edited · A2A",
    exact: true,
  });
  await expect(selectedAgent).toBeVisible();
  await selectedAgent.click();
  await expect
    .poll(() => page.getByText("A2A ready", { exact: true }).count(), {
      message: `A2A discovery should succeed through the test-origin proxy; responses: ${JSON.stringify(proxyResponses)}`,
    })
    .toBe(1);

  const composer = page.getByRole("textbox", { name: "Message input" });
  await composer.fill("Reply with a short greeting for this browser-origin test.");
  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().startsWith(`${origin}/api/agent-proxy/`) &&
      response.request().method() === "POST",
    { timeout: 90_000 },
  );
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const response = await responsePromise;
  assert.equal(response.status(), 200, "same-origin proxy returned HTTP 200");
  assert.deepEqual(forwardedOrigins, [{ host: `${host}:${originPort}`, origin }]);
  const rpc = await response.json();
  assert.ok(rpc.result?.task ?? rpc.result?.message, "public Heym returned a successful A2A reply");
  await expect(page.locator('[data-slot="aui_assistant-message-root"]')).toContainText(/\S/, {
    timeout: 90_000,
  });
  assert.equal(proxyPosts.length, 1, "one browser request traversed /api/agent-proxy");

  await picker.click();
  await expect(
    page.getByRole("option", { name: "Manage External Agents…", exact: true }),
  ).toBeVisible();
  await page.getByRole("option", { name: "Manage External Agents…", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "External agents" })).toBeVisible();
  assert.deepEqual(errors, [], "no uncaught browser errors");

  console.log(
    `EXTERNAL_AGENT_ORIGIN_E2E_OK origin=${origin} build=${buildId} app=${app}; ` +
      "real Heym A2A reply; empty-chat management, add/edit/remove/select, reload persistence, " +
      "credential-free profile storage, and locked-chat management",
  );
} finally {
  await browser?.close();
  if (proxy?.listening) await new Promise((resolve) => proxy.close(resolve));
  await stopNext();
  await rm(scratch, { recursive: true, force: true });
}
