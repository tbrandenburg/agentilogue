import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { it } from "node:test";
import { OpenCode } from "@opencode/client";

it("closes the v2 HTTP event stream when its caller aborts", { timeout: 5_000 }, async () => {
  const requested = Promise.withResolvers();
  const disconnected = Promise.withResolvers();
  const controller = new AbortController();
  let closed = 0;
  const server = createServer((_request, response) => {
    response.on("close", () => {
      closed += 1;
      disconnected.resolve();
    });
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.flushHeaders();
    response.write('data: {"type":"server.connected","data":{}}\n\n');
    requested.resolve();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const client = OpenCode.make({ baseUrl: `http://127.0.0.1:${address.port}` });

  try {
    const stream = client.event.subscribe({ signal: controller.signal });
    const iterator = stream[Symbol.asyncIterator]();
    const first = await iterator.next();
    assert.equal(first.done, false);
    assert.equal(first.value?.type, "server.connected");
    controller.abort();
    await Promise.race([requested.promise, disconnected.promise]);
    await disconnected.promise;
    assert.equal(closed, 1);
  } finally {
    controller.abort();
    const stopped = new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    server.closeAllConnections();
    await stopped;
  }
});
