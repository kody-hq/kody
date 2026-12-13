import { afterEach, expect, test, vi } from "vitest";
import { parseAuthoredPackageJson } from "#worker/package-registry/manifest.ts";
import { servePackageAppAssetRequest } from "./package-app-assets.ts";
import { applyPackageAppCacheHeaders } from "./package-app-cache-headers.ts";
import { applyPackageAppResponseRewrite } from "./package-app-response-rewrite.ts";
import { buildPublishedSourceSnapshotKvKey } from "./published-runtime-artifacts.ts";

const privateImmutable = "private, max-age=31536000, immutable";
const publicImmutable = "public, max-age=31536000, immutable";
const manifestContent = (immutable = true) =>
  JSON.stringify({
    name: "@demo/assets",
    kody: {
      description: "Immutable asset test fixture",
      app: {
        entry: "./app.ts",
        assets: immutable
          ? { directory: "public", immutable: ["chunks"] }
          : "public",
      },
    },
  });
const manifest = () => parseAuthoredPackageJson({ content: manifestContent() });
const snapshotKey = (commit: string) =>
  buildPublishedSourceSnapshotKvKey({
    sourceId: "source",
    publishedCommit: commit,
  });

function fixture(
  input: {
    files?: Record<string, string>;
    sourceRoot?: string;
    commits?: Array<string>;
    previous?: Record<
      string,
      {
        files: Record<string, string>;
        immutable?: boolean;
        sourceRoot?: string;
        legacySourceRelative?: boolean;
      }
    >;
  } = {},
) {
  const all = vi.fn(async () => ({
    results: (input.commits ?? []).map((published_commit) => ({
      published_commit,
    })),
  }));
  const bind = vi.fn(() => ({ all }));
  const loadSourceFiles = vi.fn(async () => input.files ?? {});
  const getSnapshot = vi.fn(async (key: string) => {
    const commit = input.commits?.find((entry) => snapshotKey(entry) === key);
    if (!commit) return null;
    const old = input.previous?.[commit];
    if (!old) return null;
    const manifestPath = old.sourceRoot
      ? `${old.sourceRoot}/package.json`
      : "package.json";
    return {
      version: 1,
      sourceId: "source",
      entityId: "package",
      entityKind: "package",
      publishedCommit: commit,
      manifestPath,
      sourceRoot: old.sourceRoot ?? "/",
      files: {
        ...old.files,
        [old.legacySourceRelative ? "package.json" : manifestPath]:
          manifestContent(old.immutable),
      },
    };
  });
  const putSnapshot = vi.fn();
  const artifactsFetch = vi.fn();
  return {
    all,
    bind,
    loadSourceFiles,
    getSnapshot,
    putSnapshot,
    artifactsFetch,
    serve: (
      relativePath: string,
      publicImmutableAssets = false,
      method = "GET",
      query = "",
      headers?: HeadersInit,
    ) =>
      servePackageAppAssetRequest({
        request: new Request(
          `https://demo.kody.run/assets/_assets/${relativePath}${query}`,
          { method, headers },
        ),
        env: {
          APP_DB: { prepare: () => ({ bind }) },
          BUNDLE_ARTIFACTS_KV: { get: getSnapshot, put: putSnapshot },
          ARTIFACTS: { fetch: artifactsFetch },
        } as unknown as Env,
        userId: "owner",
        manifest: manifest(),
        savedPackage: {
          id: "package",
          kodyId: "assets",
          sourceId: "source",
          publishedCommit: "current",
          manifestPath: input.sourceRoot
            ? `${input.sourceRoot}/package.json`
            : "package.json",
          sourceRoot: input.sourceRoot ?? "/",
        },
        loadSourceFiles,
        publicHistoryOnly: publicImmutableAssets,
        publicImmutableAssets,
        relativePath,
        appBasePath: "/assets",
        hostedUrl: "https://demo.kody.run/assets",
      }),
  };
}

afterEach(() => vi.unstubAllGlobals());

test("only opted-in public assets skip Cookie variation, and signed-in stays private", async () => {
  const { serve } = fixture({
    files: {
      "public/chunks/chunk.abc.js": "chunk",
      "public/chunks-extra/logo.svg": "logo",
    },
  });
  for (const visible of [true, false]) {
    const optedIn = applyPackageAppCacheHeaders(
      await serve("chunks/chunk.abc.js", visible),
      "anonymous",
    );
    expect(optedIn.headers.get("Cache-Control")).toBe(
      visible ? publicImmutable : privateImmutable,
    );
    expect(optedIn.headers.get("Vary")).toBe(visible ? null : "Cookie");
    const ordinary = await serve("chunks-extra/logo.svg", visible);
    expect(ordinary.headers.get("Cache-Control")).toBe("private, max-age=300");
  }
  const publicAsset = await serve("chunks/chunk.abc.js", true);
  const signedIn = applyPackageAppResponseRewrite(publicAsset, {
    cacheAudience: "signed-in",
  }).response;
  expect(signedIn.headers.get("Cache-Control")).toBe(privateImmutable);
  expect(signedIn.headers.get("Vary")).toBe("Cookie");
  const author = new Response(null, {
    headers: { "Cache-Control": publicImmutable },
  });
  expect(
    applyPackageAppResponseRewrite(author, {
      cacheAudience: "anonymous",
    }).response.headers.get("Vary"),
  ).toBe("Cookie");
});

test("If-None-Match revalidates with weak comparison, lists, and *", async () => {
  const { serve } = fixture({ files: { "public/pack.json": '{"a":1}' } });
  const etag = '"current:public/pack.json"';
  const revalidate = (ifNoneMatch: string) =>
    serve("pack.json", false, "GET", "", { "If-None-Match": ifNoneMatch });
  for (const ifNoneMatch of [etag, `W/${etag}`, `"stale", W/${etag}`, "*"]) {
    const response = await revalidate(ifNoneMatch);
    expect(response.status).toBe(304);
    expect(response.headers.get("ETag")).toBe(etag);
    expect(await response.text()).toBe("");
  }
  const changed = await revalidate('W/"older:public/pack.json"');
  expect(changed.status).toBe(200);
  expect(await changed.text()).toBe('{"a":1}');
});

test("prefers the selected commit and only looks back for paths opted in at both commits", async () => {
  const { serve, bind, getSnapshot } = fixture({
    files: { "public/chunks/current.js": "current" },
    commits: ["purged", "not-opted-in", "previous"],
    previous: {
      "not-opted-in": {
        files: { "public/chunks/wrong.js": "wrong" },
        immutable: false,
      },
      previous: {
        files: {
          "public/chunks/old.js": "old",
          "public/chunks/current.js": "older",
        },
      },
    },
  });
  await expect((await serve("chunks/current.js")).text()).resolves.toBe(
    "current",
  );
  expect(bind).not.toHaveBeenCalled();
  const old = await serve("chunks/old.js", true);
  expect(old.headers.get("Cache-Control")).toBe(publicImmutable);
  await expect(old.text()).resolves.toBe("old");
  expect(bind).toHaveBeenCalledExactlyOnceWith(
    "package",
    "owner",
    "current",
    1,
  );
  expect(getSnapshot.mock.calls).toEqual([
    [snapshotKey("purged"), "json"],
    [snapshotKey("not-opted-in"), "json"],
    [snapshotKey("previous"), "json"],
  ]);
  for (const path of [
    "chunks/wrong.js",
    "chunks/never-published.js",
    "ordinary.js",
  ]) {
    const missing = await serve(path, true);
    expect(missing.status).toBe(404);
    expect(missing.headers.get("Cache-Control")).toBe("no-store");
  }
  expect(bind).toHaveBeenCalledTimes(3);
});

test("retained private chunks are served without reconstructing purged historical snapshots", async () => {
  const { serve, bind, getSnapshot, putSnapshot, artifactsFetch } = fixture({
    commits: ["purged", "previous"],
    previous: { previous: { files: { "public/chunks/old.js": "old" } } },
  });
  const old = await serve("chunks/old.js");
  expect(old.headers.get("Cache-Control")).toBe(privateImmutable);
  await expect(old.text()).resolves.toBe("old");
  expect(bind).toHaveBeenCalledExactlyOnceWith(
    "package",
    "owner",
    "current",
    0,
  );
  const missing = await serve("chunks/purged.js", true);
  expect(missing.status).toBe(404);
  expect(missing.headers.get("Cache-Control")).toBe("no-store");
  expect(getSnapshot).toHaveBeenCalledWith(snapshotKey("purged"), "json");
  expect(artifactsFetch).not.toHaveBeenCalled();
  expect(putSnapshot).not.toHaveBeenCalled();
});

test("current and historical assets use their own package root, not a repo-root sibling", async () => {
  const { serve } = fixture({
    sourceRoot: "apps/current",
    files: {
      "apps/current/public/chunks/current.js": "current bytes",
      "public/chunks/old.js": "wrong current bytes",
    },
    commits: ["previous", "legacy"],
    previous: {
      previous: {
        sourceRoot: "apps/previous",
        files: {
          "apps/previous/public/chunks/old.js": "historical bytes",
          "public/chunks/old.js": "wrong historical bytes",
          "public/chunks/sibling.js": "not a package asset",
        },
      },
      legacy: {
        sourceRoot: "apps/legacy",
        legacySourceRelative: true,
        files: { "public/chunks/legacy.js": "legacy bytes" },
      },
    },
  });
  await expect((await serve("chunks/current.js")).text()).resolves.toBe(
    "current bytes",
  );
  await expect((await serve("chunks/old.js")).text()).resolves.toBe(
    "historical bytes",
  );
  await expect((await serve("chunks/legacy.js")).text()).resolves.toBe(
    "legacy bytes",
  );
  const missing = await serve("chunks/sibling.js");
  expect(missing.status).toBe(404);
  expect(missing.headers.get("Cache-Control")).toBe("no-store");
});

test("edge stores and reuses only public immutable GETs and keys by the full URL", async () => {
  const entries = new Map<string, Response>();
  const match = vi.fn(async (key: Request) => entries.get(key.url)?.clone());
  const put = vi.fn(async (key: Request, response: Response) => {
    entries.set(key.url, response);
  });
  vi.stubGlobal("caches", { default: { match, put } });
  const { serve, loadSourceFiles } = fixture({
    files: {
      "public/chunks/chunk.js": "chunk",
      "public/ordinary.js": "ordinary",
    },
  });
  await serve("chunks/chunk.js", false);
  await serve("ordinary.js", true);
  await serve("chunks/chunk.js", true, "HEAD");
  expect(match).not.toHaveBeenCalled();
  expect(put).not.toHaveBeenCalled();
  await serve("chunks/missing.js", true);
  expect(put).not.toHaveBeenCalled();
  await serve("chunks/chunk.js", true, "GET", "?key=1");
  expect(put).toHaveBeenCalledTimes(1);
  loadSourceFiles.mockClear();
  const hit = await serve("chunks/chunk.js", true, "GET", "?key=1");
  await expect(hit.text()).resolves.toBe("chunk");
  expect(hit.headers.get("x-kody-immutable-asset-serving-version")).toBeNull();
  expect(loadSourceFiles).not.toHaveBeenCalled();
  await serve("chunks/chunk.js", true, "GET", "?key=2");
  expect(loadSourceFiles).toHaveBeenCalledTimes(1);
  expect(put).toHaveBeenCalledTimes(2);
});
