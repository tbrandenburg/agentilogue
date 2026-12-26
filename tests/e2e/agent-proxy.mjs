import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";

// Real Next.js server and the public heym.run A2A agent; nothing is mocked.
const ORIGIN = "https://heym.run";
const reachable = await fetch(`${ORIGIN}/.well-known/agent-card.json`, {
  signal: AbortSignal.timeout(10_000),
}).then(
  (response) => response.ok,
  () => false,
);
if (!reachable) {
  console.log(`SKIP: ${ORIGIN} is unreachable; agent proxy e2e not run`);
  process.exit(0);
}

const busy = (port) =>
  execFileSync("ss", ["-ltnH"], { encoding: "utf8" })
    .split("\n")
    .some((line) => line.split(/\s+/)[3]?.endsWith(`:${port}`));
const port = Array.from({ length: 50 }, (_, index) => 14391 + index).find((value) => !busy(value));
assert.ok(port, "no free port in 14391-14440");
const trustedOrigin = "https://agentilogue.test";

const built = existsSync(".next/BUILD_ID");
const child = spawn(
  process.execPath,
  [
    "node_modules/next/dist/bin/next",
    built ? "start" : "dev",
    "-H",
    "127.0.0.1",
    "-p",
    String(port),
  ],
  {
    stdio: "ignore",
    env: { ...process.env, AGENT_TRUSTED_APP_ORIGIN: trustedOrigin },
  },
);
console.log(`owned next ${built ? "start" : "dev"} pid ${child.pid} port ${port}`);
const app = `http://127.0.0.1:${port}`;
const encode = (base) => Buffer.from(base).toString("base64url");
const call = (base, rest = "", init = {}) =>
  fetch(`${app}/api/agent-proxy/${encode(base)}${rest}`, {
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
    ...init,
    headers: {
      origin: trustedOrigin,
      "x-forwarded-host": "agentilogue.test",
      "x-forwarded-proto": "https",
      ...init.headers,
    },
  });

try {
  for (let attempt = 0; attempt < 90; attempt++) {
    if (
      await fetch(app).then(
        (r) => r.status > 0,
        () => false,
      )
    )
      break;
    await new Promise((done) => setTimeout(done, 1000));
  }
  const card = "/.well-known/agent-card.json";
  const checks = [
    ["bare origin + well-known", () => call(ORIGIN, card)],
    ["slash-terminated base + well-known", () => call(`${ORIGIN}/`, card)],
    ["card URL as base", () => call(`${ORIGIN}${card}`)],
    ["explicit port", () => call("https://heym.run:443", card)],
  ];
  for (const [label, run] of checks) {
    const response = await run();
    assert.equal(response.status, 200, label);
    assert.match(response.headers.get("content-type") ?? "", /json/, label);
    assert.equal(response.headers.get("content-security-policy"), "default-src 'none'; sandbox");
    assert.equal((await response.json()).name, "Heym Site Agent", label);
    console.log("ok", label);
  }

  const rpc = await call(`${ORIGIN}/a2a`, "", {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "1",
      method: "SendMessage",
      params: {
        message: {
          messageId: crypto.randomUUID(),
          role: "ROLE_USER",
          parts: [{ text: "What is Heym?" }],
        },
      },
    }),
  });
  assert.equal(rpc.status, 200);
  const result = (await rpc.json()).result;
  assert.ok(result, "JSON-RPC SendMessage returned a result");
  console.log("ok JSON-RPC SendMessage");

  const html = await call(`${ORIGIN}/`);
  assert.equal(html.status, 502, "upstream HTML must be blocked, not redirected or relayed");
  const nav = await call(ORIGIN, card, { headers: { "sec-fetch-dest": "document" } });
  assert.equal(nav.status, 403);
  console.log("ok HTML blocked, navigation blocked");
} finally {
  child.kill("SIGTERM");
  await new Promise((done) => setTimeout(done, 1500));
  if (child.exitCode === null) child.kill("SIGKILL");
}
