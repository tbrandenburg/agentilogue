import { Service } from "@opencode/client/service";

type Endpoint = Awaited<ReturnType<typeof Service.discover>>;
type Discover = () => Promise<Endpoint>;

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const REQUEST_HEADERS = ["accept", "content-type", "last-event-id"] as const;
const RESPONSE_HEADERS = ["cache-control", "content-type", "retry-after"] as const;

export function createNativeOpenCodeProxyHandler(
  expectedOrigin: string | undefined,
  expectedAppOrigin: string | undefined,
  discover: Discover = Service.discover,
  fetcher: typeof fetch = fetch,
) {
  return async (request: Request, target: string[]) => {
    const appOrigin = expectedAppOrigin;
    if (!appOrigin) {
      return Response.json({ error: "Native opencode proxy is unavailable" }, { status: 503 });
    }
    if (request.headers.get("origin") && request.headers.get("origin") !== appOrigin) {
      return Response.json({ error: "Cross-origin request rejected" }, { status: 403 });
    }
    if (!METHODS.has(request.method)) {
      return Response.json({ error: "Method not allowed" }, { status: 405 });
    }
    if (request.method !== "GET" && request.headers.get("origin") !== appOrigin) {
      return Response.json({ error: "Origin required" }, { status: 403 });
    }
    if (
      !expectedOrigin ||
      target[0] !== "api" ||
      target.some((part) => !part || part === "." || part === ".." || part.includes("/"))
    ) {
      return Response.json({ error: "Native opencode proxy is unavailable" }, { status: 503 });
    }

    let endpoint: Endpoint;
    try {
      const discovered = await discover();
      if (!discovered) throw new Error("No running opencode service was discovered");
      endpoint = discovered;
    } catch {
      return Response.json(
        { error: "Could not discover the running opencode service" },
        { status: 503 },
      );
    }

    if (new URL(endpoint.url).origin !== expectedOrigin) {
      return Response.json(
        { error: "Discovered opencode service does not match configuration" },
        {
          status: 503,
        },
      );
    }

    const upstreamUrl = new URL(
      `${target.map(encodeURIComponent).join("/")}${new URL(request.url).search}`,
      `${endpoint.url.replace(/\/+$/, "")}/`,
    );
    const headers = new Headers();
    for (const name of REQUEST_HEADERS) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    for (const [name, value] of Object.entries(Service.headers(endpoint) ?? {})) {
      headers.set(name, value);
    }
    try {
      const upstream = await fetcher(
        new Request(upstreamUrl, {
          method: request.method,
          headers,
          ...(request.method === "GET" ? {} : { body: await request.arrayBuffer() }),
          signal: request.signal,
        }),
      );
      const responseHeaders = new Headers();
      for (const name of RESPONSE_HEADERS) {
        const value = upstream.headers.get(name);
        if (value) responseHeaders.set(name, value);
      }
      if (upstream.headers.get("content-type")?.includes("text/event-stream")) {
        responseHeaders.set("cache-control", "no-cache, no-transform");
      }
      return new Response(upstream.body, {
        status: upstream.status,
        headers: responseHeaders,
      });
    } catch {
      return Response.json(
        { error: "Could not reach the running opencode service" },
        { status: 502 },
      );
    }
  };
}
