import type { McpCallerContext } from "@kody-internal/shared/chat.ts";
import { exports as workerExports } from "cloudflare:workers";
import { createHostIntegrationAuthority } from "#mcp/capabilities/integrations/host-integration-authority.ts";
import {
  createAuthenticatedFetch,
  resolveRelativeUrl,
} from "#mcp/execute-modules/kody-runtime-utils.ts";
import { normalizeProviderKey } from "@kody-internal/shared/url-hosts.ts";
import { isPackageSecretAccessUnavailableError } from "#mcp/secrets/package-access.ts";
import { issuePackageSecretRef } from "#mcp/secrets/package-secret-ref.ts";
import { buildSecretPlaceholder } from "#mcp/secrets/placeholders.ts";
import {
  attestedPackageStamp,
  attestedPackageStampFromCaller,
} from "#worker/credentials/package-stamp.ts";
import { resolveCredential } from "#worker/credentials/resolve-credential.ts";
import {
  CredentialClientError,
  loadRunCredentialNeedEntries,
} from "#worker/credentials/credential-client.ts";
import { savedCredentialNeeds } from "#worker/credentials/credential-needs.ts";
import { credentialClientToolNames } from "#worker/mcp/execute-modules/credential-client-source.ts";
import {
  createCredentialClientKodyTools,
  resolveCallerCredentialPackageId,
} from "#worker/mcp/credential-client-tools.ts";
import type { AdditionalKodyTools } from "#worker/mcp/runtime-helper-manifest.ts";
import { ownerIdFromCaller } from "#worker/request-context/owner-id.ts";
import { withPackageAppVisitTicket } from "./package-app-visit-ticket.ts";
import {
  createPackageAppCredentialAuthority,
  createPackageAppVisitorCredentialRequest,
  PackageAppVisitorConsentError,
} from "./package-app-authority.ts";
import { gatewayErrorResponse } from "#mcp/sandbox-rpc-outcome.ts";
import { PackageAppStorageBridge } from "./package-app-bridge-storage.ts";
import {
  buildKodyDevMockSecret,
  isKodyDevMockSecrets,
  isProfileDeniedCredentialResult,
} from "./package-app-bridge-shared.ts";

export class PackageAppCredentialsBridge extends PackageAppStorageBridge {
  /**
   * Secret authority for a bridge call. Only a trusted per-package binding
   * (`boundPackageId`, set by `packageBoundCall` after the capability
   * check) selects a package; otherwise the run package. Caller-supplied
   * fields (`packageId`, `__kodySecretAuthorityPackageId`) are ignored
   * (GHSA-5fv3).
   */
  protected resolvePackageSecretAuthorityPackageId(
    boundPackageId: string | null,
  ) {
    const authorityPackageId =
      boundPackageId?.trim() || this.ctx.props.packageId.trim() || null;
    if (!authorityPackageId) {
      throw new Error(
        "packageSecrets requires a matching server-side package runtime context.",
      );
    }
    return this.assertPackageStorageGranted(authorityPackageId);
  }

  async authenticatedFetch(input: {
    providerName: string;
    visitTicket?: string | null;
    request:
      | Request
      | {
          url: string;
          method?: string;
          headers?: Record<string, string>;
          body?: string;
        };
    relativeUrl?: string;
  }) {
    const { request } = input;
    const relativeUrl =
      input.relativeUrl ??
      (request.url.startsWith("/") ? request.url : undefined);
    const preview = this.ctx.props.preview;
    if (preview && !preview.target) {
      let url = request.url;
      if (relativeUrl) {
        try {
          const bases = this.ctx.props.previewMockIntegrationApiBaseUrls;
          const name = normalizeProviderKey(input.providerName);
          const apiBaseUrl =
            bases && Object.hasOwn(bases, name) ? bases[name] : null;
          url = resolveRelativeUrl(relativeUrl, {
            name: input.providerName,
            apiBaseUrl,
          }).href;
        } catch (error) {
          return gatewayErrorResponse(error);
        }
      }
      return await this.fetchPreviewMock(
        request instanceof Request && !relativeUrl
          ? request
          : new Request(url, request),
      );
    }
    return await this.runWithAuthority({
      callName: "authenticatedFetch",
      storageId: this.ctx.props.packageId,
      visitTicket: input.visitTicket,
      activateVisit: true,
      run: async (callerContext) => {
        const authenticatedFetch = await createAuthenticatedFetch(
          createHostIntegrationAuthority({
            env: this.env,
            callerContext,
            packageStamp: attestedPackageStampFromCaller({
              storageContext: callerContext.storageContext,
            }).packageStamp,
          }),
          input.providerName,
          preview?.target === "prod"
            ? {
                fetch: async (resource, init) => {
                  const gatewayProps = this.ctx.props.gatewayProps;
                  if (!gatewayProps || !workerExports?.KodyFetchGateway)
                    throw new Error(
                      "Prod preview fetch gateway is unavailable.",
                    );
                  return await workerExports
                    .KodyFetchGateway({ props: gatewayProps })
                    .fetch(
                      withPackageAppVisitTicket(
                        new Request(resource, init),
                        input.visitTicket!,
                      ),
                    );
                },
              }
            : undefined,
        );
        return request instanceof Request && !relativeUrl
          ? await authenticatedFetch(request)
          : await authenticatedFetch(relativeUrl ?? request.url, request);
      },
    });
  }

  protected async resolvePackageSecretMount(input: {
    alias: string;
    boundPackageId: string | null;
    visitTicket: string | null | undefined;
    access?: "presence" | "value";
  }) {
    const packageId = this.resolvePackageSecretAuthorityPackageId(
      input.boundPackageId,
    );
    return await this.runWithAuthority({
      callName: "packageSecret",
      storageId: this.ctx.props.packageId,
      visitTicket: input.visitTicket,
      run: async (callerContext) =>
        await resolveCredential({
          env: this.env,
          orgId: ownerIdFromCaller(callerContext),
          actor: callerContext.request,
          packageStamp: attestedPackageStamp(packageId),
          baseUrl: callerContext.baseUrl,
          runContextPackageId: this.ctx.props.packageId,
          credential: {
            use: "package-secret-mount",
            alias: input.alias,
            callerContext,
            ...(input.access ? { access: input.access } : {}),
          },
        }),
    });
  }

  /** Run-package secrets only; caller-supplied ids are ignored (GHSA-5fv3). */
  async packageSecretGet(input: {
    alias: string;
    visitTicket?: string | null;
  }) {
    return await this.packageSecretGetAs(
      null,
      String(input?.alias ?? ""),
      input?.visitTicket,
    );
  }

  protected async packageSecretGetAs(
    boundPackageId: string | null,
    alias: string,
    visitTicket: string | null | undefined,
  ) {
    const input = { alias };
    if (isKodyDevMockSecrets(this.env)) {
      return { value: buildKodyDevMockSecret(alias) };
    }
    const resolved = await this.resolvePackageSecretMount({
      alias,
      boundPackageId,
      visitTicket,
    });
    // Opaque placeholder string only — never track or return plaintext.
    let value = resolved.ref;
    if (
      resolved.scope === "package" &&
      resolved.packageId &&
      this.ctx.props.packageSecretRefKey
    ) {
      const issued = await issuePackageSecretRef({
        refKey: this.ctx.props.packageSecretRefKey,
        packageId: resolved.packageId,
        alias: resolved.alias ?? input.alias,
      });
      value = buildSecretPlaceholder({
        name: resolved.name,
        scope: "package",
        ref: issued,
      });
    }
    return { value };
  }

  /** Run-package secrets only; caller-supplied ids are ignored (GHSA-5fv3). */
  async packageSecretHas(input: {
    alias: string;
    visitTicket?: string | null;
  }) {
    return await this.packageSecretHasAs(
      null,
      String(input?.alias ?? ""),
      input?.visitTicket,
    );
  }

  protected async packageSecretHasAs(
    boundPackageId: string | null,
    alias: string,
    visitTicket: string | null | undefined,
  ) {
    if (isKodyDevMockSecrets(this.env)) return { has: true };
    try {
      await this.resolvePackageSecretMount({
        alias,
        boundPackageId,
        visitTicket,
        access: "presence",
      });
      return {
        has: true,
      };
    } catch (error) {
      if (isPackageSecretAccessUnavailableError(error)) {
        return {
          has: false,
        };
      }
      throw error;
    }
  }

  /**
   * Credential client tools acting as one package (GHSA-5fv3): the package
   * `packageBoundCall` bound after its capability check, or the app package
   * for the public bridge. A sandbox-named package id never selects another
   * package's needs or bound Keys. `opener` says who new handles act as;
   * handles already open carry their own authority.
   */
  protected async getCredentialClientTools(
    boundPackageId: string | null,
    opener:
      | { mode: "handle" }
      | { mode: "runs-as"; callerContext: McpCallerContext }
      | {
          mode: "visitor-need";
          needKey: string;
          executorNeed: boolean;
        },
    visitTicket: string | null | undefined,
  ) {
    // The full ticket: its binding scopes handles to this request, and only
    // an executor need below reads an outside-org visitor from it.
    const visit = await this.requireVisit(visitTicket, { activate: true });
    if (!visit) {
      throw new CredentialClientError({
        code: "credential_denied",
        message: "Package app credentials require an active visit.",
        retryWith: [],
      });
    }
    const owner = boundPackageId ?? this.ctx.props.packageId;
    const binding = this.credentialBindingFor(visit);
    const cacheKey = JSON.stringify([
      owner,
      binding,
      opener.mode,
      opener.mode === "visitor-need"
        ? [opener.needKey, opener.executorNeed]
        : opener.mode === "runs-as"
          ? (opener.callerContext.user?.userId ?? null)
          : null,
    ]);
    const cached = this.credentialClientTools.get(cacheKey);
    if (cached) return await cached;
    const tools = (async () => {
      const visitorContext = await this.createCallerContext(null, visitTicket);
      const callerContext =
        opener.mode === "runs-as" ? opener.callerContext : visitorContext;
      // An outside-org visitor's handles resolve only through their own
      // grant, so every opener names them for executor-need handles.
      const visitorCredentialRequest =
        (opener.mode === "visitor-need" && opener.executorNeed) ||
        visit?.executorOnly
          ? await createPackageAppVisitorCredentialRequest({
              db: this.env.APP_DB,
              orgId: this.ctx.props.userId,
              callerRequest: callerContext.request,
              visitor: visit?.visitor ?? null,
            })
          : visitorContext.request;
      let runNeedEntries: ReturnType<
        typeof loadRunCredentialNeedEntries
      > | null = null;
      const loadRunNeedEntries = () =>
        (runNeedEntries ??= (async () => {
          const { preview, previewCredentialNeeds, packageId, userId } =
            this.ctx.props;
          if (!preview)
            return await loadRunCredentialNeedEntries({
              env: this.env,
              orgId: userId,
              packageIds: [packageId],
              request: callerContext.request,
            });
          const needs = savedCredentialNeeds(previewCredentialNeeds ?? []);
          return {
            needs: new Map(needs.map((need) => [need.key, need])),
            entries: {
              packageIds: [packageId],
              entryByKey: new Map(needs.map((need) => [need.key, packageId])),
            },
          };
        })());
      return createCredentialClientKodyTools({
        env: this.env,
        callerContext,
        options: {
          binding,
          resolvePackageId: async (requested) =>
            resolveCallerCredentialPackageId({
              requested,
              callerPackageId: owner,
            }),
          // Needs load for anonymous visitors too: an opted-in need is the
          // only way they reach a credential.
          runNeeds: async () => (await loadRunNeedEntries()).needs,
          // The app package is the entry: a bound dependency's need reads
          // the app's mappings.
          runEntries: async () => (await loadRunNeedEntries()).entries,
          packageAppAuthority: createPackageAppCredentialAuthority({
            env: this.env,
            scope: this.authorityScope(),
            grantScope: this.grantScope(),
            visitorRequest: visitorCredentialRequest ?? null,
            issue:
              opener.mode === "runs-as"
                ? { runsAs: true }
                : opener.mode === "visitor-need"
                  ? { visitorNeed: opener.needKey }
                  : null,
            waitUntil: (promise) => this.ctx.waitUntil(promise),
          }),
          waitUntil: (promise) => {
            this.ctx.waitUntil(promise);
          },
        },
      });
    })();
    this.credentialClientTools.set(cacheKey, tools);
    return await tools;
  }

  async credentialClientCall(input: {
    name: string;
    args?: unknown;
    visitTicket?: string | null;
  }) {
    return await this.credentialClientCallAs(null, input, input.visitTicket);
  }

  protected async credentialClientCallAs(
    boundPackageId: string | null,
    input: { name: string; args?: unknown },
    visitTicket?: string | null,
  ) {
    await this.requireProdPreviewVisit(visitTicket);
    const name = String(input.name ?? "").trim();
    const allowed = new Set<string>(Object.values(credentialClientToolNames));
    if (!allowed.has(name)) {
      throw new Error(`Unknown credential client tool "${name}".`);
    }
    const args =
      input.args !== null &&
      typeof input.args === "object" &&
      !Array.isArray(input.args)
        ? (input.args as Record<string, unknown>)
        : {};
    const callTool = async (tools: AdditionalKodyTools, toolArgs: unknown) => {
      const tool = tools[name];
      if (typeof tool !== "function") {
        throw new Error(`Credential client tool "${name}" is not available.`);
      }
      return await tool(toolArgs);
    };
    if (name === credentialClientToolNames.open && "visitorNeed" in args) {
      return await this.openVisitorCredential(
        boundPackageId,
        args,
        callTool,
        visitTicket,
      );
    }
    const opens =
      name === credentialClientToolNames.open ||
      name === credentialClientToolNames.openAll ||
      name === credentialClientToolNames.check;
    // Executor needs never resolve from the runs-as path. Refuse before
    // runWithAuthority, which would otherwise hand back the publisher's
    // credential.
    if (
      opens &&
      typeof args.key === "string" &&
      (await this.publishedCredentialSupplier(args.key.trim(), visitTicket)) ===
        "executor"
    ) {
      const key = args.key.trim();
      throw new CredentialClientError({
        code: "credential_denied",
        message: `Credential need "${key}" is supplied by each app visitor; use credential.visitor("${key}")`,
        retryWith: [],
      });
    }
    if (!opens) {
      // Sign, call, and refresh use an open handle, which carries who it
      // acts as.
      return await callTool(
        await this.getCredentialClientTools(
          boundPackageId,
          { mode: "handle" },
          visitTicket,
        ),
        args,
      );
    }
    return await this.runWithAuthority({
      callName: `credential:${name}`,
      storageId: null,
      visitTicket,
      run: async (callerContext) => {
        if (args.name !== undefined && args.name !== null) {
          // The runs-as person's credentials are capped to declared needs.
          throw this.capabilityNotDeclared("credential.named", boundPackageId);
        }
        const result = await callTool(
          await this.getCredentialClientTools(
            boundPackageId,
            { mode: "runs-as", callerContext },
            visitTicket,
          ),
          args,
        );
        // Credential refusals come back as results, not throws, so the
        // owner's app-call-denied item needs this (ADR 0104).
        if (isProfileDeniedCredentialResult(result)) {
          await this.noteHardRejection(
            typeof args.key === "string"
              ? `credential("${args.key.trim()}")`
              : `credential:${name}`,
            visitTicket,
            "profile_denied",
          );
        }
        return result;
      },
    });
  }

  /**
   * `credential.visitor(need)`: the visitor's own credential for a declared
   * `kody.app.visitorNeeds` credential need, while their consent covers it.
   * Never falls back to the runs-as person.
   */
  protected async openVisitorCredential(
    boundPackageId: string | null,
    args: Record<string, unknown>,
    callTool: (
      tools: AdditionalKodyTools,
      toolArgs: unknown,
    ) => Promise<unknown>,
    visitTicket: string | null | undefined,
  ) {
    const key =
      typeof args.visitorNeed === "string" ? args.visitorNeed.trim() : "";
    const directSupplier = await this.assertVisitorCredentialIsExecutorSupplied(
      key,
      visitTicket,
    );
    if (directSupplier === "executor") {
      await this.visitorConsentCallerContext(key, visitTicket, {
        executorNeed: true,
      });
      return await callTool(
        await this.getCredentialClientTools(
          boundPackageId,
          {
            mode: "visitor-need",
            needKey: key,
            executorNeed: true,
          },
          visitTicket,
        ),
        { key },
      );
    }
    const need = Object.hasOwn(this.ctx.props.visitorNeeds, key)
      ? this.ctx.props.visitorNeeds[key]
      : undefined;
    if (!need?.credential) {
      throw new PackageAppVisitorConsentError(
        `"${key}" is not a credential need this app declares in kody.app.visitorNeeds.`,
      );
    }
    const supplier = await this.assertVisitorCredentialIsExecutorSupplied(
      need.credential,
      visitTicket,
    );
    const scopeNeed = supplier === "executor" ? need.credential : key;
    await this.visitorConsentCallerContext(scopeNeed, visitTicket, {
      executorNeed: supplier === "executor",
    });
    return await callTool(
      await this.getCredentialClientTools(
        boundPackageId,
        {
          mode: "visitor-need",
          needKey: scopeNeed,
          executorNeed: supplier === "executor",
        },
        visitTicket,
      ),
      { key: need.credential },
    );
  }
}
