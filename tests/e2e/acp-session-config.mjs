import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { chromium, expect } from "playwright/test";

const root = process.cwd();
assert.ok(existsSync(resolve(root, ".next/BUILD_ID")), "Run bun run build before this proof");

const externalAddress = Object.values(networkInterfaces())
  .flatMap((addresses) => addresses ?? [])
  .find((address) => address.family === "IPv4" && !address.internal)?.address;
assert.ok(externalAddress, "A non-loopback IPv4 interface is required");

async function findFreePort(host, firstPort) {
  for (let port = firstPort; port < firstPort + 80; port += 1) {
    const server = createServer();
    try {
      await new Promise((resolveListen, rejectListen) => {
        server.once("error", rejectListen);
        server.listen(port, host, resolveListen);
      });
      await new Promise((resolveClose, rejectClose) =>
        server.close((error) => (error ? rejectClose(error) : resolveClose())),
      );
      return port;
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "EADDRINUSE")
        continue;
      throw error;
    }
  }
  throw new Error(`No free port on ${host} starting at ${firstPort}`);
}

const project = mkdtempSync(join("/tmp/opencode", "agentilogue-acp-config-"));
writeFileSync(
  join(project, "opencode.json"),
  JSON.stringify({
    permissions: [
      { action: "shell", resource: "*", effect: "ask" },
      { action: "edit", resource: "*", effect: "ask" },
    ],
  }),
);
const nginxRoot = join(project, "nginx");
mkdirSync(nginxRoot);
const appPort = await findFreePort("127.0.0.1", 14620);
const proxyPort = await findFreePort(externalAddress, 8443);
const testHostname = "agentilogue.test";
const origin = `https://${testHostname}:${proxyPort}`;
const cert = join(nginxRoot, "cert.pem");
const key = join(nginxRoot, "key.pem");
const nginxConfig = join(nginxRoot, "nginx.conf");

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
    `/CN=${testHostname}`,
    "-addext",
    `subjectAltName=DNS:${testHostname}`,
  ],
  { stdio: "ignore" },
);
writeFileSync(
  nginxConfig,
  `pid ${join(nginxRoot, "nginx.pid")};
error_log stderr warn;
events {}
http {
  access_log off;
  server {
    listen ${externalAddress}:${proxyPort} ssl;
    ssl_certificate ${cert};
    ssl_certificate_key ${key};
    location / {
      proxy_pass http://127.0.0.1:${appPort};
      proxy_http_version 1.1;
      proxy_set_header Host $http_host;
      proxy_set_header X-Forwarded-Host $http_host;
      proxy_set_header X-Forwarded-Proto https;
      proxy_set_header Connection "";
      proxy_buffering off;
      proxy_read_timeout 180s;
    }
  }
}
`,
);

const codexExecutable =
  process.env.CODEX_ACP_EXECUTABLE ??
  execFileSync("which", ["codex-acp"], { encoding: "utf8" }).trim();
const codexConfigured =
  Boolean(process.env.CODEX_API_KEY || process.env.OPENAI_API_KEY) && existsSync(codexExecutable);
const server = spawn(
  process.execPath,
  [
    resolve(root, "node_modules/next/dist/bin/next"),
    "start",
    "-H",
    "127.0.0.1",
    "-p",
    String(appPort),
  ],
  {
    cwd: root,
    env: {
      ...process.env,
      HOSTNAME: "127.0.0.1",
      PORT: String(appPort),
      AGENT_TRUSTED_LOCAL: "1",
      AGENT_TRUSTED_APP_ORIGIN: origin,
      OPENCODE_ACP_ENABLED: "1",
      OPENCODE_ACP_CWD: project,
      ...(codexConfigured
        ? {
            CODEX_ACP_ENABLED: "1",
            CODEX_ACP_CWD: project,
            CODEX_ACP_EXECUTABLE: codexExecutable,
          }
        : {}),
    },
    stdio: "ignore",
  },
);
const proxy = spawn("nginx", ["-c", nginxConfig, "-p", nginxRoot, "-g", "daemon off;"], {
  stdio: "inherit",
});
const serverExit = once(server, "exit");
const proxyExit = once(proxy, "exit");
let browser;

async function stop(child, exited) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([exited, new Promise((resolveStop) => setTimeout(resolveStop, 3000))]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await Promise.race([exited, new Promise((resolveStop) => setTimeout(resolveStop, 1000))]);
  }
}

try {
  let ready = false;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (server.exitCode !== null || proxy.exitCode !== null)
      throw new Error("The app or test proxy exited before becoming ready");
    try {
      const response = await fetch(`http://127.0.0.1:${appPort}`, {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      await new Promise((resolveWait) => setTimeout(resolveWait, 250));
    }
  }
  assert.ok(ready, `The real app did not become ready at ${origin}`);
  browser = await chromium.launch({
    headless: true,
    args: [`--host-resolver-rules=MAP ${testHostname} ${externalAddress}`],
  });

  async function verifyProvider(name, optionLabel, targetLabel, endpoint) {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    const approvedFile = `${name}-permission-allow-check.txt`;
    const cancelledFile = `${name}-permission-cancel-check.txt`;
    const starts = [];
    const controls = [];
    const controlResponses = [];
    page.on("request", (request) => {
      if (request.url().includes(endpoint) && request.method() === "POST") {
        const body = request.postData();
        if (body) {
          const parsed = JSON.parse(body);
          if (parsed.kind) controls.push(parsed.kind);
          else starts.push(parsed);
        }
      }
    });
    page.on("response", async (response) => {
      if (response.url().includes(endpoint) && response.request().method() === "POST") {
        const requestBody = response.request().postData();
        if (requestBody && JSON.parse(requestBody).kind) {
          const parsed = JSON.parse(requestBody);
          controlResponses.push({
            kind: parsed.kind,
            decision: parsed.decision,
            status: response.status(),
          });
        }
      }
    });
    try {
      await page.goto(origin);
      const runWith = page.getByRole("combobox", { name: "Run with" });
      await runWith.click();
      await page.getByRole("option", { name: targetLabel, exact: true }).click();
      const input = page.getByRole("textbox", { name: "Message input" });
      const send = page.getByRole("button", { name: "Send message" });
      await input.fill("Reply with exactly READY. Do not use tools.");
      await send.click();
      await expect(page.getByText("READY", { exact: true })).toHaveCount(1, {
        timeout: 120_000,
      });

      if (!optionLabel) {
        assert.equal(starts.length, 1);
        assert.equal(await page.getByRole("combobox", { name: "Model" }).count(), 0);
        console.log(
          JSON.stringify({
            origin,
            provider: name,
            initialPrompt: "agent-confirmed",
            continuation: "not advertised by this ACP executable (session/load unavailable)",
          }),
        );
        return;
      }

      const config = page.getByRole("combobox", { name: optionLabel });
      await expect(config).toBeVisible();
      await config.click();
      const choices = page.getByRole("option");
      const labels = await choices.allTextContents();
      const current = (await config.innerText()).split("·").at(-1)?.trim();
      const selectedLabel = labels
        .map((label) => label.trim())
        .find((label) => label && label !== current);
      assert.ok(selectedLabel, `${name} did not advertise a second value for ${optionLabel}`);
      await page.getByRole("option", { name: selectedLabel, exact: true }).click();
      assert.equal(await page.getByRole("combobox", { name: "Agent" }).count(), 0);

      await input.fill("Reply with exactly READY. Do not use tools.");
      await send.click();
      await expect(page.getByText("READY", { exact: true })).toHaveCount(2, {
        timeout: 120_000,
      });
      await expect(config).toContainText(selectedLabel);
      assert.equal(starts.length, 2);
      assert.ok(
        Object.keys(starts[1].configOptions ?? {}).length > 0,
        `${name} continuation did not submit the advertised session configuration`,
      );

      await input.fill(
        `Run the terminal command \`touch ${approvedFile}\` now. Do not skip the command.`,
      );
      await send.click();
      const approval = page.locator('[data-slot="tool-fallback-approval"]');
      await expect(approval).toBeVisible({ timeout: 30_000 });
      const decisionLabels = (await approval.getByRole("button").allTextContents()).map((label) =>
        label.trim(),
      );
      assert.ok(
        decisionLabels.length > 0,
        `${name} exposed a permission without decision controls`,
      );
      const allowLabel = decisionLabels.find((label) =>
        /^(allow|allow once|yes|proceed|approve|approve once)(\b|$)/i.test(label),
      );
      assert.ok(
        allowLabel,
        `${name} did not expose a single-run allow/approve control: ${decisionLabels.join(", ")}`,
      );
      console.log(
        JSON.stringify({
          origin,
          provider: name,
          permission: "pending",
          decisionOptions: decisionLabels,
        }),
      );
      await approval.getByRole("button", { name: allowLabel, exact: true }).click();
      await expect
        .poll(() =>
          controlResponses.some(
            (item) =>
              item.kind === "permission.respond" && item.status === 200 && item.decision?.optionId,
          ),
        )
        .toBe(true, { timeout: 15_000 });
      await expect
        .poll(() => existsSync(join(project, approvedFile)))
        .toBe(true, { timeout: 30_000 });
      console.log(
        JSON.stringify({
          origin,
          provider: name,
          permissionDecision: allowLabel,
          response: "POST permission.respond returned 200",
          sideEffect: `${approvedFile} created in disposable project`,
        }),
      );

      await input.fill(
        `Run the terminal command \`touch ${cancelledFile}\` now. Do not skip the command.`,
      );
      await send.click();
      await expect(approval).toBeVisible({ timeout: 30_000 });
      const cancelDecisionLabels = (await approval.getByRole("button").allTextContents()).map(
        (label) => label.trim(),
      );
      assert.ok(
        cancelDecisionLabels.some((label) =>
          /^(allow|allow once|yes|proceed|approve|approve once)(\b|$)/i.test(label),
        ),
        `${name} exposed a pending permission without an allow/approve control`,
      );
      const stop = page.getByRole("button", { name: "Stop generating" });
      await expect(stop).toBeVisible({ timeout: 30_000 });
      await stop.click();
      await expect
        .poll(() => controls.filter((kind) => kind === "cancel").length)
        .toBe(1, {
          timeout: 15_000,
        });
      await expect
        .poll(() => controlResponses.some((item) => item.kind === "cancel" && item.status === 200))
        .toBe(true);
      await expect(page.getByRole("button", { name: "Stop generating" })).toHaveCount(0, {
        timeout: 15_000,
      });
      await expect(approval).toHaveCount(0, { timeout: 15_000 });
      await expect(input).toBeEnabled({ timeout: 15_000 });
      assert.equal(
        existsSync(join(project, cancelledFile)),
        false,
        `${name} must not execute a permission-denied cancelled command`,
      );
      console.log(
        JSON.stringify({
          origin,
          provider: name,
          cancellation: "confirmed terminal while permission was pending",
        }),
      );
      console.log(
        JSON.stringify({
          origin,
          provider: name,
          optionLabel,
          selectedLabel,
          continuation: "agent-confirmed and prompt completed",
        }),
      );
    } finally {
      await context.close();
    }
  }

  await verifyProvider("opencode", "Effort", "opencode (ACP)", "/api/agent");
  if (codexConfigured) await verifyProvider("codex", null, "codex (ACP)", "/api/codex");
  else console.log("codex proof unavailable: no configured API key and executable");
} finally {
  await browser?.close();
  await stop(proxy, proxyExit);
  await stop(server, serverExit);
  rmSync(project, { recursive: true, force: true });
}
