import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createNativeOpenCodeProxyHandler } from "../lib/native-opencode-proxy";

const request = (path: string, method = "GET", headers: HeadersInit = {}) =>
  new Request(`http://localhost:3000/api/native-opencode/${path}`, { method, headers });

describe("native opencode proxy", () => {
  it("uses discovered service credentials on the server and streams the native API response", async () => {
    let seen: Request | undefined;
    const handler = createNativeOpenCodeProxyHandler(
      "http://127.0.0.1:4096",
      "http://localhost:3000",
      async () => ({
        url: "http://127.0.0.1:4096",
        auth: { type: "basic", username: "opencode", password: "secret" },
      }),
      async (input) => {
        seen = input instanceof Request ? input : new Request(input);
        return new Response("event: message\ndata: {}\n\n", {
          headers: { "content-type": "text/event-stream" },
        });
      },
    );

    const response = await handler(request("api/event"), ["api", "event"]);

    assert.equal(response.status, 200);
    assert.equal(await response.text(), "event: message\ndata: {}\n\n");
    assert.equal(seen?.url, "http://127.0.0.1:4096/api/event");
    assert.equal(seen?.headers.get("authorization")?.startsWith("Basic "), true);
    assert.equal(seen?.headers.get("cookie"), null);
    assert.equal(response.headers.get("cache-control"), "no-cache, no-transform");
  });

  it("rejects cross-origin writes before service discovery", async () => {
    let discovered = false;
    const handler = createNativeOpenCodeProxyHandler(
      "http://127.0.0.1:4096",
      "http://localhost:3000",
      async () => {
        discovered = true;
        return { url: "http://127.0.0.1:4096", auth: undefined };
      },
    );

    const response = await handler(
      request("api/session", "POST", { origin: "http://attacker.example" }),
      ["api", "session"],
    );

    assert.equal(response.status, 403);
    assert.equal(discovered, false);
  });

  it("fails closed when discovery points at a different configured service", async () => {
    const handler = createNativeOpenCodeProxyHandler(
      "http://127.0.0.1:4096",
      "http://localhost:3000",
      async () => ({
        url: "http://127.0.0.1:4097",
        auth: undefined,
      }),
    );

    const response = await handler(request("api/info"), ["api", "info"]);

    assert.equal(response.status, 503);
  });
});
