import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";

const endpoint = await Service.discover();
assert.ok(endpoint, "the existing OpenCode background service must be discoverable");
const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
const info = await client.server.info();
assert.equal(info.version, "2.6.7");
const models = await client.model.list();
assert.ok(
  models.data.some(
    (model) => model.providerID === "openai" && model.modelID === "gpt-6-luna" && model.enabled,
  ),
  "openai/gpt-6-luna must be enabled on the existing service",
);

const socket = createServer();
socket.listen(0, "127.0.0.1");
await once(socket, "listening");
const address = socket.address();
assert.ok(address && typeof address === "object");
await new Promise((resolve, reject) =>
  socket.close((error) => (error ? reject(error) : resolve())),
);

const app = `http://127.0.0.1:${address.port}`;
const child = spawn("setsid", ["bun", "run", "start"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    PORT: String(address.port),
    OPENCODE_NATIVE_ENABLED: "1",
    OPENCODE_NATIVE_URL: endpoint.url,
    OPENCODE_NATIVE_APP_ORIGIN: app,
  },
  stdio: "ignore",
});
assert.ok(child.pid);
const browser = await chromium.launch({ headless: true });
const temporaryProbeDirectories = [];

async function proveChat() {
  let ready = false;
  for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
    try {
      ready = (await fetch(app, { signal: AbortSignal.timeout(1000) })).ok;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  assert.equal(ready, true, "built agentilogue must start");

  const page = await browser.newPage();
  page.setDefaultTimeout(30_000);
  const requestedUrls = [];
  const nativeAuthorizationHeaders = [];
  const permissionReplyRequests = [];
  page.on("pageerror", (error) => console.error("pageerror", error.message));
  page.on("console", (message) => {
    if (message.type() === "error") console.error("browser", message.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 400) {
      console.error("http", response.status(), new URL(response.url()).pathname);
    }
  });
  page.on("request", (request) => {
    requestedUrls.push(request.url());
    if (request.url().includes("/api/native-opencode/")) {
      nativeAuthorizationHeaders.push(request.headers().authorization);
    }
    if (
      request.method() === "POST" &&
      request.url().includes("/permission/") &&
      request.url().endsWith("/reply")
    ) {
      permissionReplyRequests.push(request.url());
    }
  });
  await page.goto(app);
  const panel = page.getByRole("tabpanel").filter({ visible: true });
  await page.getByRole("button", { name: "New session", exact: true }).click();
  await panel.getByRole("combobox", { name: "Run with", exact: true }).click();
  await page.getByRole("option", { name: "opencode · Native", exact: true }).click();
  await panel.getByRole("combobox", { name: "Model", exact: true }).waitFor();
  await panel.getByRole("combobox", { name: "Model", exact: true }).click();
  await page.getByRole("option", { name: "openai/gpt-6-luna", exact: true }).click();

  const input = panel.getByRole("textbox", { name: "Message input", exact: true });
  await input.fill("Reply exactly NATIVE_V2_OK. Do not call tools.");
  await panel.getByRole("button", { name: "Send message", exact: true }).click();
  try {
    await panel.getByText("NATIVE_V2_OK", { exact: true }).waitFor({ timeout: 120_000 });
  } catch (error) {
    console.error("panel", await panel.innerText());
    throw error;
  }

  const stored = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("agentilogue:native-sessions:v1") ?? "null"),
  );
  const nativeSessionId = stored?.sessions?.find(
    (session) => session.nativeSessionId,
  )?.nativeSessionId;
  assert.equal(typeof nativeSessionId, "string", "the native service session must be mapped");
  const history = await client.session.context({ sessionID: nativeSessionId });
  const users = history.filter((message) => message.type === "user");
  const assistants = history.filter((message) => message.type === "assistant");
  assert.equal(users.length, 1);
  assert.equal(assistants.length, 1);
  assert.equal(assistants[0].model.providerID, "openai");
  assert.equal(assistants[0].model.id, "gpt-6-luna");
  assert.ok(
    assistants[0].content.some(
      (part) => part.type === "text" && part.text.includes("NATIVE_V2_OK"),
    ),
  );
  assert.ok(requestedUrls.every((url) => !url.startsWith(endpoint.url)));
  assert.ok(requestedUrls.some((url) => url.includes("/api/native-opencode/api/event")));
  assert.ok(nativeAuthorizationHeaders.every((authorization) => authorization === undefined));

  async function createAskSession(title) {
    const directory = await mkdtemp(join(tmpdir(), "agentilogue-native-v2-"));
    temporaryProbeDirectories.push(directory);
    const nativeSession = await client.session.create({
      title,
      location: { directory },
      model: { providerID: "openai", id: "gpt-6-luna" },
      permissions: [{ action: "shell", resource: "*", effect: "ask" }],
    });
    const current = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("agentilogue:native-sessions:v1")),
    );
    const id = randomUUID();
    current.sessions.push({
      ...current.sessions[0],
      id,
      title,
      runTarget: "opencode:native",
      nativeSessionId: nativeSession.id,
      nativeModel: { providerID: "openai", modelID: "gpt-6-luna" },
    });
    current.activeId = id;
    await page.evaluate(
      (value) => sessionStorage.setItem("agentilogue:native-sessions:v1", JSON.stringify(value)),
      current,
    );
    await page.reload();
    await panel.getByRole("textbox", { name: "Message input", exact: true }).waitFor();
    return { directory, nativeSessionId: nativeSession.id };
  }

  async function waitForPermission(sessionID) {
    const reject = panel.getByRole("button", { name: "Reject", exact: true });
    await reject.waitFor();
    const requests = await client.permission.list({ sessionID });
    assert.equal(requests.length, 1, "the native service must expose one pending permission");
    return reject;
  }

  const rejected = await createAskSession("native v2 permission denial proof");
  const rejectedTarget = join(rejected.directory, "denied.txt");
  await panel
    .getByRole("textbox", { name: "Message input", exact: true })
    .fill(`Use only the shell tool to write PROBE to ${rejectedTarget}. Do not do anything else.`);
  await panel.getByRole("button", { name: "Send message", exact: true }).click();
  await (await waitForPermission(rejected.nativeSessionId)).click();
  let deniedTool;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const deniedHistory = await client.session.context({ sessionID: rejected.nativeSessionId });
    deniedTool = deniedHistory
      .flatMap((message) => message.content ?? [])
      .find((part) => part.type === "tool");
    if (deniedTool?.state?.status !== "running") break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(deniedTool?.state?.status, "error", "rejection must not execute the shell tool");
  await assert.rejects(readFile(rejectedTarget), { code: "ENOENT" });

  const cancelled = await createAskSession("native v2 active-run reload proof");
  const cancelledTarget = join(cancelled.directory, "cancelled.txt");
  await panel
    .getByRole("textbox", { name: "Message input", exact: true })
    .fill(
      `Use only the shell tool to run "sleep 20; printf PROBE > ${cancelledTarget}". Do not do anything else.`,
    );
  await panel.getByRole("button", { name: "Send message", exact: true }).click();
  await panel.getByRole("button", { name: "Allow once", exact: true }).waitFor();
  await panel.getByRole("button", { name: "Allow once", exact: true }).click();
  let runningTool = false;
  for (let attempt = 0; attempt < 80 && !runningTool; attempt += 1) {
    const history = await client.session.context({ sessionID: cancelled.nativeSessionId });
    runningTool = history
      .flatMap((message) => message.content ?? [])
      .some((part) => part.type === "tool" && part.state?.status === "running");
    if (!runningTool) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(runningTool, true, "the disposable shell probe must be live before reload");
  await page.reload();
  const cancel = panel.locator(".aui-composer-cancel");
  await cancel.waitFor({ timeout: 15_000 });
  await cancel.click();
  let active = true;
  for (let attempt = 0; attempt < 80 && active; attempt += 1) {
    active = Boolean((await client.session.active())[cancelled.nativeSessionId]);
    if (active) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(active, false, "Stop after reload must interrupt the native session");
  await assert.rejects(readFile(cancelledTarget), { code: "ENOENT" });
  const late = await createAskSession("native v2 late permission callback proof");
  const lateTarget = join(late.directory, "late.txt");
  await panel
    .getByRole("textbox", { name: "Message input", exact: true })
    .fill(`Use only the shell tool to write PROBE to ${lateTarget}. Do not do anything else.`);
  await panel.getByRole("button", { name: "Send message", exact: true }).click();
  await waitForPermission(late.nativeSessionId);
  const replyCount = permissionReplyRequests.length;
  await panel.locator(".aui-composer-cancel").click();
  await panel.getByText("Cancelled — approval no longer available", { exact: true }).waitFor();
  assert.equal(await panel.getByRole("button", { name: "Allow once", exact: true }).count(), 0);
  assert.equal(
    permissionReplyRequests.length,
    replyCount,
    "cancellation must suppress late approval",
  );
  await assert.rejects(readFile(lateTarget), { code: "ENOENT" });
  console.log(
    "PASS v2 permission denial, late-approval suppression, active-run reload, and Stop during a live disposable tool",
  );
  console.log(
    "PASS existing opencode 2.6.7 service + same-origin proxy + gpt-6-luna Playwright reply",
  );
}

const proofError = await proveChat().then(
  () => undefined,
  (error) => error,
);
const browserError = await browser.close().then(
  () => undefined,
  (error) => error,
);
const tempCleanupErrors = await Promise.all(
  temporaryProbeDirectories.map((directory) =>
    rm(directory, { recursive: true, force: true }).then(
      () => undefined,
      (error) => error,
    ),
  ),
);
const tempCleanupError =
  tempCleanupErrors.length > 0
    ? new AggregateError(tempCleanupErrors, "temporary probe cleanup failed")
    : undefined;
const processError = (() => {
  try {
    process.kill(-child.pid, "SIGTERM");
    return undefined;
  } catch (error) {
    return error.code === "ESRCH" ? undefined : error;
  }
})();
const failures = [proofError, browserError, tempCleanupError, processError].filter(
  (error) => error !== undefined,
);
if (failures.length > 1) throw new AggregateError(failures, "proof and cleanup both failed");
if (proofError !== undefined) throw proofError;
if (browserError !== undefined) throw browserError;
if (processError !== undefined) throw processError;
