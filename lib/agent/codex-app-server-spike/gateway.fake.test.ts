import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RpcClient } from "./client";
import { Denied, createMcpAppsGateway } from "./gateway";
import { APP_MIME, MAX_ARGUMENT_BYTES } from "./policy";

const O = "http://127.0.0.1:8143";
const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
const URI = "ui://fixture/app";

// Fake RPC (no Codex binary): thread/start can be held open to model concurrent starts.
const fake = (
  options: {
    hold?: Promise<void>;
    failStart?: boolean;
    ui?: unknown;
    read?: Promise<void>;
  } = {},
) => {
  const calls: string[] = [];
  let n = 0;
  const rpc = {
    request: async (method: string) => {
      calls.push(method);
      if (method === "thread/start") {
        await options.hold;
        if (options.failStart) throw new Error("start failed");
        return { thread: { id: `th${++n}` } };
      }
      if (method === "mcpServerStatus/list")
        return {
          data: [
            {
              name: "fixture",
              tools: {
                t: {
                  name: "t",
                  _meta: { ui: { resourceUri: URI, visibility: ["app"] } },
                },
              },
            },
          ],
        };
      if (method === "mcpServer/resource/read") {
        await options.read;
        return {
          contents: [
            {
              uri: URI,
              mimeType: APP_MIME,
              text: "<p/>",
              _meta: { ui: options.ui ?? {} },
            },
          ],
        };
      }
      return {};
    },
    subscribe: () => () => undefined,
    setServerRequestHandler: () => undefined,
  } as unknown as RpcClient;
  return { rpc, calls };
};
const denied = (status: number) => (error: unknown) =>
  error instanceof Denied && error.status === status;

describe("gateway session admission (fake RPC)", () => {
  it("given simultaneous starts at the cap, then in-flight opens count and only the cap succeeds", async () => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => (release = resolve));
    const gateway = createMcpAppsGateway(fake({ hold }).rpc, "/w", {
      maxSessions: 2,
    });
    const starts = [1, 2, 3, 4].map(() =>
      gateway.beginTurn(O, "p").then(
        () => "ok",
        (e: unknown) => e,
      ),
    );
    await tick();
    release();
    const results = await Promise.all(starts);
    assert.equal(results.filter((r) => r === "ok").length, 2);
    assert.equal(results.filter((r) => denied(429)(r)).length, 2);
  });

  it("given a rejected thread/start, then the slot is released for a retry", async () => {
    const failing = createMcpAppsGateway(fake({ failStart: true }).rpc, "/w", {
      maxSessions: 1,
    });
    await assert.rejects(failing.beginTurn(O, "p"), /start failed/);
    await assert.rejects(failing.beginTurn(O, "p"), /start failed/); // not 429: nothing leaked
  });

  it("given an expired token, then it is dead, approvals are denied and the thread is unsubscribed", async () => {
    const { rpc, calls } = fake();
    const gateway = createMcpAppsGateway(rpc, "/w", {
      ttlMs: 20,
      approvalTimeoutMs: 5000,
    });
    const { token } = await gateway.beginTurn(O, "p");
    const call = gateway.handle(token, O, {
      method: "tools/call",
      params: { name: "t", serverId: "fixture", arguments: {} },
    });
    const outcome = call.then(
      () => "ok",
      (e: unknown) => e,
    );
    await tick(5);
    await tick(40);
    assert.throws(() => gateway.poll(token, O), denied(403));
    assert.ok(denied(403)(await outcome));
    await tick();
    assert.ok(calls.includes("thread/unsubscribe"));
  });
});

describe("gateway request policy (fake RPC)", () => {
  it("given multibyte arguments over the byte cap but under the UTF-16 length cap, then 413", async () => {
    const gateway = createMcpAppsGateway(fake().rpc, "/w");
    const { token } = await gateway.beginTurn(O, "p");
    const text = "€".repeat(Math.ceil(MAX_ARGUMENT_BYTES / 3) + 10);
    assert.ok(text.length < MAX_ARGUMENT_BYTES);
    await assert.rejects(
      gateway.handle(token, O, {
        method: "tools/call",
        params: { name: "t", serverId: "fixture", arguments: { text } },
      }),
      denied(413),
    );
  });

  it("given invalid CSP metadata, then both read paths reject it", async () => {
    const gateway = createMcpAppsGateway(
      fake({ ui: { csp: { connectDomains: ["http://x"] } } }).rpc,
      "/w",
    );
    const { token } = await gateway.beginTurn(O, "p");
    for (const method of ["resources/read", "mcp-apps/read-resource"])
      await assert.rejects(
        gateway.handle(token, O, {
          method,
          params: { uri: URI, serverId: "fixture" },
        }),
        denied(403),
      );
  });

  it("given an alternate URI or server, then both read paths reject it", async () => {
    const gateway = createMcpAppsGateway(fake().rpc, "/w");
    const { token } = await gateway.beginTurn(O, "p");
    for (const method of ["resources/read", "mcp-apps/read-resource"]) {
      await assert.rejects(
        gateway.handle(token, O, {
          method,
          params: { uri: "ui://fixture/other", serverId: "fixture" },
        }),
        denied(403),
      );
      await assert.rejects(
        gateway.handle(token, O, {
          method,
          params: { uri: URI, serverId: "other" },
        }),
        denied(403),
      );
    }
  });

  it("given the session ends during resources/read, then no content is returned", async () => {
    let finish = () => {};
    const read = new Promise<void>((resolve) => (finish = resolve));
    const gateway = createMcpAppsGateway(fake({ read }).rpc, "/w");
    const { token } = await gateway.beginTurn(O, "p");
    const pending = gateway.handle(token, O, {
      method: "resources/read",
      params: { uri: URI, serverId: "fixture" },
    });
    const outcome = pending.then(
      () => "ok",
      (e: unknown) => e,
    );
    await tick();
    await gateway.end(token, O);
    finish();
    assert.ok(denied(403)(await outcome));
  });
});
