import { personIdFromStored } from "@kody-internal/shared/owner-person-ids.ts";
import { expect, test, vi } from "vitest";
import { CredentialClientError } from "#worker/credentials/credential-client.ts";
import { servePackageAppRequest } from "./package-app-serve.ts";
import { createFixture } from "./package-app-serve.test.support.ts";

const mocks = vi.hoisted(() => ({
  manifest: vi.fn(),
  suppliers: vi.fn(),
  needs: vi.fn(),
  open: vi.fn(),
  buildRead: vi.fn(),
  build: vi.fn(),
}));

vi.mock("#worker/runtime-worker-service.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  hasLocalPackageAppRuntimeBridge: () => true,
}));
vi.mock("#worker/repo/published-source.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  loadPublishedEntityManifest: mocks.manifest,
}));
vi.mock("#worker/credentials/credential-suppliers-flag.ts", () => ({
  isPackageCredentialSuppliersEnabled: mocks.suppliers,
}));
vi.mock(
  "#worker/credentials/credential-needs-closure.ts",
  async (original) => ({
    ...(await original<Record<string, unknown>>()),
    loadPublishedCredentialNeeds: mocks.needs,
  }),
);
vi.mock("#worker/credentials/credential-client.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  openCredentialClient: mocks.open,
}));
vi.mock("./package-app-authority.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  createPackageAppVisitorPersonalRequest: async () => null,
}));
vi.mock("./package-app.ts", () => ({
  prefetchPackageAppBuild: mocks.buildRead,
  createPackageAppCallerContext: async () => ({}),
  buildPackageAppWorker: mocks.build,
}));

function setup(kodyId: string) {
  const { source, savedPackage, manifestContent } = createFixture({ kodyId });
  const manifest = { source, content: manifestContent };
  const usageStarted = Promise.withResolvers<void>();
  const get = vi.fn(async () => {
    usageStarted.resolve();
    return null;
  });
  mocks.manifest.mockResolvedValue(manifest);
  mocks.suppliers.mockResolvedValue(true);
  mocks.build.mockResolvedValue({
    entrypointName: "PackageAppWorker",
    visit: { ticket: null, nonce: null },
    stub: { getEntrypoint: () => ({ fetch: async () => new Response("ok") }) },
  });
  return {
    manifest,
    get,
    usageStarted: usageStarted.promise,
    serve: (agent = false) =>
      servePackageAppRequest({
        request: new Request(
          `https://example.com/@demo-user/packages/${kodyId}`,
        ),
        env: {
          APP_DB: {
            prepare: () => ({ bind: () => ({ run: async () => ({}) }) }),
          },
          BUNDLE_ARTIFACTS_KV: { get },
        } as unknown as Env,
        owner: {
          userId: savedPackage.userId,
          username: "demo-user",
          email: "",
          displayName: "Demo User",
        },
        visitor: {
          userId: personIdFromStored("signed-in-visitor"),
          username: "visitor",
          role: "owner",
        },
        packagePath: {
          kodyId,
          username: "demo-user",
          restPath: "/",
          mount: "username-path",
        },
        resolvedSlug: {
          savedPackage: { ...savedPackage, hasSkills: false, lockedAt: null },
          retired: false,
        },
        resolvedManifestSource: source,
        ...(agent && { dispatch: { agent: true as const } }),
      }),
  };
}

test("signed-in prefetches do not wait for the manifest or supplier flag", async () => {
  const app = setup("parallel-needs-app");
  const suppliers = Promise.withResolvers<boolean>();
  const manifest = Promise.withResolvers<typeof app.manifest>();
  const needsStarted = Promise.withResolvers<void>();
  mocks.suppliers.mockReturnValueOnce(suppliers.promise);
  mocks.manifest.mockReturnValueOnce(manifest.promise);
  mocks.needs.mockImplementationOnce(
    async (input: { loadManifest: () => Promise<unknown> }) => {
      needsStarted.resolve();
      await input.loadManifest();
      return [];
    },
  );

  const response = app.serve();
  await Promise.all([needsStarted.promise, app.usageStarted]);
  expect(mocks.buildRead).toHaveBeenCalledWith(
    expect.objectContaining({ publishedCommit: "commit-1" }),
  );
  expect(app.get).toHaveBeenCalledWith(
    expect.stringContaining("signed-in-visitor"),
    "json",
  );
  manifest.resolve(app.manifest);
  suppliers.resolve(true);
  expect((await response).status).toBe(200);
});

test("required executor needs open concurrently but report the first need in declaration order", async () => {
  const app = setup("parallel-open-app");
  mocks.needs.mockResolvedValueOnce(
    ["calendar", "mail"].map((key) => ({
      key,
      kind: "oauth",
      provider: "google",
      description: key,
      supplier: "executor",
      required: true,
      multiple: false,
    })),
  );
  const first = Promise.withResolvers<{ token: string }>();
  const secondStarted = Promise.withResolvers<void>();
  const error = new CredentialClientError({
    code: "credential_unbound",
    message: "No credential is mapped.",
    retryWith: [],
  });
  mocks.open
    .mockReturnValueOnce(first.promise)
    .mockImplementationOnce(async () => {
      secondStarted.resolve();
      throw error;
    });
  const response = app.serve(true);
  await secondStarted.promise;
  first.reject(error);
  await expect((await response).json()).resolves.toMatchObject({
    error: "app_visitor_consent_required",
    need: "calendar",
  });
});
