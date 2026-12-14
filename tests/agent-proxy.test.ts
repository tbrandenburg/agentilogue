import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createAgentProxyHandler, guardedLookup, isPublicAddress } from "@/lib/agent-proxy";

const APP = "http://localhost:3000";

describe("agent proxy", () => {
  let server: Server;
  let port = 0;
  let seen: { headers: IncomingHttpHeaders; method?: string; url?: string; body: string } | null =
    null;
  const open = createAgentProxyHandler(() => true);
  const strict = createAgentProxyHandler();
  const call = (
    handler: typeof open,
    target: string,
    init: RequestInit = {},
    headers: Record<string, string> = {},
  ) =>
    handler(
      new Request(`${APP}/api/agent-proxy/${target}`, {
        ...init,
        headers: { host: "localhost:3000", origin: APP, ...headers },
      }),
    );

  before(async () => {
    server = createServer(async (request, response) => {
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

  it("forwards the token and allowlisted headers only, and passes the response through", async () => {
    const response = await call(
      open,
      `http/127.0.0.1:${port}/a2a/message:send?x=1`,
      { method: "POST", body: '{"hi":1}' },
      {
        authorization: "Bearer tok",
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
    assert.equal(seen?.headers.authorization, "Bearer tok");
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

  it("rejects a lookup that mixes public and private addresses", async () => {
    const result = await new Promise<{ error: Error | null; address: unknown }>((resolve) =>
      guardedLookup((address) => address === "8.8.8.8")(
        "localhost",
        { all: true },
        (error, address) => resolve({ error, address }),
      ),
    );
    assert.equal(result.error?.message, "Blocked address");
    assert.equal(result.address, "");
  });
});
