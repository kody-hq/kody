import { buildPackageAppAuthSlug } from '@kody-internal/shared/public-urls.ts'
import { getLiveOrgMembership } from '#worker/orgs/org-members-list.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { RequestBilling } from '@kody-internal/shared/request-context.ts'
import type { RuntimePackageAppVisitor } from '@kody-internal/shared/runtime-worker.ts'
import { withRequestBilling } from './package-app-billing.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import type { PackagePreviewRuntimeIdentity } from '#worker/package-previews/runtime-identity.ts'
import type { AdditionalKodyTools } from '#worker/mcp/runtime-helper-manifest.ts'
import {
	createExecutionSecretRedactor,
	type ExecutionSecretRedactor,
} from '#worker/secrets/execution-secret-redactor.ts'
import {
	type PackageAppVerifiedVisit,
	verifyPackageAppVisitTicket,
} from './package-app-visit-ticket.ts'
import {
	loadPackageAppRunsAs,
	PackageAppRunsAsUnavailableError,
	type PackageAppAuthorityScope,
	type PackageAppRunsAs,
	type PackageAppVisitorGrantScope,
} from './package-app-authority.ts'
import {
	PackageAppCapabilityNotDeclaredError,
	type PackageAppAuthorityRejectionKind,
	schedulePackageAppAuthorityRejection,
} from './package-app-authority-rejections.ts'
import {
	isProfileDenial,
	requirePackageAppPreview,
	type PackageAppRuntimeBridgeProps,
} from './package-app-bridge-shared.ts'
import { fetchPackagePreviewMock } from '#worker/package-previews/mock-outbound.ts'
import { createPackageStorageAccessDeniedMessage } from '#worker/storage-runner.ts'
import { gatewayErrorResponse } from '#mcp/sandbox-rpc-outcome.ts'
import {
	oauthGrantResponseMode,
	oauthGrantSealingUnavailable,
} from '#mcp/oauth-grant-response.ts'
import { withPackageAppAdmissionWrites } from './package-app-admission-writes.ts'

export class PackageAppBridgeCore {
	protected readonly ctx: ExecutionContext<PackageAppRuntimeBridgeProps>
	protected readonly env: Env

	constructor(ctx: ExecutionContext, env: Env) {
		this.ctx = ctx as ExecutionContext<PackageAppRuntimeBridgeProps>
		this.env = withPackageAppAdmissionWrites(env, (work) => ctx.waitUntil(work))
	}

	protected readonly credentialClientTools = new Map<
		string,
		Promise<AdditionalKodyTools>
	>()
	protected readonly secretRedactor: ExecutionSecretRedactor =
		createExecutionSecretRedactor()

	protected assertPreviewActive(preview: PackagePreviewRuntimeIdentity) {
		return requirePackageAppPreview({
			env: this.env,
			userId: this.ctx.props.userId,
			preview,
			savedPackage: {
				id: this.ctx.props.packageId,
				sourceId: this.ctx.props.sourceId,
				publishedCommit: this.ctx.props.publishedCommit,
			},
		})
	}

	protected authorityScope(): PackageAppAuthorityScope {
		return {
			orgId: this.ctx.props.userId,
			packageId: this.ctx.props.packageId,
			preview: this.ctx.props.preview,
		}
	}

	/** The app's runs-as person in the owning org, with their live role. */
	protected createRunsAsCallerContext(
		runsAs: Extract<PackageAppRunsAs, { status: 'ready' }>,
		storageId: string | null,
		billing: RequestBilling | null | undefined,
	) {
		const callerContext = createMcpCallerContext({
			baseUrl: this.ctx.props.baseUrl,
			executionOrigin: 'background',
			user: {
				userId: runsAs.personId,
				...(runsAs.personalOrgId
					? { personalOrgId: runsAs.personalOrgId }
					: {}),
				email: runsAs.email,
				username: runsAs.username,
				displayName: runsAs.displayName,
			},
			orgBinding: {
				org: { id: this.ctx.props.userId, slug: runsAs.request.org.slug },
				role: runsAs.role,
			},
			storageContext: {
				sessionId: null,
				appId: this.ctx.props.packageId,
				packageId: this.ctx.props.packageId,
				storageId,
			},
			source: { kind: 'package-app' },
			profileId: runsAs.request.credential.profileId ?? null,
			profileChain: runsAs.request.credential.profileChain ?? null,
			profileOrgId: runsAs.request.credential.profileOrgId ?? null,
		})
		return withRequestBilling(callerContext, billing)
	}

	/** Never throws: an unreadable visit ticket counts as anonymous. */
	protected async noteHardRejection(
		callName: string,
		visitTicket: string | null | undefined,
		kind: PackageAppAuthorityRejectionKind = 'capability_not_declared',
	) {
		let visitor: RuntimePackageAppVisitor | null = null
		try {
			visitor = await this.visitorFor(visitTicket)
		} catch (error) {
			reportHandledError('note-hard-rejection-resolve-visitor', error)
		}
		schedulePackageAppAuthorityRejection({
			env: this.env,
			event: {
				ownerId: this.ctx.props.userId,
				packageId: this.ctx.props.packageId,
				callName,
				kind,
				visitorId: visitor?.userId ?? null,
			},
			waitUntil: (promise) => this.ctx.waitUntil(promise),
		})
	}

	/** A lookup failure fails the call. Never runs as the visitor. */
	protected async loadRunsAs(): Promise<PackageAppRunsAs> {
		try {
			return await loadPackageAppRunsAs({
				env: this.env,
				scope: this.authorityScope(),
			})
		} catch (error) {
			console.error(
				JSON.stringify({
					event: 'package_app_runs_as_lookup_failed',
					packageId: this.ctx.props.packageId,
					error: error instanceof Error ? error.name : 'unknown',
				}),
			)
			throw new PackageAppRunsAsUnavailableError('lookup-failed', {
				cause: error,
			})
		}
	}

	protected async requireRunsAs() {
		const runsAs = await this.loadRunsAs()
		if (runsAs.status !== 'ready') {
			throw new PackageAppRunsAsUnavailableError(runsAs.reason)
		}
		return runsAs
	}

	/**
	 * Run one bridge call as the app's runs-as person (ADR 0068 amendment
	 * 2026-10-24). Authority failures throw; a call refused as not declared
	 * also leaves a hard-rejection row. Visitor identity and consented
	 * visitor-data calls stay on their own paths.
	 */
	protected async runWithAuthority<T>(input: {
		callName: string
		storageId: string | null
		/** This request's visit ticket, as the wrapper passed it. */
		visitTicket: string | null | undefined
		activateVisit?: boolean
		run: (callerContext: McpCallerContext) => Promise<T>
	}): Promise<T> {
		await this.requireProdPreviewVisit(input.visitTicket)
		const billing = (
			await this.requireActingVisit(input.visitTicket, input.activateVisit)
		)?.billing
		const runsAs = await this.requireRunsAs()
		try {
			return await input.run(
				this.createRunsAsCallerContext(runsAs, input.storageId, billing),
			)
		} catch (error) {
			if (error instanceof PackageAppCapabilityNotDeclaredError) {
				await this.noteHardRejection(input.callName, input.visitTicket)
			} else if (
				isProfileDenial(error, runsAs.request.credential.profileId != null)
			) {
				await this.noteHardRejection(
					input.callName,
					input.visitTicket,
					'profile_denied',
				)
			}
			throw error
		}
	}

	protected async requireVisit(
		ticket: string | null | undefined,
		options?: {
			startWork?: boolean
			activate?: boolean
			skipAuthorize?: boolean
		},
	) {
		if (typeof ticket !== 'string' || ticket === '') return null
		const audience = this.ctx.props.visitAudience
		if (!audience) {
			throw new Error('Package app visit ticket is not valid.')
		}
		const { skipAuthorize, ...verifyOptions } = options ?? {}
		return await verifyPackageAppVisitTicket({
			env: this.env,
			ticket,
			audience,
			...verifyOptions,
			authorize:
				!skipAuthorize && this.ctx.props.preview?.target === 'prod'
					? (claims) => this.requireProdPreviewMember(claims)
					: undefined,
		})
	}

	protected async requireProdPreviewMember(claims: PackageAppVerifiedVisit) {
		if (
			!claims.visitor ||
			claims.executorOnly ||
			!(await getLiveOrgMembership(
				this.env.APP_DB,
				this.ctx.props.userId,
				claims.visitor.userId,
			))
		)
			throw new Error('Prod preview authority requires an organization member.')
	}

	protected async requireProdPreviewVisit(ticket: string | null | undefined) {
		if (
			this.ctx.props.preview?.target === 'prod' &&
			!(await this.requireVisit(ticket))
		)
			throw new Error('Prod preview authority requires an organization member.')
	}

	/**
	 * The visit every path except executor credentials acts on. An
	 * executor-only ticket (an outside-org visitor) or an anonymous ticket
	 * counts as no visit, so storage, capabilities and identity stay
	 * anonymous (plus identity).
	 */
	protected async requireActingVisit(
		ticket: string | null | undefined,
		activate?: boolean,
	) {
		return this.actingVisit(await this.requireVisit(ticket, { activate }))
	}

	private actingVisit(visit: PackageAppVerifiedVisit | null) {
		return visit?.visitor && !visit.executorOnly ? visit : null
	}

	/** Who is visiting this request, from the ticket. Identity, not authority. */
	protected async visitorFor(
		ticket: string | null | undefined,
	): Promise<RuntimePackageAppVisitor | null> {
		const visit = await this.requireActingVisit(ticket)
		return visit?.visitor ?? null
	}

	protected async createCallerContext(
		storageId: string | null,
		ticket?: string | null,
	) {
		return this.callerContextForVisit(
			storageId,
			await this.requireVisit(ticket),
		)
	}

	/**
	 * The caller context for a visit `requireVisit` just returned. Call it
	 * before any other wait: a visit can end while the call waits, and this
	 * does not check again.
	 */
	protected callerContextForVisit(
		storageId: string | null,
		verifiedVisit: PackageAppVerifiedVisit | null,
	) {
		const visit = this.actingVisit(verifiedVisit)
		const visitor = visit?.visitor ?? null
		const email = visit?.owner.email ?? this.ctx.props.email
		const displayName = visit?.owner.displayName ?? this.ctx.props.displayName
		const orgSlug = visit?.owner.orgSlug ?? this.ctx.props.orgSlug
		const callerContext = createMcpCallerContext({
			baseUrl: this.ctx.props.baseUrl,
			executionOrigin: 'background',
			user: visitor
				? {
						userId: visitor.userId,
						email,
						username: visitor.username,
						displayName,
					}
				: null,
			orgBinding: visitor
				? {
						org: { id: this.ctx.props.userId, slug: orgSlug },
						role: visitor.role,
					}
				: undefined,
			...(visit && 'credentialProfileId' in visit && visit.credentialProfileId
				? {
						profileId: visit.credentialProfileId,
						profileChain: visit.credentialProfileChain ?? null,
						profileOrgId: visit.credentialProfileOrgId ?? null,
					}
				: {}),
			...(visit && 'credentialScopes' in visit && visit.credentialScopes
				? { scopes: visit.credentialScopes }
				: {}),
			storageContext: {
				sessionId: null,
				appId: this.ctx.props.packageId,
				packageId: this.ctx.props.packageId,
				storageId,
			},
			source: { kind: 'package-app' },
		})
		return withRequestBilling(callerContext, visit?.billing)
	}

	/**
	 * Every ticket, anonymous included, carries this request's binding. With
	 * no ticket there is no binding, and opening a client fails closed.
	 */
	protected credentialBindingFor(visit: PackageAppVerifiedVisit | null) {
		return visit?.credentialClientBinding ?? ''
	}

	protected async assertPackageBindingCapability(
		token: unknown,
		packageId: unknown,
	) {
		const expected = this.ctx.props.packageBindingToken
		if (
			typeof token !== 'string' ||
			!expected ||
			!(await timingSafeEqualString(token, expected))
		) {
			throw new Error('Package binding capability is invalid.')
		}
		const normalized = typeof packageId === 'string' ? packageId.trim() : ''
		if (!normalized) {
			throw new Error('Package binding requires a package id.')
		}
		return this.assertPackageStorageGranted(normalized)
	}

	protected grantScope(): PackageAppVisitorGrantScope | null {
		if (this.ctx.props.preview) return null
		const { orgSlug, kodyId, appId } = this.ctx.props
		return orgSlug
			? { orgSlug, kodyId: buildPackageAppAuthSlug({ kodyId, appId }) }
			: null
	}

	protected assertPackageStorageGranted(packageId: string) {
		const normalizedPackageId = packageId.trim()
		if (!normalizedPackageId) {
			throw new Error('packageStorage requires a non-empty package id.')
		}
		const grantedPackageIds = new Set(this.ctx.props.packageStorageGrantIds)
		if (!grantedPackageIds.has(normalizedPackageId)) {
			throw new Error(
				createPackageStorageAccessDeniedMessage(normalizedPackageId),
			)
		}
		return normalizedPackageId
	}

	async fetchPreviewMock(request: Request) {
		const { preview, previewMocks } = this.ctx.props
		try {
			if (oauthGrantResponseMode(request.headers))
				throw new Error(oauthGrantSealingUnavailable)
			if (
				this.ctx.props.anonymousPreviewShare ||
				!preview ||
				preview.target === 'prod'
			)
				throw new Error('Mock preview runtime is unavailable.')
			await this.assertPreviewActive(preview)
			return await fetchPackagePreviewMock({
				loader: this.env.APP_LOADER,
				preview,
				mocks: previewMocks,
				request,
			})
		} catch (error) {
			return gatewayErrorResponse(error)
		}
	}
}
