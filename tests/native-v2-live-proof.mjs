import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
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
const processError = (() => {
  try {
    process.kill(-child.pid, "SIGTERM");
    return undefined;
  } catch (error) {
    return error.code === "ESRCH" ? undefined : error;
  }
})();
const failures = [proofError, browserError, processError].filter((error) => error !== undefined);
if (failures.length > 1) throw new AggregateError(failures, "proof and cleanup both failed");
if (proofError !== undefined) throw proofError;
if (browserError !== undefined) throw browserError;
if (processError !== undefined) throw processError;
