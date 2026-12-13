import {
  type PackageAppWorkerEnv,
  type PackageContext,
  type SettledBridge,
} from "./bridge.ts";
import { config } from "./config.ts";
import { packageAppRuntimeBindingName } from "./contract.ts";
import {
  createCredentialClientRuntime,
  unwrapGatewayResponse,
} from "./fragments.ts";
import { reflectApplyCaptured, stringTrimCaptured } from "./intrinsics.ts";
import { createKodyProxy, type McpServerNamesOrLoader } from "./kody-proxy.ts";
import {
  currentVisitTicket,
  hasScope,
  type IdentityOnlyVisitor,
} from "./visit.ts";

type Options = Record<string, unknown>;

function createRealtimeProxy(runtimeBridge: SettledBridge) {
  return {
    emit: async (sessionId: unknown, data: unknown) =>
      await runtimeBridge.realtimeEmit({
        sessionId,
        data,
      }),
    broadcast: async (input: Options = {}) =>
      await runtimeBridge.realtimeBroadcast({
        data: input.data,
        topic: input.topic,
        facet: input.facet,
      }),
    listSessions: async (input: Options = {}) =>
      await runtimeBridge.realtimeListSessions({
        topic: input.topic,
        facet: input.facet,
      }),
    disconnect: async (sessionId: unknown, input: Options = {}) =>
      await runtimeBridge.realtimeDisconnect({
        sessionId,
        code: input.code,
        reason: input.reason,
      }),
  };
}

function createPackageSecretsProxy(runtimeBridge: SettledBridge) {
  // Run-identity secrets only; package-bound secrets go through the
  // trusted per-package binding. Alias trimmed with a captured intrinsic.
  const secretArgs = (alias: string) => ({
    alias,
    visitTicket: currentVisitTicket(),
  });
  const normalizeAlias = (alias: unknown): string =>
    typeof alias === "string"
      ? reflectApplyCaptured(stringTrimCaptured, alias, [])
      : "";
  return {
    get: async (alias: unknown) => {
      const normalizedAlias = normalizeAlias(alias);
      if (!normalizedAlias) {
        throw new Error("packageSecrets.get requires a non-empty alias.");
      }
      const result = (await runtimeBridge.packageSecretGet(
        secretArgs(normalizedAlias),
      )) as { value?: unknown } | null;
      if (typeof result?.value !== "string") {
        throw new Error(
          'packageSecretGet returned invalid response for alias "' +
            normalizedAlias +
            '".',
        );
      }
      return result.value;
    },
    has: async (alias: unknown) => {
      const normalizedAlias = normalizeAlias(alias);
      if (!normalizedAlias) {
        throw new Error("packageSecrets.has requires a non-empty alias.");
      }
      const result = (await runtimeBridge.packageSecretHas(
        secretArgs(normalizedAlias),
      )) as { has?: unknown } | null;
      if (typeof result?.has !== "boolean") {
        throw new Error(
          'packageSecretHas returned invalid response for alias "' +
            normalizedAlias +
            '".',
        );
      }
      return result.has;
    },
  };
}

export function createWorkflowsProxy(runtimeBridge: SettledBridge) {
  const isoRunAtPattern =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
  const normalizeOptionalString = (input: Options, fieldName: string) => {
    const value = input?.[fieldName];
    return typeof value === "string" && value.trim() ? value : null;
  };
  const normalizeRunAt = (input: Options) => {
    const value = input?.runAt;
    if (value === undefined || value === null || value === "") {
      return null;
    }
    const date =
      value instanceof Date
        ? value
        : typeof value === "string"
          ? isoRunAtPattern.test(value)
            ? new Date(value)
            : null
          : null;
    if (!date || Number.isNaN(date.getTime())) {
      throw new Error(
        "workflows.create requires a valid runAt ISO-8601 date-time string or Date.",
      );
    }
    return date;
  };
  return {
    create: async (input: Options) => {
      if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new Error("workflows.create requires a workflow input object.");
      }
      const exportName = normalizeOptionalString(input, "exportName");
      const code = normalizeOptionalString(input, "code");
      if ((exportName ? 1 : 0) + (code ? 1 : 0) !== 1) {
        throw new Error(
          "workflows.create requires exactly one of exportName or code.",
        );
      }
      const workflowName = normalizeOptionalString(input, "workflowName");
      const packageId = normalizeOptionalString(input, "packageId");
      const runAt = normalizeRunAt(input);
      const idempotencyKey = normalizeOptionalString(input, "idempotencyKey");
      const payload = {
        ...(runAt ? { runAt } : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
        ...(input.params === undefined ? {} : { params: input.params }),
        ...(workflowName ? { workflowName } : {}),
        ...(packageId ? { packageId } : {}),
        ...(exportName ? { exportName } : {}),
        ...(code ? { code } : {}),
        ...(input.execution === undefined
          ? {}
          : { execution: input.execution }),
      };
      return await runtimeBridge.workflowCreate(payload, currentVisitTicket());
    },
  };
}

function createEventsProxy(runtimeBridge: SettledBridge) {
  return {
    dispatch: async (input: unknown) =>
      await runtimeBridge.packageEventDispatch(
        input ?? {},
        currentVisitTicket(),
      ),
  };
}

function createAuthenticatedFetchHelper(runtimeBridge: SettledBridge) {
  return async function createAuthenticatedFetch(providerName: unknown) {
    return async (input: RequestInfo | URL, init?: RequestInit) => {
      const relativeUrl =
        typeof input === "string" && input.startsWith("/") ? input : undefined;
      const request = new Request(
        relativeUrl ? "https://preview.invalid" : input,
        init,
      );
      return await unwrapGatewayResponse(
        (await runtimeBridge.authenticatedFetch({
          providerName,
          visitTicket: currentVisitTicket(),
          request,
          relativeUrl,
        })) as Response,
      );
    };
  };
}

export function createInternalDurableObjectState(
  runtimeBridge: SettledBridge,
  storageId: string,
) {
  const listToMap = async (options: Options = {}) => {
    const result = (await runtimeBridge.storageList({
      storageId,
      visitTicket: currentVisitTicket(),
      ...options,
    })) as { entries?: Array<{ key: string; value: unknown }> } | null;
    return new Map(
      (result?.entries ?? []).map((entry) => [entry.key, entry.value]),
    );
  };
  return {
    id: {
      toString() {
        return storageId;
      },
    },
    blockConcurrencyWhile: async <T>(fn: () => T) => await fn(),
    waitUntil() {},
    storage: {
      get: async (key: unknown) =>
        (
          (await runtimeBridge.storageGet({
            storageId,
            visitTicket: currentVisitTicket(),
            key,
          })) as { value: unknown }
        ).value,
      put: async (key: unknown, value: unknown) =>
        await runtimeBridge.storageSet({
          storageId,
          visitTicket: currentVisitTicket(),
          key,
          value,
        }),
      delete: async (key: unknown) =>
        await runtimeBridge.storageDelete({
          storageId,
          visitTicket: currentVisitTicket(),
          key,
        }),
      deleteAll: async () =>
        await runtimeBridge.storageClear({
          storageId,
          visitTicket: currentVisitTicket(),
        }),
      list: async (options: Options = {}) => await listToMap(options),
      sql: {
        databaseSize: 0,
      },
    },
  };
}

/** An exported class or function of the app's entry module. */
export type UserExport = ((...args: Array<unknown>) => unknown) & {
  prototype?: object | null;
};

type PackageAppRuntimeEnv = Record<string, unknown>;

function createDurableObjectNamespace(
  runtimeBridge: SettledBridge,
  runtimeEnv: PackageAppRuntimeEnv,
  packageId: string,
  exportName: string,
  ExportedClass: UserExport,
) {
  return {
    idFromName(name: unknown) {
      return `${packageId}:${exportName}:${String(name)}`;
    },
    get(id: unknown) {
      const storageId = String(id);
      return {
        fetch: async (request: Request) => {
          const state = createInternalDurableObjectState(
            runtimeBridge,
            storageId,
          );
          // Package-internal Durable Objects are an implementation detail.
          // Build an instance shape with the fields user code typically reads
          // (`ctx` and `env`) without requiring a native DurableObjectState.
          const instance = Object.create(ExportedClass.prototype as object) as {
            ctx: unknown;
            env: unknown;
            fetch?: unknown;
          };
          instance.ctx = state;
          instance.env = runtimeEnv;
          if (typeof instance.fetch !== "function") {
            throw new Error(
              `Package Durable Object "${exportName}" must implement fetch().`,
            );
          }
          return await instance.fetch(request);
        },
      };
    },
  };
}

export function createPackageAppEnv(
  env: PackageAppWorkerEnv,
  userModule: Record<string, unknown>,
  runtimeBridge: SettledBridge,
) {
  const packageContext = env.__kodyPackageContext ?? null;
  const packageId = packageContext?.packageId ?? "";
  const runtimeEnv: PackageAppRuntimeEnv = {
    __proto__: null,
    __kodyPackageContext: packageContext,
    __kodyPackageApps: env.__kodyPackageApps,
    [packageAppRuntimeBindingName]: runtimeBridge,
  };
  for (const [exportName, exported] of Object.entries(userModule)) {
    if (exportName !== "default" && typeof exported === "function") {
      const namespace = createDurableObjectNamespace(
        runtimeBridge,
        runtimeEnv,
        packageId,
        exportName,
        exported as UserExport,
      );
      runtimeEnv[exportName] = namespace;
      runtimeEnv[exportName.toUpperCase()] = namespace;
    }
  }
  return runtimeEnv;
}

type CredentialCall = (name: string, args: unknown) => unknown;

// `call` is a package's trusted binding call (GHSA-5fv3). Without one the
// public bridge acts as the app package, so no package id is sent.
export function createCredentialRuntime(
  runtimeBridge: SettledBridge,
  call?: CredentialCall,
) {
  return createCredentialClientRuntime((name, args) =>
    typeof call === "function"
      ? call(name, args ?? {})
      : runtimeBridge.credentialClientCall({
          name,
          args: args ?? {},
          visitTicket: currentVisitTicket(),
        }),
  );
}

export function createRuntime(
  runtimeBridge: SettledBridge,
  packageContext: PackageContext | null,
  packageApps: unknown,
  mcpServerNamesOrLoader: McpServerNamesOrLoader,
  identity: IdentityOnlyVisitor | null = null,
) {
  const packageId = packageContext?.packageId ?? "";
  const packageSecrets =
    packageId.length > 0
      ? createPackageSecretsProxy(runtimeBridge)
      : {
          get: async () => {
            throw new Error(
              "packageSecrets.get requires a package runtime context.",
            );
          },
          has: async () => {
            throw new Error(
              "packageSecrets.has requires a package runtime context.",
            );
          },
        };
  const credentialRuntime = createCredentialRuntime(runtimeBridge);
  return {
    kody: createKodyProxy(runtimeBridge, mcpServerNamesOrLoader, identity),
    hasScope,
    hasVisitorCredential: (request: Request, key: unknown) =>
      typeof key === "string" && hasScope(request, `need:${key}`),
    storage: undefined,
    __kodyPackageSecrets: (_secretsPackageId: unknown) =>
      createPackageSecretsProxy(runtimeBridge),
    __kodyPackageStorage: (
      storagePackageId: string,
      storageOptions: { readOnly?: boolean } = {},
    ) =>
      storageOptions.readOnly === true
        ? {
            id: "package:" + encodeURIComponent(storagePackageId),
            readOnly: true,
            get: async (key: unknown) =>
              (
                (await runtimeBridge.packageStorageGet({
                  packageId: storagePackageId,
                  key,
                  readOnly: true,
                })) as { value: unknown }
              ).value,
            list: async (options: Options = {}) =>
              await runtimeBridge.packageStorageList({
                ...options,
                packageId: storagePackageId,
                readOnly: true,
              }),
            sql: async (query: unknown, params: unknown = []) =>
              await runtimeBridge.packageStorageSql({
                packageId: storagePackageId,
                query,
                params,
                writable: false,
                readOnly: true,
              }),
          }
        : {
            id: "package:" + encodeURIComponent(storagePackageId),
            get: async (key: unknown) =>
              (
                (await runtimeBridge.packageStorageGet({
                  packageId: storagePackageId,
                  key,
                })) as { value: unknown }
              ).value,
            list: async (options: Options = {}) =>
              await runtimeBridge.packageStorageList({
                ...options,
                packageId: storagePackageId,
              }),
            sql: async (query: unknown, params: unknown = []) =>
              await runtimeBridge.packageStorageSql({
                packageId: storagePackageId,
                query,
                params,
                writable: true,
              }),
            sqlBatch: async (statements: unknown) =>
              await runtimeBridge.packageStorageSqlBatch({
                packageId: storagePackageId,
                statements,
              }),
            set: async (key: unknown, value: unknown) =>
              await runtimeBridge.packageStorageSet({
                packageId: storagePackageId,
                key,
                value,
              }),
            delete: async (key: unknown) =>
              await runtimeBridge.packageStorageDelete({
                packageId: storagePackageId,
                key,
              }),
            clear: async () =>
              await runtimeBridge.packageStorageClear({
                packageId: storagePackageId,
              }),
          },
    createAuthenticatedFetch: createAuthenticatedFetchHelper(runtimeBridge),
    ...(config.preview && !config.prodPreview
      ? {
          __kodyPreviewAuthenticatedFetch:
            createAuthenticatedFetchHelper(runtimeBridge),
        }
      : {}),
    realtime: createRealtimeProxy(runtimeBridge),
    packageSecrets,
    credential: credentialRuntime.credential,
    credentials: credentialRuntime.credentials,
    __kodyCredentialRuntimeFor: (
      _boundPackageId: unknown,
      call: CredentialCall,
    ) => createCredentialRuntime(runtimeBridge, call),
    workflows: createWorkflowsProxy(runtimeBridge),
    packages: null,
    events: createEventsProxy(runtimeBridge),
    packageContext,
    packageApps,
  };
}
