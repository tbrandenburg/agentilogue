import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import { lookup, type LookupAddress } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { pipeline, Readable, Transform } from "node:stream";
import { isTrustedLocalRequest } from "./agent/http-handlers";
import { isLocalAgentOrigin } from "./agent-connection";

const PREFIX = "/api/agent-proxy/";
const MAX_BODY = 1024 * 1024;
const MAX_RESPONSE = 16 * 1024 * 1024;
const MAX_ACTIVE = 8;
const DEADLINE = 15 * 60_000;
const FORWARDED = ["authorization", "content-type", "accept", "a2a-version", "a2a-extensions"];

const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const)
  blocked.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["2620:4f:8000::", 48],
  ["3fff::", 20],
  ["5f00::", 16],
] as const)
  blocked.addSubnet(net, bits, "ipv6");
const globalUnicast = new BlockList();
globalUnicast.addSubnet("2000::", 3, "ipv6");

const groups = (address: string) => {
  const [head = "", tail] = address.split("::");
  const side = (part: string) => (part ? part.split(":").map((hex) => parseInt(hex, 16)) : []);
  const left = side(head);
  const right = tail === undefined ? [] : side(tail);
  return [...left, ...Array<number>(8 - left.length - right.length).fill(0), ...right];
};
const dotted = (high: number = 0, low: number = 0) =>
  [high >> 8, high & 255, low >> 8, low & 255].join(".");

// IPv4 is a denylist. IPv6 is an allowlist: global unicast 2000::/3 minus special-purpose ranges;
// forms embedding an IPv4 address (mapped, NAT64, SIIT, compatible) are judged by that address.
export function isPublicAddress(address: string) {
  const bare = address.replace(/^\[|\]$/g, "");
  if (isIP(bare) === 4) return !blocked.check(bare, "ipv4");
  const dottedTail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(bare);
  if (dottedTail) {
    const [a = 0, b = 0, c = 0, d = 0] = dottedTail[2]!.split(".").map(Number);
    return isPublicAddress(
      `${dottedTail[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`,
    );
  }
  if (isIP(bare) !== 6) return false;
  const g = groups(bare);
  const zero = (from: number, to: number) => g.slice(from, to).every((value) => value === 0);
  if (zero(0, 6)) return false;
  if (zero(0, 4) && g[4] === 0xffff && (g[5] === 0xffff || g[5] === 0))
    return isPublicAddress(dotted(g[6], g[7]));
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return isPublicAddress(dotted(g[6], g[7]));
  return globalUnicast.check(bare, "ipv6") && !blocked.check(bare, "ipv6");
}

const isolation = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "X-Content-Type-Options": "nosniff",
};

const reply = (error: string, status: number) =>
  Response.json({ error }, { status, headers: isolation });

// The target is /api/agent-proxy/<base64url(base URL)><rest>. The base is opaque to Next.js, so
// trailing slashes survive; clients append their own path (rest) to it.
function parseTarget(request: Request) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(PREFIX)) return null;
  const path = url.pathname.slice(PREFIX.length);
  const cut = path.indexOf("/");
  const encoded = cut < 0 ? path : path.slice(0, cut);
  const rest = cut < 0 ? "" : path.slice(cut);
  const base = Buffer.from(encoded, "base64url").toString("utf8");
  if (!encoded || Buffer.from(base).toString("base64url") !== encoded) return null;
  try {
    const parsed = new URL(base);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
      return null;
    if (parsed.hash || parsed.search || /[?#]/.test(base)) return null;
    const target = new URL(parsed.origin);
    target.pathname = rest ? parsed.pathname.replace(/\/$/, "") + rest : parsed.pathname;
    target.search = url.search;
    return target;
  } catch {
    return null;
  }
}

const PROTOCOL_TYPE = /^(application\/json|application\/[\w.+-]+\+json|text\/event-stream)$/;
const NAVIGATION = ["document", "iframe", "frame", "embed", "object"];

// The connection is made to the address that passed the check, which prevents DNS rebinding.
type Resolver = (
  host: string,
  options: { all: true },
  done: (error: Error | null, addresses: LookupAddress[]) => void,
) => void;

export const guardedLookup =
  (allow: (address: string) => boolean, resolve: Resolver = lookup): LookupFunction =>
  (host, options, done) =>
    resolve(host, { all: true }, (error, addresses) => {
      if (error) return done(error, "", 4);
      if (!addresses.length || !addresses.every((entry) => allow(entry.address)))
        return done(new Error("Blocked address"), "", 4);
      if (options.all) return (done as unknown as AllDone)(null, addresses);
      return done(null, addresses[0]!.address, addresses[0]!.family);
    });

type AllDone = (error: Error | null, addresses: LookupAddress[]) => void;

async function readBody(request: Request) {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BODY) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

// `ca` only exists so tests can trust a local fixture; production keeps default verification.
export function createAgentProxyHandler(
  allow: (address: string) => boolean = isPublicAddress,
  ca?: string,
  limits = { responseBytes: MAX_RESPONSE, deadlineMs: DEADLINE, concurrent: MAX_ACTIVE },
  trustedExternalOrigin = process.env.AGENT_TRUSTED_APP_ORIGIN,
) {
  let active = 0;
  return async function proxy(request: Request): Promise<Response> {
    if (!isTrustedLocalRequest(request, false, trustedExternalOrigin))
      return reply("Untrusted agent request", 403);
    const dest = request.headers.get("sec-fetch-dest") ?? "";
    if (NAVIGATION.includes(dest) || request.headers.get("sec-fetch-mode") === "navigate")
      return reply("Navigation to agent responses is not allowed", 403);
    if (!["GET", "POST", "DELETE"].includes(request.method))
      return reply("Method not allowed", 405);
    const target = parseTarget(request);
    if (!target) return reply("Invalid agent target", 400);
    if (request.headers.has("authorization") && target.protocol !== "https:")
      return reply("Credentials require an https agent endpoint", 400);
    if (target.protocol !== "https:" && !isLocalAgentOrigin(target.href))
      return reply("Remote agents require https", 400);
    if (isIP(target.hostname.replace(/^\[|\]$/g, "")) && !allow(target.hostname))
      return reply("Agent target is not allowed", 403);
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > MAX_BODY) return reply("Request too large", 413);
    const body = request.method === "GET" ? undefined : await readBody(request);
    if (body === null) return reply("Request too large", 413);
    const headers: Record<string, string> = {};
    for (const name of FORWARDED) {
      const value = request.headers.get(name);
      if (value) headers[name] = value;
    }
    if (body?.length) headers["content-length"] = String(body.length);
    if (active >= limits.concurrent) return reply("Too many active agent requests", 429);
    active++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      active--;
    };
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(limits.deadlineMs)]);
    return new Promise<Response>((resolve) => {
      const upstream = send(
        target,
        {
          method: request.method,
          headers,
          signal,
          timeout: 60_000,
          agent: false,
          lookup: guardedLookup(allow),
          ...(ca ? { ca } : {}),
        },
        (response) => {
          const status = response.statusCode ?? 502;
          const reject = (message: string) => {
            response.destroy();
            release();
            resolve(reply(message, 502));
          };
          if (status >= 300 && status < 400) return reject("Agent redirects are not followed");
          const out = new Headers(isolation);
          const type = (response.headers as IncomingHttpHeaders)["content-type"];
          const noBody = status === 204 || status === 205 || status === 304;
          if (!noBody && !PROTOCOL_TYPE.test(type?.split(";")[0]?.trim().toLowerCase() ?? ""))
            return reject("Unsupported agent response type");
          if (Number(response.headers["content-length"] ?? 0) > limits.responseBytes)
            return reject("Agent response too large");
          if (type) out.set("content-type", type);
          if (noBody) {
            response.destroy();
            release();
            return resolve(new Response(null, { status, headers: out }));
          }
          let bytes = 0;
          const bounded = new Transform({
            transform(chunk: Buffer, _encoding, done) {
              bytes += chunk.length;
              if (bytes > limits.responseBytes) {
                done(new Error("Agent response too large"));
                return;
              }
              done(null, chunk);
            },
          });
          // pipeline propagates upstream failures and downstream cancellation in both directions.
          // An oversized or interrupted stream must fail, not be silently truncated or retried.
          bounded.once("error", release);
          bounded.once("close", release);
          pipeline(response, bounded, release);
          resolve(
            new Response(Readable.toWeb(bounded) as ReadableStream, { status, headers: out }),
          );
        },
      );
      upstream.on("timeout", () => upstream.destroy(new Error("timeout")));
      upstream.on("error", () => {
        release();
        resolve(reply("Agent request failed", 502));
      });
      upstream.end(body);
    });
  };
}
