import type * as PackageAppCookieHttponlyModule from "#worker/package-runtime/package-app-cookie-httponly.ts";
import type * as PackageAppOauthGrantsModule from "#app/package-app-oauth-grants.ts";
import type * as CredentialClientModule from "#worker/credentials/credential-client.ts";
import type * as CredentialNeedsClosureModule from "#worker/credentials/credential-needs-closure.ts";
import type * as PackageAppAuthorityModule from "#worker/package-runtime/package-app-authority.ts";
import {
  ownerIdFromStored,
  personIdFromStored,
} from "@kody-internal/shared/owner-person-ids.ts";
import { kodyDevErrorHeader } from "@kody-internal/shared/kody-dev-error.ts";
import { expect, test, vi } from "vitest";
import type * as PackageSourceModule from "#worker/package-registry/source.ts";
import { PublishedCredentialNeedsMissingError } from "#worker/credentials/credential-needs-closure.ts";
import type * as CredentialSuppliersFlag from "#worker/credentials/credential-suppliers-flag.ts";
import {
  consoleError,
  consoleWarn,
} from "#worker/test-support/console-spies.ts";
import { ComputeOverageLimitError } from "#worker/entitlements/errors.ts";
import { CredentialClientError } from "#worker/credentials/credential-client.ts";
import { PackageSourceNotPublishedError } from "#worker/repo/source-not-published-error.ts";
import { sandboxCpuLimitExecutionMessage } from "#mcp/sandbox-cpu-limit.ts";
import {
  packageAppDispatchTimingHeader,
  packageAppRuntimeErrorHeader,
  packageAppRuntimeRunIdHeader,
} from "./package-app-diagnostics.ts";
import {
  servePackageAppRequest,
  createPackageCodeRequest,
} from "./package-app-serve.ts";
import {
  filterPackageAppRequestCookies,
  packageAppCookiePrefix,
} from "./package-app-cookie-prefix.ts";
import { parseServerTimingHeader } from "#worker/server-timing.ts";
import {
  createFixture,
  type FixtureOptions,
} from "./package-app-serve.test.support.ts";

// Existing serve tests exercise the local construction path (index/platform/
// runtime scripts that export PackageAppRuntimeBridge). Slim-origin forward
// coverage lives in package-app-serve-slim-origin.node.test.ts.
vi.mock("#worker/runtime-worker-service.ts", () => ({
  hasLocalPackageAppRuntimeBridge: () => true,
  getRuntimeWorkerService: () => null,
  requireLocalPackageAppRuntimeBridge: () => {
    throw new Error(
      "requireLocalPackageAppRuntimeBridge should not run in serve unit tests that mock buildPackageAppWorker",
    );
  },
  packageAppRuntimeBridgeMissingMessage: "bridge-missing",
  packageAppRuntimeForwardUnavailableMessage: "forward-unavailable",
}));

const mockModule = vi.hoisted(() => ({
  getSavedPackageById: vi.fn(),
  resolveSavedPackageRef: vi.fn(),
  getEntitySourceById: vi.fn(),
  loadPublishedEntityManifest: vi.fn(),
  buildPackageAppWorker: vi.fn(),
  loadPackageSourceBySourceId: vi.fn(),
  loadPublishedBundleArtifactByIdentity: vi.fn(),
  persistPublishedBundleArtifact: vi.fn(),
  createWorker: vi.fn(),
  packageRealtimeConnect: vi.fn(),
  beginRunRecord: vi.fn((..._args: Array<unknown>): unknown => undefined),
  finishRunRecord: vi.fn(async (..._args: Array<unknown>) => true),
  loadPublishedCredentialNeeds: vi.fn(
    async (..._args: Array<unknown>) => [] as Array<unknown>,
  ),
  isPackageCredentialSuppliersEnabled: vi.fn(
    async (
      _input: Parameters<
        typeof CredentialSuppliersFlag.isPackageCredentialSuppliersEnabled
      >[0],
    ) => false,
  ),
  findLivePackageAppOauthGrant: vi.fn(
    async (..._args: Array<unknown>): Promise<unknown> => null,
  ),
  createPackageAppVisitorPersonalRequest: vi.fn(
    async (_input: { visitor: unknown }) => null,
  ),
  openCredentialClient: vi.fn(async (..._args: Array<unknown>) => ({
    token: "credential-handle",
  })),
  resolveCachedArtifactSourceHead: vi.fn(
    async (
      ..._args: Array<unknown>
    ): Promise<{
      branch: string;
      commit: string | null;
    }> => ({ branch: "main", commit: "commit-1" }),
  ),
}));

vi.mock("#worker/repo/artifact-head-cache.ts", () => ({
  resolveCachedArtifactSourceHead: (...args: Array<unknown>) =>
    mockModule.resolveCachedArtifactSourceHead(...args),
}));

const cookieWarningMock = vi.hoisted(() => ({
  record: vi.fn(async (..._args: Array<unknown>) => undefined),
}));

vi.mock(
  "#worker/package-runtime/package-app-cookie-httponly.ts",
  async (importOriginal) => {
    const actual =
      await importOriginal<typeof PackageAppCookieHttponlyModule>();
    return {
      ...actual,
      recordPackageAppCookieFindings: (...args: Array<unknown>) =>
        cookieWarningMock.record(...args),
    };
  },
);

vi.mock("#worker/run-records/service.ts", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  beginRunRecord: (...args: Array<unknown>) =>
    mockModule.beginRunRecord(...args),
  finishRunRecord: (...args: Array<unknown>) =>
    mockModule.finishRunRecord(...args),
}));

vi.mock("#worker/package-registry/source.ts", async () => {
  const actual = await vi.importActual<typeof PackageSourceModule>(
    "#worker/package-registry/source.ts",
  );
  return {
    ...actual,
    loadPackageSourceBySourceId: (...args: Array<unknown>) =>
      mockModule.loadPackageSourceBySourceId(...args),
    loadServingPackageSourceBySourceId: (...args: Array<unknown>) =>
      mockModule.loadPackageSourceBySourceId(...args),
  };
});

vi.mock("#worker/package-runtime/realtime-session.ts", () => ({
  packageRealtimeSessionRpc: () => ({
    connect: (...args: Array<unknown>) =>
      mockModule.packageRealtimeConnect(...args),
  }),
}));

vi.mock(
  "#worker/credentials/credential-needs-closure.ts",
  async (importOriginal) => ({
    ...(await importOriginal<typeof CredentialNeedsClosureModule>()),
    loadPublishedCredentialNeeds: (...args: Array<unknown>) =>
      mockModule.loadPublishedCredentialNeeds(...args),
  }),
);

vi.mock("#worker/credentials/credential-suppliers-flag.ts", () => ({
  isPackageCredentialSuppliersEnabled: (
    ...args: Parameters<
      typeof CredentialSuppliersFlag.isPackageCredentialSuppliersEnabled
    >
  ) => mockModule.isPackageCredentialSuppliersEnabled(...args),
}));

vi.mock("#app/package-app-oauth-grants.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof PackageAppOauthGrantsModule>()),
  findLivePackageAppOauthGrant: (...args: Array<unknown>) =>
    mockModule.findLivePackageAppOauthGrant(...args),
}));

vi.mock("#worker/credentials/credential-client.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof CredentialClientModule>();
  return {
    ...actual,
    openCredentialClient: (...args: Array<unknown>) =>
      mockModule.openCredentialClient(...args),
  };
});

vi.mock(
  "#worker/package-runtime/package-app-authority.ts",
  async (importOriginal) => {
    const actual = await importOriginal<typeof PackageAppAuthorityModule>();
    return {
      ...actual,
      createPackageAppVisitorPersonalRequest: (
        ...args: Parameters<
          typeof actual.createPackageAppVisitorPersonalRequest
        >
      ) => mockModule.createPackageAppVisitorPersonalRequest(...args),
    };
  },
);

vi.mock("#worker/package-runtime/published-bundle-artifacts.ts", async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    "#worker/package-runtime/published-bundle-artifacts.ts",
  );
  return {
    ...actual,
    loadPublishedBundleArtifactByIdentity: (...args: Array<unknown>) =>
      mockModule.loadPublishedBundleArtifactByIdentity(...args),
    persistPublishedBundleArtifact: (...args: Array<unknown>) =>
      mockModule.persistPublishedBundleArtifact(...args),
  };
});

vi.mock("#worker/worker-bundler-modules.ts", () => ({
  importWorkerBundler: async () => ({
    createWorker: (...args: Array<unknown>) => mockModule.createWorker(...args),
  }),
}));

vi.mock("#worker/package-registry/repo.ts", () => ({
  getSavedPackageById: (...args: Array<unknown>) =>
    mockModule.getSavedPackageById(...args),
  resolveSavedPackageRef: (...args: Array<unknown>) =>
    mockModule.resolveSavedPackageRef(...args),
}));

vi.mock("#worker/repo/entity-sources.ts", () => ({
  getEntitySourceById: (...args: Array<unknown>) =>
    mockModule.getEntitySourceById(...args),
}));

vi.mock("#worker/repo/published-source.ts", () => ({
  loadPublishedEntityManifest: (...args: Array<unknown>) =>
    mockModule.loadPublishedEntityManifest(...args),
  loadPublishedEntitySource: vi.fn(),
}));

vi.mock("#worker/package-runtime/package-app.ts", () => ({
  prefetchPackageAppBuild: () => undefined,
  createPackageAppCallerContext: async (input: {
    user: { userId: string; email: string; displayName: string };
  }) => ({
    user: input.user,
  }),
  buildPackageAppWorker: (...args: Array<unknown>) =>
    mockModule.buildPackageAppWorker(...args),
}));

function seedFixture(options?: FixtureOptions) {
  const fixture = createFixture(options);
  mockModule.isPackageCredentialSuppliersEnabled.mockResolvedValue(false);
  mockModule.loadPublishedCredentialNeeds.mockResolvedValue([]);
  mockModule.findLivePackageAppOauthGrant.mockResolvedValue(null);
  mockModule.openCredentialClient.mockResolvedValue({
    token: "credential-handle",
  });
  mockModule.getSavedPackageById.mockResolvedValue(null);
  mockModule.resolveSavedPackageRef.mockImplementation(
    async (_db: unknown, input: { userId: string; ref: string }) =>
      input.userId === fixture.savedPackage.userId &&
      input.ref === fixture.savedPackage.kodyId
        ? fixture.savedPackage
        : null,
  );
  mockModule.getEntitySourceById.mockImplementation(
    async (_db: unknown, sourceId: string) =>
      sourceId === fixture.source.id ? fixture.source : null,
  );
  mockModule.loadPublishedEntityManifest.mockImplementation(
    async (input: { sourceId: string }) => {
      if (input.sourceId !== fixture.source.id) {
        throw new Error(`No manifest for ${input.sourceId}`);
      }
      return { source: fixture.source, content: fixture.manifestContent };
    },
  );
  mockModule.buildPackageAppWorker.mockResolvedValue({
    entrypointName: "PackageAppWorker",
    visit: { ticket: null, nonce: null },
    stub: {
      getEntrypoint: () => ({
        async fetch() {
          return new Response("ok");
        },
      }),
    },
  });
  return fixture;
}

/** Accepts the deferred last-opened write a signed-in page visit makes. */
const lastOpenedOnlyDb = {
  prepare: () => ({ bind: () => ({ run: async () => ({}) }) }),
};

async function serveHelloWorld(input?: {
  kodyId?: string;
  restPath?: string;
  init?: RequestInit;
  dispatch?: { synthetic: true } | { agent: true };
  /** Serve an agent's visit acting as one of the owner's profiles. */
  profileId?: string;
  mount?: "username-path" | "user-subdomain";
  externalVisitor?: { db: D1Database };
  env?: Partial<Env>;
  /** Serve as an internet-visible outsider instead of the owner. */
  outsider?: {
    identity?: {
      userId: ReturnType<typeof personIdFromStored>;
      username: string;
    } | null;
    consentPrincipal?: {
      userId: ReturnType<typeof personIdFromStored>;
      username: string;
    } | null;
  };
}) {
  const kodyId = input?.kodyId ?? "perf-app";
  const restPath = input?.restPath ?? "/";
  const mount = input?.mount ?? "username-path";
  const requestPath =
    mount === "user-subdomain"
      ? `/${kodyId}${restPath === "/" ? "" : restPath}`
      : `/@demo-user/packages/${kodyId}${restPath === "/" ? "" : restPath}`;
  const requestOrigin =
    mount === "user-subdomain"
      ? "https://demo-user.kody.run"
      : "https://example.com";
  return await servePackageAppRequest({
    request: new Request(`${requestOrigin}${requestPath}`, input?.init),
    env: {
      APP_DB: input?.externalVisitor?.db ?? lastOpenedOnlyDb,
      BUNDLE_ARTIFACTS_KV: {},
      ...input?.env,
    } as Env,
    owner: {
      userId: ownerIdFromStored("user-1"),
      username: "demo-user",
      email: "demo-user@example.com",
      displayName: "Demo User",
    },
    visitSession: input?.outsider
      ? null
      : {
          stableUserId: "user-1",
          issuedAt: Date.now(),
          expiresAt: Date.now() + 60_000,
          handle: "demo-user",
          kodyId,
        },
    visitor: input?.outsider
      ? null
      : input?.externalVisitor
        ? {
            userId: personIdFromStored("outside-visitor"),
            username: "visitor",
            role: null,
          }
        : {
            userId: personIdFromStored("user-1"),
            username: "demo-user",
            role: "owner",
            ...(input?.profileId
              ? {
                  credential: {
                    scopes: null,
                    profileId: input.profileId,
                    profileChain: [input.profileId],
                    profileOrgId: ownerIdFromStored("user-1"),
                  },
                }
              : {}),
          },
    ...(input?.outsider
      ? {
          identity: input.outsider.identity ?? null,
          consentPrincipal: input.outsider.consentPrincipal ?? null,
          approvedPublishedCommit: "commit-1",
        }
      : {}),
    packagePath: {
      username: "demo-user",
      kodyId,
      restPath,
      mount,
    },
    dispatch: input?.dispatch,
  });
}

test("an unconfirmed outside visitor cannot start an app request or realtime session", async () => {
  const fixture = seedFixture();
  const prepare = vi.fn(() => ({
    bind: vi.fn(() => ({ first: async () => null })),
  }));
  const db = { prepare } as unknown as D1Database;
  const externalVisitor = { db };
  mockModule.buildPackageAppWorker.mockClear();
  mockModule.beginRunRecord.mockClear();
  mockModule.packageRealtimeConnect.mockClear();

  const browser = await serveHelloWorld({
    externalVisitor,
    init: { headers: { "Sec-Fetch-Mode": "navigate", Accept: "text/html" } },
  });
  expect(browser.status).toBe(302);
  expect(browser.headers.get("Set-Cookie")).toBeNull();
  const consent = new URL(browser.headers.get("Location") ?? "");
  expect(consent.pathname).toBe("/oauth/package-app/run-as-me");
  expect(consent.searchParams.get("returnTo")).toBe(
    `/@demo-user/packages/${fixture.savedPackage.kodyId}/open`,
  );

  const post = await serveHelloWorld({
    externalVisitor,
    init: { method: "POST", body: "payload" },
  });
  expect(post.status).toBe(403);
  await expect(post.json()).resolves.toMatchObject({
    error: "app_run_confirmation_required",
  });
  const realtime = await serveHelloWorld({
    externalVisitor,
    restPath: "/-/realtime",
    init: { headers: { Upgrade: "websocket" } },
  });
  expect(realtime.status).toBe(403);

  prepare.mockImplementationOnce(() => {
    throw new Error("consent database unavailable");
  });
  await expect(serveHelloWorld({ externalVisitor })).rejects.toThrow(
    "consent database unavailable",
  );
  expect(mockModule.buildPackageAppWorker).not.toHaveBeenCalled();
  expect(mockModule.beginRunRecord).not.toHaveBeenCalled();
  expect(mockModule.packageRealtimeConnect).not.toHaveBeenCalled();
});

function optionalOnlyExecutorNeeds() {
  seedFixture();
  mockModule.isPackageCredentialSuppliersEnabled.mockResolvedValue(true);
  mockModule.loadPublishedCredentialNeeds.mockResolvedValue([
    {
      key: "calendar",
      kind: "oauth",
      provider: "google",
      description: "Read the calendar",
      supplier: "executor",
      required: false,
      multiple: false,
    },
  ]);
  const appRequests: Array<Request> = [];
  mockModule.buildPackageAppWorker.mockResolvedValue({
    entrypointName: "PackageAppWorker",
    visit: { ticket: null, nonce: null },
    stub: {
      getEntrypoint: () => ({
        async fetch(request: Request) {
          appRequests.push(request);
          return new Response("ok");
        },
      }),
    },
  });
  return appRequests;
}

const outsiderPerson = {
  userId: personIdFromStored("user-outsider"),
  username: "outsider",
};

test.each([
  {
    mount: "username-path",
    host: "example.com",
    returnTo: "/@demo-user/packages/perf-app",
  },
  {
    mount: "user-subdomain",
    host: "demo-user.kody.run",
    returnTo: "/perf-app",
  },
] as const)(
  "required executor credentials redirect $mount visitors to consent before serving app content",
  async ({ mount, host, returnTo }) => {
    seedFixture();
    mockModule.isPackageCredentialSuppliersEnabled.mockResolvedValue(true);
    mockModule.loadPublishedCredentialNeeds.mockResolvedValue([
      {
        key: "calendar",
        kind: "oauth",
        provider: "google",
        description: "Read the calendar",
        supplier: "executor",
        required: true,
        multiple: false,
      },
    ]);
    mockModule.openCredentialClient.mockRejectedValue(
      new CredentialClientError({
        code: "credential_unbound",
        message: "No credential is mapped.",
        retryWith: [],
      }),
    );

    const response = await serveHelloWorld({ mount });
    const location = response.headers.get("location");
    expect(response.status).toBe(302);
    expect(location).not.toBeNull();
    const loginUrl = new URL(location!);
    expect(loginUrl.hostname).toBe(host);
    expect(loginUrl.pathname).toBe("/-/auth/login");
    expect(loginUrl.searchParams.get("scope")).toBe("profile need:calendar");
    expect(loginUrl.searchParams.get("prompt")).toBe("consent");
    expect(loginUrl.searchParams.get("app")).toBe("perf-app");
    expect(loginUrl.searchParams.get("return_to")).toBe(returnTo);
    expect(mockModule.buildPackageAppWorker).not.toHaveBeenCalled();
  },
);

test("optional-only executor needs send a member without a grant to consent once", async () => {
  seedFixture();
  mockModule.isPackageCredentialSuppliersEnabled.mockResolvedValue(true);
  mockModule.loadPublishedCredentialNeeds.mockResolvedValue([
    {
      key: "calendar",
      kind: "oauth",
      provider: "google",
      description: "Read the calendar",
      supplier: "executor",
      required: false,
      multiple: false,
    },
  ]);

  const first = await serveHelloWorld();
  expect(first.status).toBe(302);
  const loginUrl = new URL(first.headers.get("location")!);
  expect(loginUrl.searchParams.get("scope")).toBe("profile need:calendar");
  expect(mockModule.openCredentialClient).not.toHaveBeenCalled();

  mockModule.findLivePackageAppOauthGrant.mockResolvedValue({
    id: "grant-1",
    scopes: ["profile"],
  });
  const afterDecline = await serveHelloWorld();
  expect(afterDecline.status).toBe(200);
});

test("optional-only executor needs send a signed-in outsider without a grant to consent, without exposing them to the app", async () => {
  const appRequests = optionalOnlyExecutorNeeds();
  mockModule.findLivePackageAppOauthGrant.mockResolvedValue(null);

  const response = await serveHelloWorld({
    outsider: { consentPrincipal: outsiderPerson },
  });
  expect(response.status).toBe(302);
  const loginUrl = new URL(response.headers.get("location")!);
  expect(loginUrl.searchParams.get("scope")).toBe("profile need:calendar");
  expect(loginUrl.searchParams.get("prompt")).toBe("consent");
  expect(mockModule.findLivePackageAppOauthGrant).toHaveBeenCalledWith(
    expect.objectContaining({ personId: outsiderPerson.userId }),
  );
  expect(mockModule.buildPackageAppWorker).not.toHaveBeenCalled();
  expect(appRequests).toEqual([]);
});

test("a consented outsider with optional-only executor needs is served with identity", async () => {
  const appRequests = optionalOnlyExecutorNeeds();
  mockModule.findLivePackageAppOauthGrant.mockResolvedValue({
    id: "grant-outsider",
    scopes: ["profile"],
    lastUsedAt: new Date().toISOString(),
  });

  const response = await serveHelloWorld({
    outsider: { identity: outsiderPerson },
  });
  expect(response.status).toBe(200);
  expect(appRequests).toHaveLength(1);
  expect(appRequests[0]!.headers.get("X-Kody-Visitor")).toContain("outsider");
});

test("a consent principal never reaches the app when an anonymous serve goes through", async () => {
  const appRequests = optionalOnlyExecutorNeeds();
  // A grant with no identity resolved still serves anonymously.
  mockModule.findLivePackageAppOauthGrant.mockResolvedValue({
    id: "grant-outsider",
    scopes: ["profile"],
  });

  const response = await serveHelloWorld({
    outsider: { consentPrincipal: outsiderPerson },
  });
  expect(response.status).toBe(200);
  expect(appRequests).toHaveLength(1);
  expect(appRequests[0]!.headers.get("X-Kody-Visitor")).toBeNull();
  const runtime = mockModule.buildPackageAppWorker.mock.calls[0]?.[0]?.runtime;
  expect(runtime?.executorVisit).toBeNull();
  expect(JSON.stringify(runtime ?? {})).not.toContain("user-outsider");
});

test("a signed-out visitor with optional-only executor needs is served without consent", async () => {
  const appRequests = optionalOnlyExecutorNeeds();
  mockModule.findLivePackageAppOauthGrant.mockResolvedValue(null);

  const response = await serveHelloWorld({ outsider: {} });
  expect(response.status).toBe(200);
  expect(appRequests).toHaveLength(1);
});

test("an agent visit gets the consent link, or a profile grant error when the need opens for the person alone", async () => {
  seedFixture();
  mockModule.isPackageCredentialSuppliersEnabled.mockResolvedValue(true);
  mockModule.loadPublishedCredentialNeeds.mockResolvedValue([
    {
      key: "calendar",
      kind: "oauth",
      provider: "google",
      description: "Read the calendar",
      supplier: "executor",
      required: true,
      multiple: false,
    },
  ]);
  const unbound = new CredentialClientError({
    code: "credential_unbound",
    message: "No credential is mapped.",
    retryWith: [],
  });
  const serve = async () =>
    await serveHelloWorld({
      dispatch: { agent: true },
      profileId: "profile-1",
    });

  // Nothing usable is mapped even for the person: they must consent again.
  mockModule.openCredentialClient.mockRejectedValue(unbound);
  const consent = await serve();
  expect(consent.status).toBe(403);
  expect(consent.headers.get("X-Kody-Visitor-Consent")).toBe("required");
  expect(await consent.json()).toMatchObject({
    error: "app_visitor_consent_required",
    need: "calendar",
    consent_url: expect.stringContaining("/-/auth/login"),
  });

  // The need opens for the person, so only the profile lacks the credential.
  mockModule.openCredentialClient.mockReset();
  mockModule.openCredentialClient.mockRejectedValueOnce(unbound);
  mockModule.openCredentialClient.mockResolvedValue({} as never);
  mockModule.createPackageAppVisitorPersonalRequest.mockClear();
  const denied = await serve();
  expect(denied.status).toBe(403);
  // The first try is the profile's; the retry drops it and asks as the person.
  expect(
    mockModule.createPackageAppVisitorPersonalRequest.mock.calls.map(
      ([input]) =>
        (input.visitor as { credential?: { profileId?: string } | null })
          .credential?.profileId ?? null,
    ),
  ).toEqual(["profile-1", null]);
  expect(denied.headers.get("X-Kody-Visitor-Consent")).toBeNull();
  expect(await denied.json()).toMatchObject({
    error: "app_profile_credential_required",
    need: "calendar",
  });
  expect(mockModule.buildPackageAppWorker).not.toHaveBeenCalled();
});

test("required executor credential failures do not redirect non-GET requests", async () => {
  seedFixture();
  mockModule.isPackageCredentialSuppliersEnabled.mockResolvedValue(true);
  mockModule.loadPublishedCredentialNeeds.mockResolvedValue([
    {
      key: "calendar",
      kind: "oauth",
      provider: "google",
      description: "Read the calendar",
      supplier: "executor",
      required: true,
      multiple: false,
    },
  ]);
  mockModule.openCredentialClient.mockRejectedValue(
    new CredentialClientError({
      code: "credential_unbound",
      message: "No credential is mapped.",
      retryWith: [],
    }),
  );
  consoleError.mockImplementation(() => {});

  const response = await serveHelloWorld({
    init: { method: "POST", body: "request-body" },
  });

  expect(response.status).not.toBe(302);
  expect(response.headers.get("location")).toBeNull();
  expect(await response.text()).toContain("Package app could not be prepared");
  expect(mockModule.buildPackageAppWorker).not.toHaveBeenCalled();
  expect(consoleError).toHaveBeenCalledWith(
    "Package app handler failed:",
    expect.objectContaining({
      body: expect.objectContaining({ code: "credential_unbound" }),
    }),
  );
});

const clientModuleName = "client.0123456789abcdef.js";

const clientAppKodyId = "client-app";

function withApp(manifestContent: string, app: Record<string, string>) {
  const manifest = JSON.parse(manifestContent);
  return JSON.stringify({ ...manifest, kody: { ...manifest.kody, app } });
}

function stubFreshSource(
  source: unknown,
  manifestContent: string,
  files: Record<string, string>,
) {
  mockModule.loadPackageSourceBySourceId.mockResolvedValue({
    source,
    manifest: JSON.parse(manifestContent),
    files: {
      "package.json": manifestContent,
      "src/app.ts": 'export default { fetch() { return new Response("ok") } }',
      ...files,
    },
  });
}

function seedClientAndAssets() {
  const fixture = seedFixture({
    kodyId: clientAppKodyId,
    app: {
      entry: "./src/app.ts",
      client: "./src/client.ts",
      assets: "./public",
    },
  });
  mockModule.loadPublishedBundleArtifactByIdentity.mockImplementation(
    async (input: { kind: string; entryPoint: string }) =>
      input.kind === "app-client" && input.entryPoint === "src/client.ts"
        ? {
            row: {
              id: "row-client",
              publishedCommit: fixture.source.published_commit,
            },
            artifact: {
              mainModule: clientModuleName,
              modules: { [clientModuleName]: 'export const hello = "hi"' },
              publishedCommit: fixture.source.published_commit,
            },
          }
        : null,
  );
  stubFreshSource(fixture.source, fixture.manifestContent, {
    "src/client.ts": 'export const hello = "hi"',
    "public/styles.css": "body { color: red }",
    "public/img/dot.png": "\u0089PNG\r\n\u001a\n",
    "public/client.production.js": 'console.log("static, not the bundle")',
  });
  return fixture;
}

function asset(path: string, init?: RequestInit, kodyId = clientAppKodyId) {
  return serveHelloWorld({ kodyId, restPath: `/_assets/${path}`, init });
}

test("createPackageCodeRequest strips credentials and filters package cookies", () => {
  const prefix = "__kapp_123456789abc_";
  const request = createPackageCodeRequest(
    new Request("https://example.com/app", {
      headers: {
        Cookie: `${prefix}a=1; kody_session=x; __kapp_sibling_b=2`,
        Authorization: "Bearer secret",
        "Proxy-Authorization": "Bearer secret",
        "X-Kody-Visitor": "forged",
      },
    }),
    "https://example.com/app",
    { cookiePrefix: prefix },
  );
  expect(request.headers.get("Cookie")).toBe(`${prefix}a=1`);
  expect(request.headers.has("Authorization")).toBe(false);
  expect(request.headers.has("Proxy-Authorization")).toBe(false);
  expect(request.headers.has("X-Kody-Visitor")).toBe(false);
});

test("createPackageCodeRequest keeps deleting cookies without a package prefix", () => {
  const request = createPackageCodeRequest(
    new Request("https://example.com/app", {
      headers: { Cookie: "session=value" },
    }),
  );
  expect(request.headers.has("Cookie")).toBe(false);
});

test("package app request cookies allow own, Host, and Secure cookie prefixes only", () => {
  expect(
    filterPackageAppRequestCookies(
      [
        "__kapp_123456789abc_session=1",
        "__Host-__kapp_123456789abc_host=2",
        "__Secure-__kapp_123456789abc_secure=3",
        "kody_session=x",
        "__Host-kody_pkg_session_hash=x",
        "__kapp_sibling_other=4",
      ].join("; "),
      "__kapp_123456789abc_",
    ),
  ).toBe(
    "__kapp_123456789abc_session=1; __Host-__kapp_123456789abc_host=2; __Secure-__kapp_123456789abc_secure=3",
  );
});

test("package-app serve filters response cookies and inbound cookies by package id", async () => {
  const fixture = seedFixture();
  const prefix = await packageAppCookiePrefix(fixture.savedPackage.id);
  let appCookie: string | null = null;
  mockModule.buildPackageAppWorker.mockResolvedValue({
    entrypointName: "PackageAppWorker",
    visit: { ticket: null, nonce: null },
    stub: {
      getEntrypoint: () => ({
        async fetch(request: Request) {
          appCookie = request.headers.get("Cookie");
          return new Response("ok", {
            headers: [
              ["Set-Cookie", `${prefix}a=1; Path=/; HttpOnly`],
              ["Set-Cookie", "other=1; Path=/"],
            ],
          });
        },
      }),
    },
  });
  consoleWarn.mockImplementation(() => {});
  const response = await serveHelloWorld({
    init: {
      headers: {
        Cookie: `${prefix}a=1; kody_session=x; __kapp_000000000000_b=2`,
      },
    },
  });
  expect(appCookie).toBe(`${prefix}a=1`);
  expect(response.headers.getSetCookie()).toEqual([
    `${prefix}a=1; Path=/; HttpOnly`,
  ]);
  expect(consoleWarn).toHaveBeenCalledWith(
    "package-app-set-cookie-name-dropped",
    expect.objectContaining({ dropped: ["other"] }),
  );
});

test("package-app serve adds HttpOnly to author auth cookies and records a finding", async () => {
  const fixture = seedFixture();
  const prefix = await packageAppCookiePrefix(fixture.savedPackage.id);
  cookieWarningMock.record.mockClear();
  mockModule.buildPackageAppWorker.mockResolvedValue({
    entrypointName: "PackageAppWorker",
    visit: { ticket: null, nonce: null },
    stub: {
      getEntrypoint: () => ({
        async fetch() {
          return new Response("ok", {
            headers: [
              ["Set-Cookie", `${prefix}session=x; Path=/`],
              ["Set-Cookie", "session=x; Path=/"],
            ],
          });
        },
      }),
    },
  });
  consoleWarn.mockImplementation(() => {});
  consoleWarn.mockClear();

  const response = await serveHelloWorld();

  expect(response.headers.getSetCookie()).toEqual([
    `${prefix}session=x; Path=/; HttpOnly`,
  ]);
  expect(consoleWarn).toHaveBeenCalledWith(
    "package-app-set-cookie-name-dropped",
    expect.objectContaining({ dropped: ["session"] }),
  );
  expect(cookieWarningMock.record).toHaveBeenCalledWith(
    expect.objectContaining({
      packageId: fixture.savedPackage.id,
      hostname: "example.com",
      pathname: "/@demo-user/packages/perf-app",
      findings: [{ cookieName: `${prefix}session`, reason: "added_httponly" }],
    }),
  );
  expect(consoleWarn).not.toHaveBeenCalledWith(
    "package-app-cookie-httponly",
    expect.anything(),
  );
});

test("package-app serve honors client-readable cookies and protects other auth cookies", async () => {
  const fixture = seedFixture({
    kodyId: "client-readable-cookie-app",
    app: {
      entry: "./src/app.ts",
      cookies: { clientReadable: ["theme-session"] },
    },
  });
  const prefix = await packageAppCookiePrefix(fixture.savedPackage.id);
  cookieWarningMock.record.mockClear();
  mockModule.buildPackageAppWorker.mockResolvedValue({
    entrypointName: "PackageAppWorker",
    visit: { ticket: null, nonce: null },
    stub: {
      getEntrypoint: () => ({
        async fetch() {
          return new Response("ok", {
            headers: [
              ["Set-Cookie", `${prefix}theme-session=dark; Path=/`],
              ["Set-Cookie", `${prefix}sessionToken=token; Path=/`],
            ],
          });
        },
      }),
    },
  });
  consoleWarn.mockImplementation(() => {});
  consoleWarn.mockClear();

  const response = await serveHelloWorld({
    kodyId: fixture.savedPackage.kodyId,
  });

  expect(response.headers.getSetCookie()).toEqual([
    `${prefix}theme-session=dark; Path=/`,
    `${prefix}sessionToken=token; Path=/; HttpOnly`,
  ]);
  const findings = [
    { cookieName: `${prefix}theme-session`, reason: "missing_httponly" },
    { cookieName: `${prefix}sessionToken`, reason: "added_httponly" },
  ];
  expect(cookieWarningMock.record).toHaveBeenCalledWith(
    expect.objectContaining({
      packageId: fixture.savedPackage.id,
      hostname: "example.com",
      pathname: "/@demo-user/packages/client-readable-cookie-app",
      findings,
    }),
  );
  expect(consoleWarn).not.toHaveBeenCalledWith(
    "package-app-cookie-httponly",
    expect.anything(),
  );
});

test("package-app serve drops unprefixed auth cookies without a finding", async () => {
  seedFixture();
  cookieWarningMock.record.mockClear();
  mockModule.buildPackageAppWorker.mockResolvedValue({
    entrypointName: "PackageAppWorker",
    visit: { ticket: null, nonce: null },
    stub: {
      getEntrypoint: () => ({
        async fetch() {
          return new Response("ok", {
            headers: { "Set-Cookie": "session=x; Path=/" },
          });
        },
      }),
    },
  });
  consoleWarn.mockImplementation(() => {});
  consoleWarn.mockClear();

  const response = await serveHelloWorld();

  expect(response.headers.getSetCookie()).toEqual([]);
  expect(consoleWarn).not.toHaveBeenCalledWith(
    "package-app-cookie-httponly",
    expect.anything(),
  );
  expect(consoleWarn).toHaveBeenCalledWith(
    "package-app-set-cookie-name-dropped",
    expect.objectContaining({ dropped: ["session"] }),
  );
  expect(cookieWarningMock.record).not.toHaveBeenCalled();
});

test("package-app serve dispatches cold and warm requests", async () => {
  seedFixture({ kodyId: "warm-cache-app" });

  const cold = await serveHelloWorld();
  expect(cold.status).toBe(200);
  expect(await cold.text()).toBe("ok");
  expect(mockModule.buildPackageAppWorker).toHaveBeenCalledTimes(1);

  mockModule.buildPackageAppWorker.mockClear();
  const warm = await serveHelloWorld();

  expect(warm.status).toBe(200);
  expect(await warm.text()).toBe("ok");
  expect(mockModule.buildPackageAppWorker).toHaveBeenCalledTimes(1);
});

test("websocket upgrade responses skip Server-Timing and keep the paired socket", async () => {
  seedFixture();
  const client = { kind: "client-socket" } as unknown as WebSocket;
  // Node's Response rejects status 101; Workers still pair via `webSocket`.
  const upgradeResponse = new Response(null, { status: 200 });
  upgradeResponse.headers.append("Set-Cookie", "other=1; Path=/");
  Object.defineProperty(upgradeResponse, "webSocket", {
    value: client,
    configurable: true,
  });
  mockModule.packageRealtimeConnect.mockResolvedValue(upgradeResponse);

  consoleWarn.mockImplementation(() => {});
  consoleError.mockImplementation(() => {});
  const response = await serveHelloWorld({
    restPath: "/ws",
    init: {
      headers: {
        Upgrade: "websocket",
        Connection: "Upgrade",
      },
    },
  });

  expect(response.webSocket).toBe(client);
  expect(response.headers.getSetCookie()).toEqual([]);
  // DO upgrade responses have immutable headers; attaching timing would throw
  // or force an unsafe rebuild. Skip Server-Timing on websocket upgrades.
  expect(response.headers.get("Server-Timing")).toBeNull();
  expect(mockModule.buildPackageAppWorker).not.toHaveBeenCalled();
});

test("package-app host permanent-308s a retired slug to the current leaf", async () => {
  const fixture = createFixture({ kodyId: "new-app" });
  mockModule.resolveSavedPackageRef.mockImplementation(
    async (
      _db: unknown,
      input: {
        userId: string;
        ref: string;
        match?: string;
        followRedirects?: boolean;
      },
    ) => {
      if (input.userId !== fixture.savedPackage.userId) return null;
      if (input.ref === "new-app") return fixture.savedPackage;
      if (input.ref === "old-app" && input.followRedirects) {
        return fixture.savedPackage;
      }
      return null;
    },
  );

  const redirected = await serveHelloWorld({
    kodyId: "old-app",
    restPath: "/dashboard",
  });
  expect(redirected.status).toBe(308);
  expect(redirected.headers.get("Location")).toBe(
    "/@demo-user/packages/new-app/dashboard",
  );
  expect(redirected.headers.get("Cache-Control")).toBe("no-store");
  expect(mockModule.buildPackageAppWorker).not.toHaveBeenCalled();

  mockModule.buildPackageAppWorker.mockResolvedValue({
    entrypointName: "PackageAppWorker",
    visit: { ticket: null, nonce: null },
    stub: {
      getEntrypoint: () => ({
        async fetch() {
          return new Response("ok");
        },
      }),
    },
  });
  mockModule.getEntitySourceById.mockResolvedValue(fixture.source);
  mockModule.loadPublishedEntityManifest.mockResolvedValue({
    source: fixture.source,
    content: fixture.manifestContent,
  });
  const current = await serveHelloWorld({ kodyId: "new-app" });
  expect(current.status).toBe(200);
  expect(await current.text()).toBe("ok");
});

test("package-app 308 Location uses the name leaf when kodyId diverges", async () => {
  const fixture = createFixture({ kodyId: "stale-kody-id" });
  fixture.savedPackage.name = "@demo-user/canonical-leaf";
  mockModule.resolveSavedPackageRef.mockImplementation(
    async (
      _db: unknown,
      input: {
        userId: string;
        ref: string;
        followRedirects?: boolean;
      },
    ) => {
      if (input.userId !== fixture.savedPackage.userId) return null;
      if (input.ref === "diverged-old-app" && input.followRedirects) {
        return fixture.savedPackage;
      }
      return null;
    },
  );

  const redirected = await serveHelloWorld({ kodyId: "diverged-old-app" });
  expect(redirected.status).toBe(308);
  expect(redirected.headers.get("Location")).toBe(
    "/@demo-user/packages/canonical-leaf",
  );
  expect(redirected.headers.get("Cache-Control")).toBe("no-store");
});

test("/_assets/ serves the fingerprinted client module with immutable caching and never builds the worker", async () => {
  seedClientAndAssets();

  const response = await asset(clientModuleName);
  expect(response.status).toBe(200);
  expect(Object.fromEntries(response.headers)).toMatchObject({
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "private, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
    etag: `"${clientModuleName}"`,
  });
  expect(await response.text()).toBe('export const hello = "hi"');
  expect(mockModule.buildPackageAppWorker).not.toHaveBeenCalled();
  expect(response.headers.get("Server-Timing")).toMatch(/\bassets;dur=/);

  const revalidated = await asset(clientModuleName, {
    headers: { "If-None-Match": `"${clientModuleName}"` },
  });
  expect(revalidated.status).toBe(304);

  const stale = await asset("client.ffffffffffffffff.js");
  expect(stale.status).toBe(404);
  expect(stale.headers.get("Cache-Control")).toBe("no-store");

  // A static file whose name merely resembles a client module is not
  // shadowed by the fingerprinted-module fast path.
  const lookalike = await asset("client.production.js");
  expect(lookalike.status).toBe(200);
  expect(lookalike.headers.get("Content-Type")).toBe(
    "text/javascript; charset=utf-8",
  );
  expect(lookalike.headers.get("Cache-Control")).toBe("private, max-age=300");
  expect(await lookalike.text()).toBe('console.log("static, not the bundle")');
  // A service worker script in the assets directory may claim the whole app
  // mount as its scope; non-script assets do not carry the header.
  expect(lookalike.headers.get("Service-Worker-Allowed")).toBe(
    "/@demo-user/packages/client-app/",
  );
  expect(response.headers.get("Service-Worker-Allowed")).toBeNull();
  const css = await asset("styles.css");
  expect(css.headers.get("Service-Worker-Allowed")).toBeNull();
});

test("/_assets/__version.json exposes the current client module URL for service workers without caching", async () => {
  const fixture = seedClientAndAssets();

  const version = await asset("__version.json");
  expect(version.status).toBe(200);
  expect(version.headers.get("Content-Type")).toBe(
    "application/json; charset=utf-8",
  );
  expect(version.headers.get("Cache-Control")).toBe("private, no-cache");
  expect(version.headers.get("ETag")).toBe(
    `"${fixture.source.published_commit}:${clientModuleName}"`,
  );
  expect(await version.json()).toEqual({
    clientModuleUrl: `https://example.com/@demo-user/packages/${clientAppKodyId}/_assets/${clientModuleName}`,
    assetBasePath: `/@demo-user/packages/${clientAppKodyId}/_assets`,
    publishedCommit: fixture.source.published_commit,
  });
  expect(mockModule.buildPackageAppWorker).not.toHaveBeenCalled();

  // Worker-only apps still answer, with a null module URL, so kit code can
  // probe one path regardless of manifest shape.
  seedFixture();
  const workerOnly = await asset("__version.json", undefined, "perf-app");
  expect(workerOnly.status).toBe(200);
  expect(await workerOnly.json()).toMatchObject({
    clientModuleUrl: null,
    assetBasePath: "/@demo-user/packages/perf-app/_assets",
  });
});

test("/_assets/ serves files from the declared assets directory with inferred content types", async () => {
  const fixture = seedClientAndAssets();

  const css = await asset("styles.css");
  expect(css.status).toBe(200);
  expect(css.headers.get("Content-Type")).toBe("text/css; charset=utf-8");
  expect(css.headers.get("Cache-Control")).toBe("private, max-age=300");
  expect(css.headers.get("ETag")).toBe(
    `"${fixture.source.published_commit}:public/styles.css"`,
  );
  expect(await css.text()).toBe("body { color: red }");

  const png = await asset("img/dot.png");
  expect(png.status).toBe(200);
  expect(png.headers.get("Content-Type")).toBe("image/png");
  expect(png.headers.get("X-Content-Type-Options")).toBe("nosniff");
  // PNG magic must survive the serve path byte-identical. A UTF-8 decode of
  // the snapshot would turn leading 0x89 into U+FFFD → served 0xFD.
  const pngBytes = [...new Uint8Array(await png.arrayBuffer())];
  expect(pngBytes.slice(0, 4)).toEqual([0x89, 0x50, 0x4e, 0x47]);
  expect(pngBytes).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const head = await asset("styles.css", { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(head.headers.get("Content-Length")).toBe("19");
  expect(await head.text()).toBe("");

  for (const [path, init, status] of [
    ["missing.txt", undefined, 404],
    ["../package.json", undefined, 404],
    ["%2e%2e/package.json", undefined, 404],
    ["styles.css", { method: "POST" }, 405],
  ] as const) {
    expect((await asset(path, init)).status).toBe(status);
  }
  expect(mockModule.buildPackageAppWorker).not.toHaveBeenCalled();
});

test("/_assets/ repairs a missing published client artifact from fresh source and persists it under the fresh row", async () => {
  const repairKodyId = "repair-app";
  const fixture = seedFixture({
    kodyId: repairKodyId,
    app: { entry: "./src/app.ts", client: "./src/client.ts" },
  });
  // The cached manifest still says ./src/client.ts; the source files (and
  // the D1 row) have moved on to a republish that renamed the entry.
  const freshSource = { ...fixture.source, published_commit: "commit-2" };
  mockModule.getEntitySourceById.mockImplementation(
    async (_db: unknown, sourceId: string) =>
      sourceId === fixture.source.id ? freshSource : null,
  );
  mockModule.loadPublishedBundleArtifactByIdentity.mockResolvedValue(null);
  mockModule.persistPublishedBundleArtifact.mockResolvedValue("kv-key");
  mockModule.createWorker.mockResolvedValue({
    mainModule: "bundle.js",
    modules: { "bundle.js": 'console.log("rebuilt");\n' },
  });
  stubFreshSource(
    freshSource,
    withApp(fixture.manifestContent, {
      entry: "./src/app.ts",
      client: "./src/browser.ts",
    }),
    { "src/browser.ts": 'console.log("rebuilt")' },
  );

  const probe = await asset(
    "client.0000000000000000.js",
    undefined,
    repairKodyId,
  );
  // The requested hash is stale, but the repair still happens so the next
  // page render can hand out the fresh URL.
  expect(probe.status).toBe(404);
  expect(mockModule.createWorker).toHaveBeenCalledTimes(1);
  expect(mockModule.createWorker).toHaveBeenCalledWith(
    expect.objectContaining({ entryPoint: "src/browser.ts" }),
  );
  expect(mockModule.persistPublishedBundleArtifact).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "app-client",
      artifactName: null,
      entryPoint: "src/browser.ts",
      source: freshSource,
      mainModule: expect.stringMatching(/^client\.[A-Za-z0-9_-]{16}\.js$/),
    }),
  );
  const persisted = mockModule.persistPublishedBundleArtifact.mock
    .calls[0]?.[0] as { mainModule: string };

  const served = await asset(persisted.mainModule, undefined, repairKodyId);
  expect(served.status).toBe(200);
  expect(await served.text()).toBe('console.log("rebuilt");\n');
  // Warm: the artifact cache answers without another bundle or KV lookup.
  expect(mockModule.createWorker).toHaveBeenCalledTimes(1);
  expect(
    mockModule.loadPublishedBundleArtifactByIdentity,
  ).toHaveBeenCalledTimes(1);
});

test("/_assets/ treats a client entry removed by a republish as no client", async () => {
  const removedKodyId = "removed-client-app";
  const fixture = seedFixture({
    kodyId: removedKodyId,
    app: { entry: "./src/app.ts", client: "./src/client.ts" },
  });
  mockModule.loadPublishedBundleArtifactByIdentity.mockResolvedValue(null);
  stubFreshSource(
    fixture.source,
    withApp(fixture.manifestContent, { entry: "./src/app.ts" }),
    {},
  );

  const response = await asset(
    "client.0000000000000000.js",
    undefined,
    removedKodyId,
  );
  expect(response.status).toBe(404);
  expect(mockModule.createWorker).not.toHaveBeenCalled();
  expect(mockModule.persistPublishedBundleArtifact).not.toHaveBeenCalled();
});

test("/_assets/ is a 404 for apps without client or assets and author fetch still handles other paths", async () => {
  seedFixture();

  expect((await asset("anything.js", undefined, "perf-app")).status).toBe(404);
  expect(
    mockModule.loadPublishedBundleArtifactByIdentity,
  ).not.toHaveBeenCalled();
  expect(mockModule.buildPackageAppWorker).not.toHaveBeenCalled();

  const page = await serveHelloWorld({ restPath: "/assets/anything.js" });
  expect(page.status).toBe(200);
  expect(await page.text()).toBe("ok");
  expect(mockModule.buildPackageAppWorker).toHaveBeenCalledTimes(1);
});

test.each([
  {
    marker: "1,1012,30,40;,,,,,;14;5,40,0",
    entries: [
      { name: "appIsolate", durationMs: 12, desc: "cold" },
      { name: "appPreEntry", durationMs: 7, desc: "unattributed" },
      { name: "appWrapperToUserFetch", durationMs: 14 },
      { name: "appRuntimeImport", durationMs: 5 },
      { name: "appVisitStartRpc", durationMs: 40 },
      { name: "appVisitStartResponseWait", durationMs: 0 },
      { name: "appUserModule", durationMs: 30 },
      { name: "appHandler", durationMs: 40 },
      { name: "appModuleToFetch", durationMs: 0, desc: "unavailable" },
    ],
  },
  {
    marker: "0,1000,0,",
    entries: [
      { name: "appIsolate", durationMs: 0, desc: "warm" },
      { name: "appUserModule", durationMs: 0 },
    ],
  },
  {
    marker: "1,1012,30,40;8,35,20,2,12",
    entries: [
      { name: "appIsolate", durationMs: 12, desc: "cold" },
      { name: "appPreEntry", durationMs: 7, desc: "unattributed" },
      { name: "appUserModule", durationMs: 30 },
      { name: "appHandler", durationMs: 40 },
      { name: "appModuleToFetch", durationMs: 8 },
      { name: "appStorageRpc", durationMs: 35 },
      { name: "appStorageBridgeToDo", durationMs: 20 },
      { name: "appStorageDoRead", durationMs: 2 },
      { name: "appLimiterRpc", durationMs: 12 },
    ],
  },
  { marker: "invalid", entries: [] },
  { marker: null, entries: [] },
])(
  "app dispatch timing is merged and the internal header is stripped ($marker)",
  async ({ marker, entries }) => {
    seedFixture();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1000);
    try {
      mockModule.buildPackageAppWorker.mockResolvedValue({
        entrypointName: "PackageAppWorker",
        visit: { ticket: null, nonce: null },
        loaderCallback: { start: 1002, end: 1007 },
        stub: {
          getEntrypoint: () => ({
            async fetch() {
              vi.setSystemTime(1100);
              const headers = new Headers({ "Server-Timing": "author;dur=2" });
              if (marker) headers.set(packageAppDispatchTimingHeader, marker);
              return new Response("body", { headers });
            },
          }),
        },
      });
      const response = await serveHelloWorld();
      expect(response.headers.get(packageAppDispatchTimingHeader)).toBeNull();
      const header = response.headers.get("Server-Timing") ?? "";
      const timings = parseServerTimingHeader(header);
      expect(timings).toContainEqual({ name: "author", durationMs: 2 });
      expect(timings).toContainEqual({ name: "entrypoint", durationMs: 100 });
      expect(
        timings.filter(({ name }) =>
          /^app(Isolate|PreEntry|WrapperToUserFetch|RuntimeImport|VisitStartRpc|VisitStartResponseWait|UserModule|Handler|ModuleToFetch|StorageRpc|StorageBridgeToDo|StorageDoRead|LimiterRpc)$/.test(
            name,
          ),
        ),
      ).toEqual(entries);
      await expect(response.text()).resolves.toBe("body");
    } finally {
      vi.useRealTimers();
    }
  },
);

test("OPTIONS that the app answers is forwarded unchanged", async () => {
  seedFixture({ kodyId: "options-handled-app" });
  mockModule.buildPackageAppWorker.mockResolvedValue({
    entrypointName: "PackageAppWorker",
    visit: { ticket: null, nonce: null },
    stub: {
      getEntrypoint: () => ({
        async fetch(request: Request) {
          expect(request.method).toBe("OPTIONS");
          return new Response(null, {
            status: 204,
            headers: { "access-control-allow-origin": "*" },
          });
        },
      }),
    },
  });

  const response = await serveHelloWorld({
    kodyId: "options-handled-app",
    init: { method: "OPTIONS" },
  });
  expect(response.status).toBe(204);
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  expect(response.headers.get("server-timing")).toContain("entrypoint");
});

test("an OPTIONS handler throw becomes a 204, not the package-entrypoint page", async () => {
  consoleError.mockImplementation(() => {});
  seedFixture({ kodyId: "options-throw-app" });
  mockModule.buildPackageAppWorker.mockResolvedValue({
    entrypointName: "PackageAppWorker",
    visit: { ticket: null, nonce: null },
    stub: {
      getEntrypoint: () => ({
        async fetch() {
          return new Response(null, {
            status: 500,
            headers: {
              [packageAppDispatchTimingHeader]: "1,1,,",
              [packageAppRuntimeErrorHeader]: "1",
              [packageAppRuntimeRunIdHeader]: "run-options-1",
            },
          });
        },
      }),
    },
  });

  const response = await serveHelloWorld({
    kodyId: "options-throw-app",
    init: {
      method: "OPTIONS",
      headers: { Accept: "application/json" },
    },
  });
  expect(response.status).toBe(204);
  expect(response.headers.get("Allow")).toContain("OPTIONS");
  expect(response.headers.get(packageAppRuntimeErrorHeader)).toBeNull();
  expect(response.headers.get(packageAppDispatchTimingHeader)).toBeNull();
  expect(response.headers.get("Server-Timing")).toContain(
    'appIsolate;dur=0;desc="cold"',
  );
  await expect(response.text()).resolves.toBe("");
  expect(consoleError).not.toHaveBeenCalledWith(
    "package-app-http-error",
    expect.anything(),
  );
});

const thrownError = {
  name: "Error",
  message: "boom from /throw",
  stack: "Error: boom from /throw\n    at explode (bundle.js:13:9)",
};

test("a tagged runtime throw becomes the package-entrypoint page with the run id", async () => {
  consoleError.mockImplementation(() => {});
  seedFixture({ kodyId: "runtime-throw-app" });
  mockModule.buildPackageAppWorker.mockResolvedValue({
    entrypointName: "PackageAppWorker",
    visit: { ticket: null, nonce: null },
    stub: {
      getEntrypoint: () => ({
        async fetch() {
          return Response.json(thrownError, {
            status: 500,
            headers: {
              [packageAppRuntimeErrorHeader]: "1",
              [packageAppRuntimeRunIdHeader]: "run-thrown-1",
            },
          });
        },
      }),
    },
  });

  const response = await serveHelloWorld({
    kodyId: "runtime-throw-app",
    init: { headers: { Accept: "application/json" } },
  });
  expect(response.status).toBe(500);
  expect(response.headers.get(packageAppRuntimeErrorHeader)).toBeNull();
  expect(response.headers.get(packageAppRuntimeRunIdHeader)).toBeNull();
  expect(response.headers.get(kodyDevErrorHeader)).toBeNull();
  const body = await response.text();
  expect(JSON.parse(body)).toMatchObject({
    error: "Package app crashed",
    package: { kody_id: "runtime-throw-app" },
  });
  expect(body).not.toContain("boom from /throw");
  expect(body).not.toContain("at explode");
  const logged = consoleError.mock.calls.find(
    (call) => call[0] === "package-app-http-error",
  );
  expect(logged?.[1]).toMatchObject({
    status: 500,
    phase: "package-entrypoint",
    runtimeRunId: "run-thrown-1",
  });
});

test("on the local kody dev stack a tagged runtime throw hands its message and stack to the dev proxy", async () => {
  consoleError.mockImplementation(() => {});
  seedFixture({ kodyId: "runtime-throw-app" });
  mockModule.buildPackageAppWorker.mockResolvedValue({
    entrypointName: "PackageAppWorker",
    visit: { ticket: null, nonce: null },
    stub: {
      getEntrypoint: () => ({
        async fetch() {
          return Response.json(thrownError, {
            status: 500,
            headers: {
              [packageAppRuntimeErrorHeader]: "1",
              [packageAppRuntimeRunIdHeader]: "run-thrown-1",
            },
          });
        },
      }),
    },
  });

  const response = await serveHelloWorld({
    kodyId: "runtime-throw-app",
    env: { KODY_DEV_MOCK_SECRETS: "true" },
  });
  expect(response.status).toBe(500);
  expect(response.headers.get(kodyDevErrorHeader)).toBe("1");
  expect(response.headers.get(packageAppRuntimeErrorHeader)).toBeNull();
  await expect(response.json()).resolves.toEqual(thrownError);
});

test("an entrypoint rejection records an owner-visible error run and shows its id and ray on the crash page", async () => {
  // The app worker can fail before its wrapper starts a run (no runList
  // entry, app try/catch never runs). The host records the run instead.
  consoleError.mockImplementation(() => {});
  let entrypointError = new Error("internal platform detail");
  seedFixture({ kodyId: "entrypoint-reject-app" });
  mockModule.buildPackageAppWorker.mockResolvedValue({
    entrypointName: "PackageAppWorker",
    visit: { ticket: null, nonce: null },
    stub: {
      getEntrypoint: () => ({
        async fetch() {
          throw entrypointError;
        },
      }),
    },
  });
  mockModule.beginRunRecord.mockImplementation((...args: Array<unknown>) => ({
    id: "host-run-1",
    context: (args[0] as { context: unknown }).context,
  }));
  mockModule.finishRunRecord.mockClear();

  const response = await serveHelloWorld({
    kodyId: "entrypoint-reject-app",
    restPath: "/items",
    init: { headers: { Accept: "application/json" } },
  });
  expect(response.status).toBe(500);
  await expect(response.json()).resolves.toMatchObject({
    error: "Package app crashed",
    run_id: "host-run-1",
  });
  expect(mockModule.beginRunRecord).toHaveBeenCalledWith(
    expect.objectContaining({
      userId: ownerIdFromStored("user-1"),
      context: expect.objectContaining({
        packageId: "pkg-entrypoint-reject-app",
        surface: "app_fetch",
        name: "/items",
        publishedCommit: "commit-1",
        metadata: expect.objectContaining({ phase: "package-entrypoint" }),
      }),
    }),
  );
  expect(mockModule.finishRunRecord).toHaveBeenCalledWith(
    expect.objectContaining({
      status: "error",
      handle: expect.objectContaining({ id: "host-run-1" }),
    }),
  );
  const finished = mockModule.finishRunRecord.mock.calls[0]?.[0] as unknown as {
    error: Error;
  };
  // Host exception text stays internal.
  expect(finished.error.message).not.toContain("internal platform detail");

  // The HTML crash page shows the run id and the request's Cloudflare ray.
  const htmlWithRun = await serveHelloWorld({
    kodyId: "entrypoint-reject-app",
    init: { headers: { "cf-ray": "8f00aa11bb22cc33-DEN" } },
  });
  expect(htmlWithRun.status).toBe(500);
  const pageWithRun = await htmlWithRun.text();
  expect(pageWithRun).toMatch(
    /<dt>Run ID<\/dt>\s*<dd><code>host-run-1<\/code><\/dd>/,
  );
  expect(pageWithRun).toMatch(
    /<dt>Ray ID<\/dt>\s*<dd><code>8f00aa11bb22cc33-DEN<\/code><\/dd>/,
  );
  expect(pageWithRun).not.toContain("internal platform detail");

  // The app's own code over its CPU limit is the owner's to fix.
  entrypointError = new Error("Worker exceeded CPU time limit.");
  mockModule.finishRunRecord.mockClear();
  await serveHelloWorld({ kodyId: "entrypoint-reject-app" });
  const cpu = mockModule.finishRunRecord.mock.calls[0]?.[0] as unknown as {
    error: Error;
  };
  expect(cpu.error.message).toBe(sandboxCpuLimitExecutionMessage);

  // No run recorded and no well-formed ray: neither row is shown.
  mockModule.beginRunRecord.mockReset();
  const html = await serveHelloWorld({
    kodyId: "entrypoint-reject-app",
    init: { headers: { "cf-ray": "<script>" } },
  });
  expect(html.status).toBe(500);
  const page = await html.text();
  expect(page).toContain("Package app crashed");
  expect(page).not.toContain("Run ID");
  expect(page).not.toContain("Ray ID");
});

test("author 200 responses that set the runtime-error header stay successful", async () => {
  seedFixture({ kodyId: "author-marker-app" });
  mockModule.buildPackageAppWorker.mockResolvedValue({
    entrypointName: "PackageAppWorker",
    visit: { ticket: null, nonce: null },
    stub: {
      getEntrypoint: () => ({
        async fetch() {
          return new Response("ok", {
            status: 200,
            headers: { [packageAppRuntimeErrorHeader]: "1" },
          });
        },
      }),
    },
  });

  const response = await serveHelloWorld({ kodyId: "author-marker-app" });
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("ok");
  expect(consoleError).not.toHaveBeenCalledWith(
    "package-app-http-error",
    expect.anything(),
  );
});

test("missing stored credential needs block the app with a republish message", async () => {
  consoleError.mockImplementation(() => {});
  seedFixture({ kodyId: "needs-republish-app" });
  mockModule.isPackageCredentialSuppliersEnabled.mockResolvedValue(true);
  mockModule.loadPublishedCredentialNeeds.mockRejectedValue(
    new PublishedCredentialNeedsMissingError(),
  );
  const html = await serveHelloWorld({ kodyId: "needs-republish-app" });
  expect(html.status).toBe(503);
  expect(await html.text()).toContain(
    "Ask the package owner to republish the package, then reload.",
  );
  const json = await serveHelloWorld({
    kodyId: "needs-republish-app",
    dispatch: { synthetic: true },
  });
  expect(json.status).toBe(503);
  await expect(json.json()).resolves.toMatchObject({
    error: "Package app credential needs are missing",
    next_step: "Ask the package owner to republish the package, then reload.",
  });
  expect(mockModule.buildPackageAppWorker).not.toHaveBeenCalled();
  expect(consoleError).toHaveBeenCalledWith(
    "package-app-http-error",
    expect.objectContaining({ phase: "credential-needs-missing", status: 503 }),
  );
});

test("synthetic host-setup failures return JSON with the underlying cause", async () => {
  consoleError.mockImplementation(() => {});
  seedFixture({ kodyId: "prep-fail-app" });
  mockModule.buildPackageAppWorker.mockRejectedValueOnce(
    new Error(
      "kody.app.runtime was removed; every package app is a fetch handler",
    ),
  );

  const response = await serveHelloWorld({
    kodyId: "prep-fail-app",
    dispatch: { synthetic: true },
  });
  expect(response.status).toBe(500);
  expect(response.headers.get("content-type")).toContain("application/json");
  await expect(response.json()).resolves.toEqual({
    error: "Package app could not be prepared",
    message:
      "Kody could not load or prepare this package app runtime before your request reached the package code.",
    next_step:
      "This has been reported to Kody. Try again shortly, or ask the package owner to republish the package if it keeps happening.",
    package: {
      name: "@demo-user/prep-fail-app",
      kody_id: "prep-fail-app",
    },
    request_path: "/@demo-user/packages/prep-fail-app",
    cause: "kody.app.runtime was removed; every package app is a fetch handler",
  });
});

test("an app past the monthly include with no credits gets a 429 pause page, not a reported failure", async () => {
  seedFixture({ kodyId: "include-used-up-app" });
  const overage = (resource: string, limit: number) =>
    new ComputeOverageLimitError({
      resource,
      plan: "pro",
      limit,
      current: limit + 1,
      creditsStatus: "add_credits",
    } as ConstructorParameters<typeof ComputeOverageLimitError>[0]);
  mockModule.buildPackageAppWorker.mockRejectedValueOnce(
    overage("unique_worker_days", 350),
  );

  const html = await serveHelloWorld({ kodyId: "include-used-up-app" });
  expect(html.status).toBe(429);
  const page = await html.text();
  expect(page).toContain("Monthly include used up");
  expect(page).toContain("Add credits at /account/usage#credits to keep going");
  expect(page).toContain("data-error-agent-prompt");
  expect(page).toContain("Copy prompt for your agent");
  expect(consoleError).not.toHaveBeenCalled();

  mockModule.buildPackageAppWorker.mockRejectedValueOnce(
    overage("durable_object_rows_read", 5_000_000_000),
  );
  const json = await serveHelloWorld({
    kodyId: "include-used-up-app",
    dispatch: { synthetic: true },
  });
  expect(json.status).toBe(429);
  await expect(json.json()).resolves.toMatchObject({
    error: "Monthly include used up",
    cause: expect.stringContaining("Rows read include used up"),
  });
});

test("missing published runtime bundle returns 503 without reporting a host-setup failure", async () => {
  consoleError.mockImplementation(() => {});
  seedFixture({ kodyId: "runtime-bundle-pending-app" });
  const pending = new Error(
    'Saved package app "runtime-bundle-pending-app" declares npm dependencies ("kleur") but no published runtime bundle artifact is available yet. Republish the package so Kody can install dependencies and persist a fresh runtime bundle artifact.',
  );
  mockModule.buildPackageAppWorker.mockRejectedValueOnce(pending);

  const html = await serveHelloWorld({ kodyId: "runtime-bundle-pending-app" });
  expect(html.status).toBe(503);
  const page = await html.text();
  expect(page).toContain("Package app is still preparing");
  expect(page).toContain("Try again shortly");
  expect(page).toContain("data-error-agent-prompt");
  // Expected transient: structured 503 log only (no platform "handler failed"
  // console.error). Stuck rebuilds stay visible via these logs + publish
  // rebuild failures; invoke already returns the same class as 503.
  expect(consoleError).toHaveBeenCalledWith(
    "package-app-http-error",
    expect.objectContaining({
      status: 503,
      phase: "runtime-bundle-pending",
      pathname: "/@demo-user/packages/runtime-bundle-pending-app",
    }),
  );
  expect(consoleError).not.toHaveBeenCalledWith(
    "Package app handler failed:",
    expect.anything(),
  );

  mockModule.buildPackageAppWorker.mockRejectedValueOnce(pending);
  const json = await serveHelloWorld({
    kodyId: "runtime-bundle-pending-app",
    dispatch: { synthetic: true },
  });
  expect(json.status).toBe(503);
  await expect(json.json()).resolves.toMatchObject({
    error: "Package app is still preparing",
    message: expect.stringContaining("not ready yet"),
    next_step: expect.stringContaining("Try again shortly"),
    cause: pending.message,
  });
});

test("VCS probe paths 404 before building the package-app worker", async () => {
  seedFixture({ kodyId: "probe-app" });
  mockModule.buildPackageAppWorker.mockClear();
  const response = await servePackageAppRequest({
    request: new Request("https://app.example/.git/config"),
    env: {
      APP_DB: {},
      BUNDLE_ARTIFACTS_KV: {},
    } as Env,
    owner: {
      userId: ownerIdFromStored("user-1"),
      username: "demo-user",
      email: "demo-user@example.com",
      displayName: "Demo User",
    },
    visitor: null,
    packagePath: {
      username: "demo-user",
      kodyId: "probe-app",
      restPath: "/.git/config",
      mount: "custom-hostname",
    },
  });
  expect(response.status).toBe(404);
  expect(mockModule.buildPackageAppWorker).not.toHaveBeenCalled();
});

function seedAppResponse(response: () => Response) {
  mockModule.buildPackageAppWorker.mockResolvedValueOnce({
    entrypointName: "PackageAppWorker",
    visit: { ticket: null, nonce: null },
    stub: { getEntrypoint: () => ({ fetch: async () => response() }) },
  });
}

const htmlPage = { headers: { accept: "text/html" } };
const headCommit = "f".repeat(40);

test('a never-published package returns 503 "not published yet" without a host-setup report', async () => {
  consoleError.mockImplementation(() => {});
  seedFixture({ kodyId: "never-published-app" });
  mockModule.loadPublishedEntityManifest.mockRejectedValueOnce(
    new PackageSourceNotPublishedError("source-never-published-app"),
  );

  const page = await serveHelloWorld({
    kodyId: "never-published-app",
    init: htmlPage,
  });
  expect(page.status).toBe(503);
  const text = await page.text();
  expect(text).toContain("Package app not published yet");
  expect(text).toContain("kody package publish @demo-user/never-published-app");
  expect(consoleError).not.toHaveBeenCalledWith(
    "Package app handler failed:",
    expect.anything(),
  );

  mockModule.loadPublishedEntityManifest.mockRejectedValueOnce(
    new PackageSourceNotPublishedError("source-never-published-app"),
  );
  const json = await serveHelloWorld({
    kodyId: "never-published-app",
    dispatch: { synthetic: true },
  });
  expect(json.status).toBe(503);
  await expect(json.json()).resolves.toMatchObject({
    error: "Package app not published yet",
  });
});

test("an app 5xx page tells the owner when newer pushes are unpublished", async () => {
  consoleError.mockImplementation(() => {});
  seedFixture({ kodyId: "stale-app" });
  mockModule.resolveCachedArtifactSourceHead.mockResolvedValueOnce({
    branch: "main",
    commit: headCommit,
  });
  seedAppResponse(
    () => new Response("<h1>Something went wrong</h1>", { status: 500 }),
  );

  const page = await serveHelloWorld({ kodyId: "stale-app", init: htmlPage });
  expect(page.status).toBe(500);
  const text = await page.text();
  expect(text).toContain("Package app has unpublished changes");
  expect(text).toContain(
    `/@demo-user/stale-app/approve-publish?commit=${headCommit}`,
  );
  expect(text).toContain("commit-");
  expect(text).not.toContain("Something went wrong");
  expect(mockModule.resolveCachedArtifactSourceHead).toHaveBeenCalledWith(
    expect.anything(),
    "repo-stale-app",
    expect.anything(),
  );
});

test("an app 5xx passes through when HEAD is published, for JSON callers, and for non-owners", async () => {
  consoleError.mockImplementation(() => {});
  seedFixture({ kodyId: "stale-app" });
  seedAppResponse(() => new Response("app error", { status: 502 }));
  const published = await serveHelloWorld({
    kodyId: "stale-app",
    init: htmlPage,
  });
  expect(published.status).toBe(502);
  await expect(published.text()).resolves.toBe("app error");

  mockModule.resolveCachedArtifactSourceHead.mockClear();
  seedAppResponse(() => Response.json({ error: "nope" }, { status: 500 }));
  const api = await serveHelloWorld({
    kodyId: "stale-app",
    init: { headers: { accept: "application/json" } },
  });
  expect(api.status).toBe(500);
  await expect(api.json()).resolves.toEqual({ error: "nope" });
  expect(mockModule.resolveCachedArtifactSourceHead).not.toHaveBeenCalled();

  seedAppResponse(() => new Response("ok"));
  const ok = await serveHelloWorld({ kodyId: "stale-app", init: htmlPage });
  expect(ok.status).toBe(200);
  expect(mockModule.resolveCachedArtifactSourceHead).not.toHaveBeenCalled();
});

function seedPublishedAppAheadOfServing(kodyId: string) {
  const fixture = seedFixture({ kodyId });
  const servedManifest = JSON.parse(fixture.manifestContent);
  delete servedManifest.kody.app;
  mockModule.loadPublishedEntityManifest.mockResolvedValue({
    source: fixture.source,
    content: JSON.stringify(servedManifest),
  });
  return fixture;
}

const servedCommitWithoutAppNotFoundBody =
  "Saved package app not found. Declare package.json#kody.app and publish, then call the fetch handler with appFetch.";

test("a served commit without kody.app is the normal 404 while hasApp already projects the next publish", async () => {
  const kodyId = "app-pending-serve";
  seedPublishedAppAheadOfServing(kodyId);
  mockModule.buildPackageAppWorker.mockClear();

  const response = await serveHelloWorld({ kodyId, restPath: "/opt-in" });

  expect(response.status).toBe(404);
  expect(await response.text()).toBe(servedCommitWithoutAppNotFoundBody);
  expect(mockModule.buildPackageAppWorker).not.toHaveBeenCalled();
});

test("/_assets/ is the normal 404 when the served commit has no kody.app", async () => {
  const kodyId = "asset-pending-serve";
  seedPublishedAppAheadOfServing(kodyId);
  mockModule.loadPackageSourceBySourceId.mockClear();

  const response = await asset("app.css", undefined, kodyId);

  expect(response.status).toBe(404);
  expect(await response.text()).toBe(servedCommitWithoutAppNotFoundBody);
  expect(mockModule.loadPackageSourceBySourceId).not.toHaveBeenCalled();
});
