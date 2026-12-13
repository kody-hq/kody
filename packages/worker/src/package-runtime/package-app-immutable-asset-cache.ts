import { workerDefaultCache } from "#app/worker-default-cache.ts";
import { reportHandledError } from "#worker/outbound/typed-failure.ts";
import { markPublicImmutablePackageAppAsset } from "./package-app-cache-headers.ts";

export const publicImmutableAssetCacheControl =
  "public, max-age=31536000, immutable";
const servingVersionHeader = "x-kody-immutable-asset-serving-version";

/** Reuse full public immutable GET responses for the selected serving version. */
export async function serveCachedImmutablePackageAppAsset(input: {
  request: Request;
  servingVersion: string;
  serve: () => Promise<Response>;
  shouldStore: (response: Response) => boolean;
}) {
  const { request, serve } = input;
  if (
    request.method !== "GET" ||
    request.headers.has("Range") ||
    request.headers.has("If-None-Match")
  ) {
    return serve();
  }
  const cache = workerDefaultCache();
  if (!cache) return serve();
  const key = new Request(request.url);
  const cached = await cache.match(key).catch((error: unknown) => {
    reportHandledError("package-app-immutable-asset-cache-match", error);
    return undefined;
  });
  if (
    cached?.status === 200 &&
    cached.headers.get(servingVersionHeader) === input.servingVersion
  ) {
    const headers = new Headers(cached.headers);
    headers.delete(servingVersionHeader);
    return markPublicImmutablePackageAppAsset(
      new Response(cached.body, { headers }),
    );
  }
  await cached?.body?.cancel();
  const response = await serve();
  if (
    response.status === 200 &&
    response.headers.get("Cache-Control") ===
      publicImmutableAssetCacheControl &&
    input.shouldStore(response)
  ) {
    const entry = response.clone();
    entry.headers.set(servingVersionHeader, input.servingVersion);
    await cache.put(key, entry).catch((error: unknown) => {
      reportHandledError("package-app-immutable-asset-cache-put", error);
    });
  }
  return response;
}
