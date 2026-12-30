// Real-browser proof for the disabled-by-default Codex App Server MCP Apps spike (issues #143, #147).
// Leg 1 (flag on, next dev): inline render + app tool call. Leg 3 (flag unset, next build + next start): the
// spike routes are absent from the build and return 404.
// Starts its own servers on free ports and a real `codex app-server`; needs no model auth.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { openSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { stopAndWait } from "../../lib/agent/codex-app-server-spike/process-stop.ts";
import { createCredentialHome } from "../../lib/agent/codex-app-server-spike/credential-home.ts";

const FLAG = "AGENTILOGUE_SPIKE_CODEX_MCP_APPS";
await mkdir("/tmp/opencode", { recursive: true });
const logDir = await mkdtemp("/tmp/opencode/codex-spike-e2e-");
console.log(`server logs: ${logDir}`);

// 8020 is the maintainer's live dev server; scan a dedicated range instead of asking the OS.
const findPort = async () => {
  for (let port = 8140; port < 8200; port += 1) {
    const server = createServer();
    const free = await new Promise((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => resolve(true));
    });
    await new Promise((resolve) => server.close(resolve));
    if (free) return port;
  }
  throw new Error("no free port in 8140-8199");
};

const startServer = async (name, script, flagOn, extraEnv = {}) => {
  const port = await findPort();
  const env = { ...process.env, ...extraEnv };
  // credential settings never reach the servers; only the real-model leg gets REAL_TURN + a prepared DIR
  delete env.AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE;
  if (!extraEnv.AGENTILOGUE_SPIKE_CODEX_REAL_TURN) {
    delete env.AGENTILOGUE_SPIKE_CODEX_REAL_TURN;
    delete env.AGENTILOGUE_SPIKE_CODEX_DIR;
  }
  if (flagOn) env[FLAG] = "1";
  else delete env[FLAG];
  const log = openSync(join(logDir, `${name}.log`), "w");
  const child = spawn("bun", ["run", script, "--", "--port", String(port)], {
    env,
    stdio: ["ignore", log, log],
    detached: true,
  });
  const base = `http://127.0.0.1:${port}`;
  // waits until every process in the group (next workers included) is gone; SIGKILL after the grace
  const stop = () => {
    const left = stopAndWait([{ pid: child.pid, group: true }]);
    if (left.length) console.error(`${name}: process group ${child.pid} survived SIGKILL`);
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
const stopAll = () => stops.forEach((stop) => stop());
process.on("exit", stopAll);
// Server logs are kept only when something failed.
process.on("exit", (code) => code === 0 && rmSync(logDir, { recursive: true, force: true }));
for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
])
  process.on(signal, () => process.exit(code));

// Two tabs (separate contexts) own separate sessions, and slow/reordered polls must not make the UI regress.
const isolationAndPollingLeg = async (browser, base) => {
  const open = async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const seen = { token: undefined, starts: 0, approvalIds: [] };
    page.on("request", (req) => {
      if (!req.url().includes("/api/spikes/codex-mcp-apps")) return;
      seen.token = req.headers()["x-spike-session"] ?? seen.token;
      if (JSON.parse(req.postData()).method === "spike/start") seen.starts += 1;
    });
    page.on("response", async (res) => {
      if (!res.url().includes("/api/spikes/codex-mcp-apps")) return;
      const body = await res.json().catch(() => undefined);
      for (const a of body?.approvals ?? []) seen.approvalIds.push(a.id);
    });
    return { context, page, seen };
  };
  const call = (token, body, headers = {}) =>
    fetch(`${base}/api/spikes/codex-mcp-apps`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: base,
        "x-spike-session": token,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  const a = await open();
  const b = await open();
  try {
    // tab B polls slowly and out of order: every other poll is delayed by 1.5 s
    let polls = 0;
    await b.page.route("**/api/spikes/codex-mcp-apps", async (route) => {
      if (!route.request().postData()?.includes('"session/poll"')) return route.continue();
      polls += 1;
      if (polls % 2 === 0) await new Promise((resolve) => setTimeout(resolve, 1500));
      return route.continue();
    });
    await Promise.all([a, b].map((t) => t.page.goto(`${base}/spikes/codex-mcp-apps`)));
    const frames = [a, b].map((t) => t.page.frameLocator("iframe").first());
    for (const frame of frames)
      await frame
        .locator("#out")
        .getByText('result:{"count":0,"tool":"show_counter"}')
        .waitFor({ timeout: 90_000 });
    assert.ok(
      a.seen.token && b.seen.token && a.seen.token !== b.seen.token,
      "tabs hold distinct sessions",
    );
    // identity of B's widget iframe must survive the reordered polls
    await b.page.evaluate(() => (document.querySelector("iframe").dataset.identity = "keep"));
    const allowA = a.page.getByRole("button", { name: "Allow", exact: true });
    const allowB = b.page.getByRole("button", { name: "Allow", exact: true });
    await frames[0].locator("#inc").click();
    await allowA.waitFor({ timeout: 30_000 });
    assert.equal(await allowB.count(), 0, "tab B sees no approval of tab A");
    const idA = a.seen.approvalIds.at(-1);
    assert.ok(idA);
    // B's token cannot resolve A's approval, A's token is useless from a foreign origin
    assert.equal(
      (
        await call(b.seen.token, {
          method: "approval/resolve",
          id: idA,
          decision: "accept",
        })
      ).status,
      409,
    );
    assert.equal(
      (await call(a.seen.token, { method: "session/poll" }, { origin: "http://evil.example" }))
        .status,
      403,
    );
    assert.equal(await allowA.count(), 1, "A's approval is still pending and unduplicated");
    // matching token and origin still work: Allow in A runs only A's call
    await allowA.click();
    await frames[0]
      .locator("#out")
      .getByText('inc:{"count":1,"tool":"increment"}')
      .waitFor({ timeout: 30_000 });
    // same flow in B under delayed polling
    await frames[1].locator("#inc").click();
    await allowB.waitFor({ timeout: 30_000 });
    assert.equal(await allowB.count(), 1, "one prompt despite reordered polls");
    await allowB.click();
    await frames[1]
      .locator("#out")
      .getByText('inc:{"count":1,"tool":"increment"}')
      .waitFor({ timeout: 30_000 });
    await allowB.waitFor({ state: "detached", timeout: 10_000 });
    // late stale polls (delayed by 1.5 s) must not resurrect the settled approval or reset the widget
    await new Promise((resolve) => setTimeout(resolve, 4000));
    assert.equal(await allowB.count(), 0, "settled approval stays settled");
    assert.equal(await b.page.locator("iframe").count(), 1, "one widget, no duplicate run");
    assert.equal(
      await b.page.evaluate(() => document.querySelector("iframe").dataset.identity),
      "keep",
    );
    assert.equal(
      b.seen.starts,
      2,
      "no extra session or turn started (dev StrictMode starts twice)",
    );
    assert.equal(new Set(b.seen.approvalIds).size, 1, "exactly one approval id issued in B");
    console.log("PASS two-tab isolation and reordered polling");
  } finally {
    await a.context.close();
    await b.context.close();
  }
};

const positiveLeg = async () => {
  const dev = await startServer("dev", "dev", true);
  stops.push(dev.stop);
  const browser = await chromium.launch();
  try {
    const shots = ".playwright-mcp";
    await mkdir(shots, { recursive: true });
    const page = await browser.newPage();
    const requests = [];
    let pageToken;
    page.on("request", (req) => {
      if (!req.url().includes("/api/spikes/codex-mcp-apps")) return;
      requests.push(req.postData());
      pageToken ??= req.headers()["x-spike-session"];
    });
    await page.goto(`${dev.base}/spikes/codex-mcp-apps`);
    const out = page.frameLocator("iframe").first().locator("#out");
    const frame = page.frameLocator("iframe").first();
    await out.getByText('result:{"count":0,"tool":"show_counter"}').waitFor({ timeout: 90_000 });
    // Generic host sizing: honor tall standard notifications, clamp, then shrink.
    for (const height of [1100, 1600, 240]) {
      await frame.locator("#resize").click();
      await page.waitForFunction((height) => {
        const container = document.querySelector("[data-mcp-app-resource]");
        return container?.clientHeight === height;
      }, height);
    }
    // app-initiated call: nothing runs until the user answers; Deny is an explicit denial
    const allow = page.getByRole("button", { name: "Allow", exact: true });
    const deny = page.getByRole("button", { name: "Deny", exact: true });
    await frame.locator("#inc").click();
    await allow.waitFor({ timeout: 30_000 });
    await page.getByText('Allow this app to run tool "increment"').waitFor();
    await deny.click();
    await out.getByText("inc:").waitFor({ timeout: 30_000 });
    assert.ok(!(await out.textContent()).includes('"count":1'), "denied call must not run");
    // The receipt lives two collapsibles deep (tool group > tool card) that close once nothing needs
    // action. Converge on the settled receipt: open whichever level is closed until "Denied" is rendered.
    await page.waitForFunction(() => {
      const leaf = [...document.querySelectorAll("*")].some(
        (el) => el.children.length === 0 && el.textContent === "Denied",
      );
      if (leaf) return true;
      const buttons = [...document.querySelectorAll("button[aria-expanded]")];
      const groups = buttons.filter((b) => /tool call/.test(b.textContent ?? ""));
      const cards = buttons.filter((b) => /Used tool: increment/.test(b.textContent ?? ""));
      const closed = [groups.at(-1), cards.at(-1)].find(
        (b) => b?.getAttribute("aria-expanded") === "false",
      );
      closed?.click();
      return false;
    });
    await frame.locator("#inc").click();
    await allow.click();
    await out.getByText('inc:{"count":1,"tool":"increment"}').waitFor({ timeout: 30_000 });
    await allow.waitFor({ state: "detached", timeout: 10_000 });
    await frame.locator("#secret").click();
    await out.getByText("secret:denied").waitFor({ timeout: 30_000 });
    assert.equal(await allow.count(), 0, "invisible tool raises no approval");
    await page.screenshot({
      path: `${shots}/issue-148-codex-thread-fixture.png`,
    });
    const methods = requests.map((body) => JSON.parse(body).method);
    assert.ok(methods.includes("mcp-apps/read-resource"));
    assert.equal(methods.filter((m) => m === "tools/call").length, 3);
    assert.ok(methods.includes("approval/resolve"));
    assert.deepEqual(
      methods.filter(
        (m) =>
          ![
            "spike/start",
            "spike/end",
            "session/poll",
            "approval/resolve",
            "mcp-apps/read-resource",
            "tools/call",
          ].includes(m),
      ),
      [],
    );
    // dev StrictMode starts the session twice: the superseded one must be ended, leaving exactly one live
    const count = (name) => methods.filter((m) => m === name).length;
    assert.equal(count("spike/start"), 2, "StrictMode double start expected in dev");
    assert.equal(count("spike/start") - count("spike/end"), 1, "superseded session was ended");
    assert.equal(await page.getByTestId("codex-thread").locator("iframe").count(), 1);
    // adversarial, with a real token: foreign origin, oversized body, replayed approval, ended session
    const mint = await (await post(dev.base, { method: "spike/start" })).json();
    const withToken = (base, body, headers = {}) =>
      fetch(`${base}/api/spikes/codex-mcp-apps`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: base,
          "x-spike-session": mint.token,
          ...headers,
        },
        body: JSON.stringify(body),
      });
    assert.equal(
      (await withToken(dev.base, { method: "session/poll" }, { origin: "http://evil.example" }))
        .status,
      403,
    );
    assert.equal(
      (
        await withToken(dev.base, {
          method: "tools/call",
          pad: "x".repeat(70_000),
        })
      ).status,
      413,
    );
    const gone = await withToken(dev.base, {
      method: "approval/resolve",
      id: "replayed",
      decision: "accept",
    });
    assert.equal(gone.status, 409);
    await withToken(dev.base, { method: "spike/end" });
    assert.equal((await withToken(dev.base, { method: "session/poll" })).status, 403);
    const noToken = await post(dev.base, {
      method: "tools/call",
      params: { name: "increment", serverId: "fixture" },
    });
    assert.equal(noToken.status, 403);
    // leaving the page ends its session (unmount / pagehide) so the token stops working
    await page.goto("about:blank");
    const stale = () =>
      fetch(`${dev.base}/api/spikes/codex-mcp-apps`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: dev.base,
          "x-spike-session": pageToken,
        },
        body: JSON.stringify({ method: "session/poll" }),
      });
    assert.ok(pageToken);
    for (let i = 0; i < 20 && (await stale()).status !== 403; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal((await stale()).status, 403, "page session must end when the page is left");
    console.log("PASS flag-on dev leg", methods.join(","));
    await isolationAndPollingLeg(browser, dev.base);
  } finally {
    await browser.close();
    dev.stop();
  }
};

// Opt-in: real authenticated Codex turn. The credential file is copied (never read) by the server
// once into a 0700 mkdtemp dir (credential-home.ts) removed on exit, SIGINT/SIGTERM and errors.
// Set AGENTILOGUE_SPIKE_CODEX_HOLD=1 to pause 60s inside that window (used to test signal cleanup).
const authLeg = async () => {
  const source = process.env.AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE;
  if (process.env.AGENTILOGUE_SPIKE_CODEX_AUTH_E2E !== "1" || !source) {
    console.log(
      "SKIP real-model leg: set AGENTILOGUE_SPIKE_CODEX_AUTH_E2E=1 and AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE",
    );
    return;
  }
  const creds = createCredentialHome(source, stopAll);
  let dev;
  let browser;
  try {
    dev = await startServer("dev-auth", "dev", true, {
      AGENTILOGUE_SPIKE_CODEX_REAL_TURN: "1",
      AGENTILOGUE_SPIKE_CODEX_DIR: creds.root,
      AGENTILOGUE_SPIKE_CODEX_MODEL: process.env.AGENTILOGUE_SPIKE_CODEX_MODEL ?? "gpt-5.6-luna",
    });
    stops.push(dev.stop);
    if (process.env.AGENTILOGUE_SPIKE_CODEX_HOLD === "1") {
      console.log(`HOLDING ${creds.root}`);
      await new Promise((resolve) => setTimeout(resolve, 60_000));
    }
    browser = await chromium.launch();
    const page = await browser.newPage();
    const methods = [];
    page.on("pageerror", (error) => assert.fail(`page error: ${error.message}`));
    page.on("request", (req) => {
      if (req.url().includes("/api/spikes/codex-mcp-apps"))
        methods.push(JSON.parse(req.postData()).method);
    });
    await page.goto(`${dev.base}/spikes/codex-mcp-apps?mode=turn`);
    const frame = page.frameLocator("iframe").first();
    const out = frame.locator("#out");
    const allow = page.getByRole("button", { name: "Allow", exact: true });
    await page
      .getByRole("textbox")
      .fill(
        "Call the show_counter tool from the fixture MCP server once, then reply with the word done.",
      );
    await page.getByRole("button", { name: "Send message" }).click();
    // Codex's own approval for the model's call must reach the user, not be auto-answered
    await allow.waitFor({ timeout: 120_000 }).catch(async (error) => {
      await mkdir(".playwright-mcp", { recursive: true });
      await page.screenshot({
        path: ".playwright-mcp/issue-148-real-turn-failure.png",
      });
      throw error;
    });
    await allow.click();
    await out.getByText('result:{"count":0,"tool":"show_counter"}').waitFor({ timeout: 120_000 });
    await frame.locator("#inc").click();
    await allow.waitFor({ timeout: 30_000 });
    await page.getByText('Allow this app to run tool "increment"').waitFor();
    await allow.click();
    await out.getByText('inc:{"count":1,"tool":"increment"}').waitFor({ timeout: 30_000 });
    await frame.locator("#secret").click();
    await out.getByText("secret:denied").waitFor({ timeout: 30_000 });
    await mkdir(".playwright-mcp", { recursive: true });
    await page.screenshot({
      path: ".playwright-mcp/issue-148-codex-thread-real-turn.png",
    });
    assert.ok(methods.includes("spike/turn") && !methods.includes("spike/start"));
    assert.equal(methods.filter((m) => m === "approval/resolve").length, 2);
    console.log("PASS real-model leg", methods.join(","));
  } finally {
    await browser?.close();
    dev?.stop();
    creds.remove();
  }
};

// No model, no auth: a stand-in `codex` on PATH answers text-only turns. Proves server-side continuation
// (one thread/start, one turn/start per prompt), history in the regular Thread, and fail-closed races.
const continuityLeg = async () => {
  const root = await mkdtemp("/tmp/opencode/codex-continuity-");
  let dev;
  let browser;
  try {
    dev = await startServer("continuity", "dev", true, {
      AGENTILOGUE_SPIKE_CODEX_REAL_TURN: "1",
      AGENTILOGUE_SPIKE_CODEX_DIR: root,
      PATH: `${join(process.cwd(), "tests/e2e/fake-codex")}:${process.env.PATH}`,
    });
    stops.push(dev.stop);
    browser = await chromium.launch();
    const page = await browser.newPage();
    const methods = [];
    let token;
    page.on("pageerror", (error) => assert.fail(`page error: ${error.message}`));
    page.on("request", (req) => {
      if (!req.url().includes("/api/spikes/codex-mcp-apps")) return;
      methods.push(JSON.parse(req.postData()).method);
      token ??= req.headers()["x-spike-session"];
    });
    await page.goto(`${dev.base}/spikes/codex-mcp-apps?mode=turn`);
    const send = page.getByRole("button", { name: "Send message" });
    for (const [n, prompt] of [
      [1, "alpha"],
      [2, "beta"],
      [3, "gamma"],
    ]) {
      await page.getByRole("textbox").fill(prompt);
      await send.click();
      await page.getByText(new RegExp(`^reply ${n} remembers`)).waitFor({ timeout: 20_000 });
      if (n === 3)
        assert.equal(await page.getByText(/^reply 2 remembers/).count(), 1, "turn 3 ended early");
    }
    await page.getByText("reply 3 remembers: alpha | beta | gamma").waitFor();
    for (const earlier of [
      "alpha",
      "beta",
      "reply 1 remembers: alpha",
      "reply 2 remembers: alpha | beta",
    ])
      assert.equal(
        await page.getByText(earlier, { exact: true }).count(),
        1,
        `${earlier} kept once`,
      );
    // races: stale and foreign continuations are rejected and never reach the app-server
    const again = (headers, expectedSeq) =>
      fetch(`${dev.base}/api/spikes/codex-mcp-apps`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: dev.base,
          "x-spike-session": token,
          ...headers,
        },
        body: JSON.stringify({ method: "spike/continue", prompt: "stale", expectedSeq }),
      }).then((res) => res.status);
    assert.equal(await again({}, 1), 409);
    assert.equal(await again({}, 4), 409);
    assert.equal(await again({ origin: "http://127.0.0.1:1" }, 3), 403);
    assert.equal(await again({ "x-spike-session": "foreign" }, 3), 403);
    const calls = (await readFile(join(root, "home/calls.log"), "utf8")).trim().split("\n");
    assert.equal(calls.filter((m) => m === "thread/start").length, 1);
    assert.equal(calls.filter((m) => m === "turn/start").length, 3);
    assert.deepEqual(
      methods.filter((m) => m === "spike/turn" || m === "spike/continue"),
      ["spike/turn", "spike/continue", "spike/continue"],
    );
    await mkdir(".playwright-mcp", { recursive: true });
    await page.screenshot({ path: ".playwright-mcp/issue-153-multi-turn.png" });
    console.log("PASS multi-turn continuity: 1 thread/start, 3 turn/start, stale/foreign rejected");
    // live progress: a slow fourth turn shows stable intermediate text and tool status before completion
    await page.getByRole("textbox").fill("delta");
    await send.click();
    await page.getByText("drafting the plan", { exact: true }).waitFor({ timeout: 3_000 });
    await page.getByText("1 tool call").waitFor({ timeout: 3_000 });
    assert.equal(
      await page.getByText(/^reply 4 remembers/).count(),
      0,
      "final text is not shown early",
    );
    assert.equal(await page.getByText("reply 3 remembers: alpha | beta | gamma").count(), 1);
    await page.getByText(/^reply 4 remembers/).waitFor({ timeout: 20_000 });
    assert.equal(
      await page.getByText("drafting the plan").count(),
      0,
      "live text replaced by the final reply",
    );
    assert.equal(await page.getByText(/^reply 4 remembers/).count(), 1, "final reply shown once");
    for (const earlier of [
      "alpha",
      "reply 1 remembers: alpha",
      "reply 3 remembers: alpha | beta | gamma",
    ])
      assert.equal(
        await page.getByText(earlier, { exact: true }).count(),
        1,
        `${earlier} kept once`,
      );
    assert.equal(
      (await readFile(join(root, "home/calls.log"), "utf8"))
        .split("\n")
        .filter((m) => m === "turn/start").length,
      4,
      "no extra native start",
    );
    console.log("PASS live progress: intermediate text and tool status before the final reply");
  } finally {
    await browser?.close();
    dev?.stop();
    await rm(root, { recursive: true, force: true });
  }
};

// No model calls: prove the opt-in profile appears in the actual main-chat picker.
const nativePickerLeg = async () => {
  const profile = await mkdtemp("/tmp/opencode/codex-native-picker-");
  let dev;
  let browser;
  try {
    dev = await startServer("native-picker", "dev", true, {
      AGENTILOGUE_SPIKE_CODEX_REAL_TURN: "1",
      AGENTILOGUE_SPIKE_CODEX_PROFILE: profile,
      AGENTILOGUE_SPIKE_CODEX_DIR: "",
      CODEX_HOME: profile,
      OPENAI_API_KEY: "synthetic-no-model-call",
    });
    stops.push(dev.stop);
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const nativeCalls = [];
    page.on("request", (req) => {
      if (req.url().includes("/api/spikes/codex-mcp-apps")) nativeCalls.push(req.url());
    });
    await page.goto(dev.base);
    const picker = page.getByRole("combobox", { name: "Run with" });
    await picker.click();
    await page.getByRole("option", { name: "Codex Native · Preview", exact: true }).click();
    await picker.getByText("Codex Native · Preview").waitFor();
    assert.equal(await page.getByRole("textbox").isEnabled(), true);
    assert.deepEqual(nativeCalls, [], "selecting native must not start a model or gateway");
    await mkdir(".playwright-mcp", { recursive: true });
    await page.screenshot({ path: ".playwright-mcp/native-normal-chat-picker.png" });
    console.log("PASS native preview in normal chat, no model or gateway starts on selection");
  } finally {
    await browser?.close();
    dev?.stop();
    await rm(profile, { recursive: true, force: true });
  }
};

const negativeLeg = async () => {
  // stale dev-generated route types would reference the spike files that this build does not discover
  await rm(".next/dev", { recursive: true, force: true });
  const build = spawnSync("bun", ["run", "build"], {
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== FLAG)),
    encoding: "utf8",
  });
  assert.equal(build.status, 0, `build failed:\n${build.stdout}\n${build.stderr}`);
  assert.ok(
    !build.stdout.includes("spikes/codex-mcp-apps"),
    "spike routes must not be in the build",
  );
  const prod = await startServer("start", "start", false);
  stops.push(prod.stop);
  try {
    assert.equal((await fetch(`${prod.base}/spikes/codex-mcp-apps`)).status, 404);
    assert.equal((await post(prod.base, { method: "spike/start" })).status, 404);
    console.log("PASS flag-unset build lists no spike routes; page and API return 404");
  } finally {
    prod.stop();
  }
};

await positiveLeg();
await authLeg();
await continuityLeg();
await nativePickerLeg();
await negativeLeg();
