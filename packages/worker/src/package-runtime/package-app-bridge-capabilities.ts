import { buildPackageAppAuthSlug } from '@kody-internal/shared/public-urls.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { RuntimePackageAppVisitor } from '@kody-internal/shared/runtime-worker.ts'
import { listVisibleEnabledMcpServerRefsCached } from '#worker/mcp-client/settings-service.ts'
import { INTEGRATION_RUNTIME_CONFIG_TOOL_NAME } from '#mcp/execute-modules/kody-runtime-utils.ts'
import { takeSecretAuthorityFromCapabilityArgs } from '#worker/secrets/secret-authority.ts'
import { requirePackageAppCapabilityRuntime } from '#worker/runtime-worker-service.ts'
import { assertPackageAppProdPreviewAccess } from '#mcp/capabilities/package-app-access.ts'
import { checkPackageAppRateLimit } from '#worker/package-runtime/package-app-rate-limit.ts'
import { loadPackageAppSpendCached } from '#worker/package-runtime/package-app-spend.ts'
import {
	packageAppIdentityCapabilityName,
	packageAppVisitorConsents,
	packageAppVisitorNeedCallName,
	PackageAppRunsAsUnavailableError,
	PackageAppVisitorConsentError,
	type PackageAppRunsAsSource,
} from './package-app-authority.ts'
import {
	PackageAppCapabilityNotDeclaredError,
	PackageAppCapabilityUnavailableError,
} from './package-app-authority-rejections.ts'
import { findLivePackageAppOauthGrant } from '#app/package-app-oauth-grants.ts'
import { scopesIncludeEmail } from '#app/package-app-oauth-scopes.ts'
import { PackageAppBridgeCore } from './package-app-bridge-core.ts'
import { getPackageAppCapabilityAccess } from './package-app-capability-access.ts'
import {
	loadPackageAppVisitorPerson,
	packageAppLimiterTiming,
	unwrapPackageAppCapabilityResult,
} from './package-app-bridge-shared.ts'
import { toUnheldSourceView } from '#worker/repo/serving-commit.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { loadPublishedCredentialNeeds } from '#worker/credentials/credential-needs-closure.ts'

function unavailableCapability(input: {
	name: string
	unavailable?: (name: string) => Error
}) {
	return (
		input.unavailable?.(input.name) ??
		new Error(`Package app capability "${input.name}" is not available.`)
	)
}

export class PackageAppCapabilitiesBridge extends PackageAppBridgeCore {
	async listMcpServerNames(): Promise<Array<string>> {
		try {
			const refs = await listVisibleEnabledMcpServerRefsCached({
				env: this.env,
				userId: this.ctx.props.userId,
				packageId: this.ctx.props.packageId,
			})
			return refs.map((ref) => ref.name)
		} catch (error) {
			reportHandledError('list-mcp-server-names-read', error)
			return []
		}
	}

	async callCapability(input: {
		name: string
		args?: unknown
		visitTicket?: string | null
	}) {
		return await this.callCapabilityAs(null, input, input.visitTicket)
	}

	/**
	 * Names the app manifest that was checked and, for a call bound to an
	 * imported package, that package. Read from bridge props only.
	 */
	protected capabilityNotDeclared(name: string, boundPackageId: string | null) {
		const { appPackage, dependencyPackageNames, packageId } = this.ctx.props
		const bound = boundPackageId?.trim() || null
		const callingPackage =
			bound && bound !== packageId.trim()
				? (dependencyPackageNames?.[bound] ?? null)
				: null
		return new PackageAppCapabilityNotDeclaredError(name, {
			app: appPackage ?? null,
			callingPackage,
		})
	}

	// Both direct calls and declared visitor needs must bind the report
	// to the verified person, independently of the capability caller.
	private async assertInsightsViewer(
		args: Record<string, unknown>,
		ticket?: string | null,
	) {
		const visitor = await this.visitorFor(ticket)
		if (!visitor || visitor.userId !== args.viewerUserId)
			throw new Error('Admin insights require the signed-in visitor.')
	}

	protected async callCapabilityAs(
		boundPackageId: string | null,
		input: { name: string; args?: unknown },
		visitTicket?: string | null,
	) {
		const name = input.name.trim()
		// Discard any caller-supplied authority field (GHSA-5fv3).
		const { args } = takeSecretAuthorityFromCapabilityArgs([input.args ?? {}])
		const capabilityArgs = (args[0] ?? {}) as Record<string, unknown>
		if (name === 'adminInsightsGet')
			await this.assertInsightsViewer(capabilityArgs, visitTicket)
		if (name === packageAppIdentityCapabilityName) {
			return await this.visitorIdentityAnswer(
				boundPackageId,
				capabilityArgs,
				visitTicket,
			)
		}
		if (name === packageAppVisitorNeedCallName) {
			return await this.callVisitorNeed(
				boundPackageId,
				capabilityArgs,
				visitTicket,
			)
		}
		if (name === INTEGRATION_RUNTIME_CONFIG_TOOL_NAME) {
			return await this.integrationRuntimeConfig(capabilityArgs, visitTicket)
		}
		// Host functions, not capabilities: no declaration needed, and they
		// stay scoped to the app package even when an import calls them.
		if (name === 'appRateLimit') return await this.appRateLimit(capabilityArgs)
		if (name === 'appSpendGet') return await this.appSpendGet()
		if (name === 'appPublisherGet') return await this.appPublisherGet()
		const declared = new Set([
			...(this.ctx.props.declaredCapabilities ?? []),
			...(this.ctx.props.capabilityAllowance ?? []),
		])
		return await this.runWithAuthority({
			callName: name,
			storageId: null,
			visitTicket,
			run: async (callerContext) => {
				if (!declared.has(name)) {
					throw this.capabilityNotDeclared(name, boundPackageId)
				}
				return await this.invokeCapability(boundPackageId, callerContext, {
					name,
					args: capabilityArgs,
					unavailable: (missing) =>
						new PackageAppCapabilityUnavailableError(missing),
				})
			},
		})
	}

	/**
	 * `createAuthenticatedFetch(name)` reads non-secret integration config
	 * through this host-side helper. It is internal, not a capability, so it
	 * needs no `kody.app.capabilities` entry.
	 */
	protected async integrationRuntimeConfig(
		args: Record<string, unknown>,
		visitTicket: string | null | undefined,
	) {
		return await this.runWithAuthority({
			callName: INTEGRATION_RUNTIME_CONFIG_TOOL_NAME,
			storageId: null,
			visitTicket,
			run: async (callerContext) => {
				if (typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__) {
					const capability = await getPackageAppCapabilityAccess(
						this.env,
						callerContext,
						'integrationGet',
					)
					if (!capability)
						throw new Error('Integration config is not available to this app.')
					const runtime = requirePackageAppCapabilityRuntime(this.env)
					return unwrapPackageAppCapabilityResult(
						await runtime.readPackageAppIntegrationConfig(callerContext, args),
					)
				} else {
					const { readPackageAppIntegrationConfig } =
						await import('./package-app-capability-runtime.ts')
					return await readPackageAppIntegrationConfig(
						this.env,
						callerContext,
						args,
					)
				}
			},
		})
	}

	protected async invokeCapability(
		boundPackageId: string | null,
		callerContext: McpCallerContext,
		input: {
			name: string
			args: Record<string, unknown>
			unavailable?: (name: string) => Error
		},
	) {
		const invocation = {
			callerContext,
			name: input.name,
			args: input.args,
			boundPackageId,
			packageStorageGrantIds: this.ctx.props.packageStorageGrantIds,
			prodPreview: this.ctx.props.preview?.target === 'prod',
		}
		let result
		if (typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__) {
			const capability = await getPackageAppCapabilityAccess(
				this.env,
				callerContext,
				input.name,
			)
			if (!capability) throw unavailableCapability(input)
			if (invocation.prodPreview) assertPackageAppProdPreviewAccess(capability)
			const runtime = requirePackageAppCapabilityRuntime(this.env)
			result = unwrapPackageAppCapabilityResult(
				await runtime.invokePackageAppCapability(invocation),
			)
		} else {
			const { invokeAuthorizedPackageAppCapability } =
				await import('./package-app-capability-runtime.ts')
			result = await invokeAuthorizedPackageAppCapability(this.env, invocation)
		}
		if (!result.found) throw unavailableCapability(input)
		return result.value
	}

	/**
	 * `metaGetCurrentUser` names the visitor, never the runs-as person:
	 * identity is information, not authority. In a visit, "current user" is
	 * the visitor, with their own display name and members' role. Email is
	 * the visitor's own address, and only when they shared it (the `email`
	 * consent scope) or the app belongs to their own personal org. Otherwise
	 * it is empty. The publisher's identity is `kody.appPublisherGet()`.
	 */
	protected async visitorIdentityAnswer(
		boundPackageId: string | null,
		args: Record<string, unknown>,
		visitTicket: string | null | undefined,
	) {
		const visit = await this.requireVisit(visitTicket)
		if (visit?.executorOnly) {
			// An outside-org visitor gets the identity-only answer, never more.
			return {
				user_id: visit.visitor.userId,
				username: visit.visitor.username,
				email: '',
				display_name: visit.visitor.username,
				org: { slug: this.ctx.props.orgSlug ?? '' },
				profile: visit.visitor.profile
					? { id: visit.visitor.profile.id, name: visit.visitor.profile.name }
					: null,
				scopes: [...visit.scopes],
			}
		}
		const visitor = visit?.visitor ?? null
		const basePromise = this.invokeCapability(
			boundPackageId,
			this.callerContextForVisit(null, visit),
			{ name: packageAppIdentityCapabilityName, args },
		) as Promise<Record<string, unknown>>
		if (!visitor) return await basePromise
		const personPromise = loadPackageAppVisitorPerson(this.env.APP_DB, visitor)
		// A refused capability is the error the caller sees, whatever happens to
		// this read. Awaiting `personPromise` below still throws.
		void personPromise.catch(() => {})
		const base = await basePromise
		const person = await personPromise
		const ownApp = person?.personalOrgId === this.ctx.props.userId
		const shared =
			ownApp ||
			// Last, so an email consent revoked during the reads above counts.
			Boolean(
				person?.email &&
				(await this.findVisitorGrant(visitor)
					.then((grant) => grant && scopesIncludeEmail(grant.scopes))
					.catch((error: unknown) => {
						reportHandledError('package-app-visitor-grant-read', error)
						return false
					})),
			)
		return {
			...base,
			user_id: visitor.userId,
			username: visitor.username,
			email: shared ? (person?.email ?? '') : '',
			display_name: person?.displayName ?? visitor.username,
			role: visitor.role,
			profile: visitor.profile
				? { id: visitor.profile.id, name: visitor.profile.name }
				: null,
		}
	}

	/** The app's runs-as person (the publisher unless an Owner chose someone). */
	async appPublisherGet(): Promise<{
		user_id: string
		username: string
		email: string
		display_name: string
		org: { slug: string }
		source: PackageAppRunsAsSource
	}> {
		const runsAs = await this.loadRunsAs()
		if (runsAs.status !== 'ready') {
			throw new PackageAppRunsAsUnavailableError(runsAs.reason)
		}
		return {
			user_id: runsAs.personId,
			username: runsAs.username,
			email: runsAs.email,
			display_name: runsAs.displayName,
			org: { slug: this.ctx.props.orgSlug ?? '' },
			source: runsAs.source,
		}
	}

	protected async findVisitorGrant(visitor: RuntimePackageAppVisitor) {
		const { orgSlug, kodyId, appId } = this.ctx.props
		if (!orgSlug) return null
		return await findLivePackageAppOauthGrant({
			db: this.env.APP_DB,
			personId: visitor.userId,
			orgUsername: orgSlug.toLowerCase(),
			kodyId: buildPackageAppAuthSlug({ kodyId, appId }),
		})
	}

	/**
	 * `kody.visitorNeed({ need, args })`: run a declared visitor need as the
	 * signed-in visitor, on their own data. Needs a live Sign in with Kody
	 * grant that covers the need's scope, checked on every call. Any failure
	 * is an error; it never falls back to the runs-as person.
	 */
	protected async callVisitorNeed(
		boundPackageId: string | null,
		args: Record<string, unknown>,
		visitTicket: string | null | undefined,
	) {
		const key = typeof args.need === 'string' ? args.need.trim() : ''
		const need = Object.hasOwn(this.ctx.props.visitorNeeds, key)
			? this.ctx.props.visitorNeeds[key]
			: undefined
		if (!need) {
			throw new PackageAppVisitorConsentError(
				`"${key}" is not a visitor need this app declares in kody.app.visitorNeeds.`,
			)
		}
		if (need.credential) {
			await this.assertVisitorCredentialIsExecutorSupplied(
				need.credential,
				visitTicket,
			)
		}
		if (!need.capability) {
			throw new PackageAppVisitorConsentError(
				`Visitor need "${key}" is a credential need. Open it with credential.visitor("${key}").`,
			)
		}
		const visitorContext = await this.visitorConsentCallerContext(
			key,
			visitTicket,
		)
		const needArgs =
			args.args !== null &&
			typeof args.args === 'object' &&
			!Array.isArray(args.args)
				? (args.args as Record<string, unknown>)
				: {}
		if (need.capability === 'adminInsightsGet')
			await this.assertInsightsViewer(needArgs, visitTicket)
		return await this.invokeCapability(boundPackageId, visitorContext, {
			name: need.capability,
			args: needArgs,
		})
	}

	/**
	 * The visitor, acting on their own data for one consented need. The grant
	 * is read live on every call so a revoke takes effect on the next one.
	 */
	protected async visitorConsentCallerContext(
		needKey: string,
		visitTicket: string | null | undefined,
		options: { executorNeed?: boolean } = {},
	) {
		const visitor = options.executorNeed
			? ((await this.requireVisit(visitTicket))?.visitor ?? null)
			: await this.visitorFor(visitTicket)
		if (!visitor) {
			throw new PackageAppVisitorConsentError(
				'This needs a visitor signed in with Kody. Anonymous visitors cannot share their own data.',
			)
		}
		const consents = await packageAppVisitorConsents({
			db: this.env.APP_DB,
			visitorPersonId: visitor.userId,
			grantScope: this.grantScope(),
			needKey,
			waitUntil: (promise) => this.ctx.waitUntil(promise),
		})
		if (!consents) {
			throw new PackageAppVisitorConsentError(
				`The visitor has not allowed this app to use "${needKey}". Ask them to sign in with Kody and allow it.`,
			)
		}
		return await this.createCallerContext(null, visitTicket)
	}

	async appRateLimit(input: {
		key?: unknown
		limit?: unknown
		windowSeconds?: unknown
		edge?: unknown
	}) {
		const measurement = packageAppLimiterTiming.getStore()
		return await checkPackageAppRateLimit({
			buckets: this.env.PACKAGE_APP_RATE_LIMIT_BUCKET,
			edge: input?.edge === true ? this.env : undefined,
			packageId: this.ctx.props.packageId,
			key: input?.key,
			limit: input?.limit,
			windowSeconds: input?.windowSeconds,
			onLease:
				measurement &&
				((lease) => {
					measurement.lease = lease
				}),
		})
	}

	async appSpendGet() {
		return await loadPackageAppSpendCached({
			db: this.env.APP_DB,
			orgId: this.ctx.props.userId,
			packageId: this.ctx.props.packageId,
		})
	}

	protected async publishedCredentialSupplier(
		credentialKey: string,
		visitTicket: string | null | undefined,
	): Promise<'publisher' | 'executor' | null> {
		if (this.ctx.props.preview)
			return (
				this.ctx.props.previewCredentialNeeds?.find(
					(need) => need.key === credentialKey,
				)?.supplier ?? null
			)
		const callerContext = await this.createCallerContext(null, visitTicket)
		const source = await getEntitySourceById(
			this.env.APP_DB,
			this.ctx.props.sourceId,
		)
		const needs = await loadPublishedCredentialNeeds({
			env: this.env,
			userId: this.ctx.props.userId,
			sourceId: this.ctx.props.sourceId,
			// The needs of the commit the app runs, not one held for approval.
			source: source ? toUnheldSourceView(source) : null,
			request: callerContext.request,
		})
		return needs.find((need) => need.key === credentialKey)?.supplier ?? null
	}

	protected async assertVisitorCredentialIsExecutorSupplied(
		credentialKey: string,
		visitTicket: string | null | undefined,
	): Promise<'publisher' | 'executor' | null> {
		const supplier = await this.publishedCredentialSupplier(
			credentialKey,
			visitTicket,
		)
		if (supplier !== 'publisher') return supplier
		throw new PackageAppVisitorConsentError(
			`Credential need "${credentialKey}" is supplied by the publisher; use credential("${credentialKey}")`,
		)
	}
}
