import { createNativeOpenCodeProxyHandler } from "@/lib/native-opencode-proxy";

const expectedOrigin = (() => {
  try {
    return process.env.OPENCODE_NATIVE_URL
      ? new URL(process.env.OPENCODE_NATIVE_URL).origin
      : undefined;
  } catch {
    return undefined;
  }
})();

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const handler = createNativeOpenCodeProxyHandler(
  expectedOrigin,
  process.env.OPENCODE_NATIVE_APP_ORIGIN,
);

type RouteContext = { params: Promise<{ target: string[] }> };

async function handle(request: Request, context: RouteContext) {
  const { target } = await context.params;
  return handler(request, target);
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
