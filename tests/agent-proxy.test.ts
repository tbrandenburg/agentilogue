import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createTlsServer } from "node:https";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createAgentProxyHandler, guardedLookup, isPublicAddress } from "@/lib/agent-proxy";

const APP = "http://localhost:3000";
type ProxyObservation = {
  headers: IncomingHttpHeaders;
  method?: string;
  url?: string;
  body: string;
};
// "scheme/host/path?query" -> /<base64url(scheme://host)>/path?query; "!raw" bypasses encoding.
const encode = (target: string) => {
  if (target.startsWith("!")) return target.slice(1);
  const [scheme, host, ...rest] = target.split("/");
  const path = rest.join("/");
  const [pathOnly = "", query] = path.split("?");
  const base = Buffer.from(`${scheme}://${host}`).toString("base64url");
  return `${base}${pathOnly ? `/${pathOnly}` : ""}${query === undefined ? "" : `?${query}`}`;
};

describe("agent proxy", () => {
  let server: Server;
  let port = 0;
  let calls = 0;
  let seen: ProxyObservation | null = null;
  const open = createAgentProxyHandler(() => true);
  const strict = createAgentProxyHandler();
  const hosted = createAgentProxyHandler(
    () => true,
    undefined,
    undefined,
    "https://agentilogue.test",
  );
  const call = (
    handler: typeof open,
    target: string,
    init: RequestInit = {},
    headers: Record<string, string> = {},
  ) =>
    handler(
      new Request(`${APP}/api/agent-proxy/${encode(target)}`, {
        ...init,
        headers: { host: "localhost:3000", origin: APP, ...headers },
      }),
    );

  before(async () => {
    server = createServer(async (request, response) => {
      calls++;
      let body = "";
      for await (const chunk of request) body += String(chunk);
      seen = { headers: request.headers, method: request.method, url: request.url, body };
      if (request.url === "/redirect") {
        response.writeHead(302, { location: "http://127.0.0.1:1/" }).end();
        return;
      }
      if (request.url === "/sse") {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write("data: one\n\n");
        setTimeout(() => response.end("data: two\n\n"), 20);
        return;
      }
      if (request.url === "/large") {
        response.writeHead(200, { "content-type": "application/json", "content-length": 2048 });
        response.end("x".repeat(2048));
        return;
      }
      if (request.url === "/chunked") {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write("x".repeat(600));
        setTimeout(() => response.end("x".repeat(600)), 20);
        return;
      }
      if (request.url === "/endless") {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write("data: first\n\n");
        const timer = setInterval(() => response.write("data: next\n\n"), 20);
        response.once("close", () => clearInterval(timer));
        return;
      }
      if (request.url === "/html") {
        response.writeHead(200, { "content-type": "text/html" }).end("<script>1</script>");
        return;
      }
      if (request.url === "/vnd") {
        response.writeHead(200, { "content-type": "application/problem+json; charset=utf-8" });
        response.end("{}");
        return;
      }
      response.writeHead(201, { "content-type": "application/json", "set-cookie": "a=b" });
      response.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });
  after(() => server.close());

  it("rejects loopback, private, metadata and mapped targets before connecting", async () => {
    seen = null;
    for (const target of [
      "http/127.0.0.1:1/x",
      "http/localhost:1/x",
      "http/[::1]:1/x",
      "http/10.0.0.5/x",
      "http/169.254.169.254/latest",
      "http/192.168.1.1/x",
      "http/[::ffff:127.0.0.1]/x",
    ]) {
      const response = await call(strict, target);
      assert.ok([403, 400, 502].includes(response.status), target);
      assert.equal(response.status === 200, false, target);
    }
    assert.equal(seen, null);
    assert.deepEqual(
      ["8.8.8.8", "127.0.0.1", "::1", "fd00::1", "172.20.0.1", "2606:4700::1"].map(isPublicAddress),
      [true, false, false, false, false, true],
    );
  });

  it("rejects bad schemes, credentials, methods and untrusted origins", async () => {
    assert.equal((await call(open, `ftp/127.0.0.1:${port}/x`)).status, 400);
    assert.equal((await call(open, `http/user:pw@127.0.0.1:${port}/x`)).status, 400);
    assert.equal((await call(open, "!not*base64/x")).status, 400);
    assert.equal(
      (await call(open, `http/127.0.0.1:${port}/x`, { method: "PUT", body: "x" })).status,
      405,
    );
    const evil = await open(
      new Request(`${APP}/api/agent-proxy/http/127.0.0.1:${port}/x`, {
        headers: { host: "localhost:3000", origin: "http://evil.example" },
      }),
    );
    assert.equal(evil.status, 403);
    assert.equal(seen, null);
  });

  it("allows the configured forwarded HTTPS app origin for A2A proxy calls only", async () => {
    const base = `http://127.0.0.1:${port}`;
    const encoded = Buffer.from(base).toString("base64url");
    const url = `${APP}/api/agent-proxy/${encoded}/message:send`;
    const hostedHeaders = {
      host: "127.0.0.1:8020",
      origin: "https://agentilogue.test",
      "x-forwarded-host": "agentilogue.test",
      "x-forwarded-proto": "https",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    };
    const request = (headers: Record<string, string>) =>
      new Request(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "hosted-call",
          method: "message/send",
          params: { message: { role: "user", parts: [{ text: "hello" }] } },
        }),
      });

    seen = null;
    calls = 0;
    const accepted = await hosted(request(hostedHeaders));
    assert.equal(accepted.status, 201);
    assert.deepEqual(await accepted.json(), { ok: true });
    const received = seen as ProxyObservation | null;
    assert.ok(received);
    assert.equal(calls, 1);
    assert.equal(received.url, "/message:send");
    assert.equal(JSON.parse(received.body).method, "message/send");

    const refererHeaders = { ...hostedHeaders, referer: "https://agentilogue.test/chat" };
    delete (refererHeaders as Partial<typeof refererHeaders>).origin;
    const refererCall = await hosted(request(refererHeaders));
    assert.equal(refererCall.status, 201);
    await refererCall.text();
    assert.equal(calls, 2);

    for (const invalid of [
      { ...hostedHeaders, origin: "https://other.test" },
      { ...refererHeaders, referer: "https://other.test/chat" },
      { ...hostedHeaders, "x-forwarded-host": "other.test" },
      { ...hostedHeaders, "x-forwarded-proto": "http" },
      { ...hostedHeaders, "x-forwarded-host": "agentilogue.test, other.test" },
    ]) {
      assert.equal((await hosted(request(invalid))).status, 403);
    }
    assert.equal((await strict(request(hostedHeaders))).status, 403);
    assert.equal(calls, 2);
  });

  it("forwards the token and allowlisted headers only, and passes the response through", async () => {
    const response = await call(
      open,
      `http/127.0.0.1:${port}/a2a/message:send?x=1`,
      { method: "POST", body: '{"hi":1}' },
      {
        "content-type": "application/json",
        "a2a-version": "1.0",
        cookie: "session=secret",
        "x-other": "no",
      },
    );
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(seen?.url, "/a2a/message:send?x=1");
    assert.equal(seen?.body, '{"hi":1}');
    assert.equal(seen?.headers["content-type"], "application/json");
    assert.equal(seen?.headers["a2a-version"], "1.0");
    assert.equal(seen?.headers.cookie, undefined);
    assert.equal(seen?.headers["x-other"], undefined);
  });

  it("does not follow redirects and streams event bodies", async () => {
    const redirect = await call(open, `http/127.0.0.1:${port}/redirect`);
    assert.equal(redirect.status, 502);
    assert.equal(redirect.headers.get("location"), null);
    const stream = await call(open, `http/127.0.0.1:${port}/sse`);
    assert.equal(stream.headers.get("content-type"), "text/event-stream");
    assert.equal(await stream.text(), "data: one\n\ndata: two\n\n");
  });

  it("only passes protocol media types and isolates responses", async () => {
    const html = await call(open, `http/127.0.0.1:${port}/html`);
    assert.equal(html.status, 502);
    assert.equal(html.headers.get("content-type")?.includes("html"), false);
    assert.equal((await html.json()).error, "Unsupported agent response type");
    const vnd = await call(open, `http/127.0.0.1:${port}/vnd`);
    assert.equal(vnd.status, 200);
    assert.equal(vnd.headers.get("content-security-policy"), "default-src 'none'; sandbox");
    assert.equal(vnd.headers.get("x-content-type-options"), "nosniff");
    assert.equal(vnd.headers.get("cache-control"), "no-store");
  });

  it("blocks document navigations", async () => {
    seen = null;
    const navigations: Record<string, string>[] = [
      { "sec-fetch-dest": "document" },
      { "sec-fetch-dest": "iframe" },
      { "sec-fetch-mode": "navigate" },
    ];
    for (const headers of navigations) {
      const response = await call(open, `http/127.0.0.1:${port}/x`, {}, headers);
      assert.equal(response.status, 403);
    }
    const fetched = await call(
      open,
      `http/127.0.0.1:${port}/x`,
      {},
      { "sec-fetch-dest": "empty", "sec-fetch-mode": "cors" },
    );
    assert.equal(fetched.status, 201);
    await fetched.text();
  });

  it("keeps trailing slashes and appended client paths intact", async () => {
    const enc = (value: string) => Buffer.from(value).toString("base64url");
    const base = `http://127.0.0.1:${port}`;
    const fetchPath = async (path: string) => {
      const response = await open(
        new Request(`${APP}/api/agent-proxy/${path}`, {
          headers: { host: "localhost:3000", origin: APP },
        }),
      );
      await response.text();
      return seen?.url;
    };
    assert.equal(await fetchPath(enc(base)), "/");
    assert.equal(await fetchPath(`${enc(`${base}/card/`)}`), "/card/");
    assert.equal(await fetchPath(enc(`${base}/ep`)), "/ep");
    assert.equal(await fetchPath(`${enc(`${base}/v/`)}/message:send`), "/v/message:send");
    assert.equal(
      await fetchPath(`${enc(base)}/.well-known/agent-card.json`),
      "/.well-known/agent-card.json",
    );
  });

  it("rejects bases with a bare ? or # and noncanonical encodings", async () => {
    seen = null;
    const base = `http://127.0.0.1:${port}`;
    for (const bad of [`${base}/a?`, `${base}/a#`, `${base}?`, `${base}#`]) {
      const encoded = Buffer.from(bad).toString("base64url");
      assert.equal((await call(open, `!${encoded}/message:send`)).status, 400, bad);
    }
    const padded = `${Buffer.from(base).toString("base64")}/x`;
    assert.equal((await call(open, `!${padded}`)).status, 400);
    assert.equal(seen, null);
  });

  it("forwards the exact Authorization header over verified https and drops cookies", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-proxy-tls-"));
    try {
      execFileSync(
        "openssl",
        ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost"]
          .concat(["-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"])
          .concat(["-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem")]),
        { stdio: "ignore" },
      );
      const cert = readFileSync(join(dir, "c.pem"), "utf8");
      const got: { headers: IncomingHttpHeaders | null } = { headers: null };
      const tls = createTlsServer({ key: readFileSync(join(dir, "k.pem")), cert }, (req, res) => {
        got.headers = req.headers;
        res.writeHead(200, { "content-type": "application/json" }).end("{}");
      });
      await new Promise<void>((resolve) => tls.listen(0, "127.0.0.1", resolve));
      const tlsPort = (tls.address() as AddressInfo).port;
      const trusting = createAgentProxyHandler(() => true, cert);
      const headers = {
        authorization: "Bearer tok-123",
        cookie: "session=secret",
        "a2a-version": "1.0",
      };
      const ok = await call(trusting, `https/localhost:${tlsPort}/x`, {}, headers);
      assert.equal(ok.status, 200);
      await ok.text();
      assert.equal(got.headers?.authorization, "Bearer tok-123");
      assert.equal(got.headers?.["a2a-version"], "1.0");
      assert.equal(got.headers?.cookie, undefined);
      got.headers = null;
      const untrusted = await call(open, `https/localhost:${tlsPort}/x`, {}, headers);
      assert.equal(untrusted.status, 502);
      assert.equal(got.headers, null);
      tls.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects credentials sent to plain http targets", async () => {
    seen = null;
    const response = await call(
      open,
      `http/127.0.0.1:${port}/x`,
      {},
      { authorization: "Bearer t" },
    );
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "Credentials require an https agent endpoint");
    assert.equal(seen, null);
  });

  it("rejects remote plain HTTP even without credentials", async () => {
    assert.equal((await call(strict, "http/example.com/x")).status, 400);
  });

  it("bounds declared and chunked response bodies", async () => {
    const limited = createAgentProxyHandler(() => true, undefined, {
      responseBytes: 1024,
      deadlineMs: 2000,
      concurrent: 2,
    });
    const large = await call(limited, `http/127.0.0.1:${port}/large`);
    assert.equal(large.status, 502);
    const chunked = await call(limited, `http/127.0.0.1:${port}/chunked`);
    assert.equal(chunked.status, 200);
    await assert.rejects(chunked.text());
  });

  it("bounds total duration and releases the concurrency slot after termination", async () => {
    const limited = createAgentProxyHandler(() => true, undefined, {
      responseBytes: 1024 * 1024,
      deadlineMs: 300,
      concurrent: 1,
    });
    const stream = await call(limited, `http/127.0.0.1:${port}/endless`);
    assert.equal(stream.status, 200);
    const reading = stream.text();
    assert.equal((await call(limited, `http/127.0.0.1:${port}/x`)).status, 429);
    await assert.rejects(reading);
    const next = await call(limited, `http/127.0.0.1:${port}/x`);
    assert.equal(next.status, 201);
    await next.text();
  });

  it("allows only global unicast IPv6 outside special-purpose ranges", () => {
    for (const bad of [
      "2001::1",
      "2001:1::1",
      "2001:db8::1",
      "2002::1",
      "3fff::1",
      "5f00::1",
      "2620:4f:8000::1",
      "4000::1",
      "fe80::1",
      "fd00::1",
      "::",
      "ff02::1",
    ])
      assert.equal(isPublicAddress(bad), false, bad);
    for (const ok of ["2001:4860:4860::8888", "2606:4700::1", "2a00:1450::1", "3ffe::1"])
      assert.equal(isPublicAddress(ok), true, ok);
  });

  it("blocks IPv6 forms embedding private IPv4 and keeps public addresses", () => {
    for (const blockedAddress of [
      "64:ff9b::7f00:1",
      "::127.0.0.1",
      "2002:7f00:1::",
      "::ffff:0:7f00:1",
      "::ffff:127.0.0.1",
      "fec0::1",
    ])
      assert.equal(isPublicAddress(blockedAddress), false, blockedAddress);
    for (const ok of ["2606:4700:4700::1111", "8.8.8.8"])
      assert.equal(isPublicAddress(ok), true, ok);
  });

  it("caps request bodies by header and by streamed size", async () => {
    seen = null;
    const big = "x".repeat(1024 * 1024 + 1);
    const declared = await call(open, `http/127.0.0.1:${port}/x`, { method: "POST", body: big });
    assert.equal(declared.status, 413);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    });
    const streamed = await call(open, `http/127.0.0.1:${port}/x`, {
      method: "POST",
      body: stream,
      duplex: "half",
    } as RequestInit);
    assert.equal(streamed.status, 413);
    assert.equal(seen, null);
  });

  const lookupWith = (addresses: string[], allow: (address: string) => boolean) =>
    new Promise<{ error: Error | null; address: unknown }>((resolve) =>
      guardedLookup(allow, (_host, _options, done) =>
        done(
          null,
          addresses.map((address) => ({ address, family: 4 })),
        ),
      )("agent.test", { all: false }, (error, address) => resolve({ error, address })),
    );

  it("rejects a lookup that mixes public and private addresses", async () => {
    const result = await lookupWith(["8.8.8.8", "10.0.0.1"], isPublicAddress);
    assert.equal(result.error?.message, "Blocked address");
    assert.equal(result.address, "");
  });

  it("rejects a lookup that only resolves private addresses", async () => {
    const result = await lookupWith(["10.0.0.1", "127.0.0.1"], isPublicAddress);
    assert.equal(result.error?.message, "Blocked address");
  });

  it("connects to the validated address when all are public", async () => {
    const result = await lookupWith(["8.8.8.8", "1.1.1.1"], isPublicAddress);
    assert.equal(result.error, null);
    assert.equal(result.address, "8.8.8.8");
  });
});
