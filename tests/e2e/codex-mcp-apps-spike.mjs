// Real-browser proof for the disabled-by-default Codex App Server MCP Apps spike (issue #143).
// Leg 1 (flag on, next dev): inline render + app tool call. Leg 2 (flag unset, next build + next start): 404.
// Starts its own servers on free ports and a real `codex app-server`; needs no model auth.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { openSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const FLAG = "AGENTILOGUE_SPIKE_CODEX_MCP_APPS";
const logDir = await mkdtemp("/tmp/opencode/codex-spike-e2e-");
console.log(`server logs: ${logDir}`);

const findPort = async () => {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
};

const startServer = async (name, script, flagOn) => {
  const port = await findPort();
  const env = { ...process.env };
  if (flagOn) env[FLAG] = "1";
  else delete env[FLAG];
  const log = openSync(join(logDir, `${name}.log`), "w");
  const child = spawn("bun", ["run", script, "--", "--port", String(port)], {
    env,
    stdio: ["ignore", log, log],
    detached: true,
  });
  const base = `http://127.0.0.1:${port}`;
  const stop = () => {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  };
  for (let i = 0; i < 120; i += 1) {
    if (
      await fetch(base).then(
        () => true,
        () => false,
      )
    )
      return { base, stop };
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  stop();
  throw new Error(`${name} server never became ready; see ${join(logDir, `${name}.log`)}`);
};

const post = (base, body) =>
  fetch(`${base}/api/spikes/codex-mcp-apps`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify(body),
  });

const stops = [];
process.on("exit", () => stops.forEach((stop) => stop()));

const positiveLeg = async () => {
  const dev = await startServer("dev", "dev", true);
  stops.push(dev.stop);
  const browser = await chromium.launch();
  try {
    const shots = ".playwright-mcp";
    await mkdir(shots, { recursive: true });
    const page = await browser.newPage();
    const requests = [];
    page.on("request", (req) => {
      if (req.url().includes("/api/spikes/codex-mcp-apps")) requests.push(req.postData());
    });
    await page.goto(`${dev.base}/spikes/codex-mcp-apps`);
    const out = page.frameLocator("iframe").first().locator("#out");
    const frame = page.frameLocator("iframe").first();
    await out.getByText('result:{"count":0,"tool":"show_counter"}').waitFor({ timeout: 90_000 });
    await frame.locator("#inc").click();
    await out.getByText('inc:{"count":1,"tool":"increment"}').waitFor({ timeout: 30_000 });
    await frame.locator("#secret").click();
    await out.getByText("secret:denied").waitFor({ timeout: 30_000 });
    await page.screenshot({ path: `${shots}/issue-143-codex-mcp-app.png` });
    const methods = requests.map((body) => JSON.parse(body).method);
    // dev StrictMode may start/load twice
    assert.ok(methods.includes("mcp-apps/read-resource"));
    assert.equal(methods.filter((m) => m === "tools/call").length, 2);
    assert.deepEqual(
      methods.filter((m) => !["spike/start", "mcp-apps/read-resource", "tools/call"].includes(m)),
      [],
    );
    assert.equal(await page.getByTestId("tool-part").count(), 1);
    const noToken = await post(dev.base, {
      method: "tools/call",
      params: { name: "increment", serverId: "fixture" },
    });
    assert.equal(noToken.status, 403);
    console.log("PASS flag-on dev leg", methods.join(","));
  } finally {
    await browser.close();
    dev.stop();
  }
};

const negativeLeg = async () => {
  const build = spawnSync("bun", ["run", "build"], {
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== FLAG)),
    encoding: "utf8",
  });
  assert.equal(build.status, 0, `build failed:\n${build.stdout}\n${build.stderr}`);
  const prod = await startServer("start", "start", false);
  stops.push(prod.stop);
  try {
    assert.equal((await fetch(`${prod.base}/spikes/codex-mcp-apps`)).status, 404);
    assert.equal((await post(prod.base, { method: "spike/start" })).status, 404);
    console.log("PASS flag-unset production build returns 404 for page and API");
  } finally {
    prod.stop();
  }
};

await positiveLeg();
await negativeLeg();
