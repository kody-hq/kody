import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import type { OrgAuditCause } from '#worker/orgs/org-audit.ts'
/**
 * Enablement writes from people (credentials plan v4, section 3.3). Each
 * person turns triggers on for themselves; nobody enables a trigger for
 * someone else, and publishing never turns anything on. An enabler, or an
 * Owner, can turn an enablement off.
 */
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	authorize,
	checkPermission,
	computeEffectivePermissions,
	hasOwnerAuthority,
	packageResource,
} from '#worker/authorization/authorize.ts'
import {
	armJobForEnablement,
	type ArmJobForEnablementResult,
} from '#worker/jobs/arm-job-for-enablement.ts'
import { buildPackageJobId } from '#worker/jobs/package-job-id.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import {
	deliverPlannedEnablementToggle,
	planEnablementToggle,
	plannedEnablementToggleStatements,
	toggleActorFromRequest,
} from '#worker/jobs/toggle-audit.ts'
import { resolveSavedPackage } from '#worker/package-invocations/module-artifacts.ts'
import {
	listPackageSubscriptions,
	listPackageWebhooks,
	webhookHmacVerification,
} from '#worker/package-registry/manifest.ts'
import { loadPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import {
	buildCredentialApprovalHref,
	isInboundEmailApprovalTopic,
	type CredentialProposalSender,
	type NarrowedEmailSender,
} from '#universal/credential-contracts.ts'
import { buildWebhookApprovalUrl } from '#worker/webhooks/approval.ts'
import {
	buildSetWebhookEndpointHmacSecretStatement,
	getWebhookEndpointByIdForUser,
	getWebhookEndpointByKey,
	listWebhookEndpointsByName,
} from '#worker/webhooks/repo.ts'
import { mintPackageOwnedWebhookHmacCiphertext } from '#worker/webhooks/signing-secret.ts'
import {
	buildEnablementInsertedGuardStatement,
	buildInsertEnablementStatement,
	buildInsertWebhookEnablementStatement,
	buildDisableEnablementStatement,
	emailSenderEnablementConflictMessage,
	findLiveEmailSenderEnablement,
	getEnablementById,
	isEmailSenderOneLiveConflict,
	isWebhookOneLiveConflict,
	listEnablementsForInstance,
	listEnablementsForOrg,
	narrowMigratedEmailCatchAll,
	rebindProfilePausedEnablement,
} from './repo.ts'
import {
	canonicalizeEnablementSender,
	isCompleteEnablementSender,
} from './sender-match.ts'
import type {
	EnablementRecord,
	EnablementSenderKind,
	EnablementTriggerKind,
} from './types.ts'

export type TriggerEnablementErrorCode =
	| 'trigger_unknown'
	| 'webhook_not_minted'
	| 'webhook_other_enabler'
	| 'webhook_approval_required'
	| 'email_approval_required'
	| 'email_sender_conflict'

/** A trigger the caller cannot turn on, with a code mapping surfaces can show. */
export class TriggerEnablementError extends McpCallerError {
	readonly code: TriggerEnablementErrorCode

	constructor(code: TriggerEnablementErrorCode, message: string) {
		super(message)
		this.name = 'TriggerEnablementError'
		this.code = code
	}
}

function requireActor(request: RequestContext) {
	return request.actor
		? Effect.succeed(request.actor)
		: Effect.fail(
				new McpCallerError(
					'Only a signed-in person can turn a trigger on, and it runs as them.',
				),
			)
}

const resolveOrgPackage = Effect.fn('enablements.resolveOrgPackage')(
	function* (input: {
		db: D1Database
		request: RequestContext
		packageIdOrKodyId: string
	}): Effect.fn.Return<SavedPackageRecord, unknown> {
		const ref = input.packageIdOrKodyId.trim()
		if (!ref)
			return yield* Effect.fail(
				new McpCallerError('packageId or kodyId is required.'),
			)
		const savedPackage = yield* legacy('enablements.resolveSavedPackage', () =>
			resolveSavedPackage({
				db: input.db,
				userId: input.request.org.id,
				packageIdOrKodyId: ref,
			}),
		)
		if (!savedPackage) {
			return yield* Effect.fail(
				new McpCallerError(`Saved package "${ref}" was not found.`),
			)
		}
		return savedPackage
	},
)

type ResolvedTrigger = {
	instanceId: string
	triggerName: string
	/** A webhook already enabled by someone else: one enabler per endpoint. */
	webhookEnablers?: Array<EnablementRecord>
	/** A webhook URL with no signing secret whose manifest declares no HMAC scheme. */
	unsignedWebhookEndpointId?: string
}

const resolveDeclaredTrigger = Effect.fn('enablements.resolveDeclaredTrigger')(
	function* (input: {
		env: Env
		baseUrl: string
		savedPackage: SavedPackageRecord
		kind: EnablementTriggerKind
		name: string
		/** Webhook only: mint to approve. Omit → oldest URL under the name. */
		endpointId?: string | null
	}): Effect.fn.Return<ResolvedTrigger, unknown> {
		const { savedPackage } = input
		const name = input.name.trim()
		if (!name)
			return yield* Effect.fail(new McpCallerError('trigger name is required.'))
		const { manifest } = yield* legacy(
			'enablements.loadPackageManifestBySourceId',
			() =>
				loadPackageManifestBySourceId({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: savedPackage.userId,
					sourceId: savedPackage.sourceId,
				}),
		)
		const notDeclared = (where: string) =>
			new TriggerEnablementError(
				'trigger_unknown',
				`Package "${savedPackage.kodyId}" does not declare ${input.kind} "${name}" in package.json#kody.${where}.`,
			)
		switch (input.kind) {
			case 'cron': {
				if (!Object.hasOwn(manifest.kody.jobs ?? {}, name)) {
					return yield* Effect.fail(notDeclared('jobs'))
				}
				return {
					instanceId: buildPackageJobId(savedPackage.id, name),
					triggerName: name,
				}
			}
			case 'subscription': {
				const declared = listPackageSubscriptions(manifest).some(
					(subscription) => subscription.topic === name,
				)
				if (!declared) return yield* Effect.fail(notDeclared('subscriptions'))
				return { instanceId: savedPackage.id, triggerName: name }
			}
			case 'webhook': {
				const declared = listPackageWebhooks(manifest).find(
					(webhook) => webhook.name === name,
				)
				if (!declared) return yield* Effect.fail(notDeclared('webhooks'))
				const endpointId = input.endpointId
				const endpoint = endpointId
					? yield* legacy('enablements.getWebhookEndpointByIdForUser', () =>
							getWebhookEndpointByIdForUser({
								db: input.env.APP_DB,
								userId: savedPackage.userId,
								endpointId,
							}),
						)
					: yield* legacy('enablements.getWebhookEndpointByKey', () =>
							getWebhookEndpointByKey({
								db: input.env.APP_DB,
								userId: savedPackage.userId,
								packageId: savedPackage.id,
								webhookName: name,
							}),
						)
				if (
					!endpoint ||
					endpoint.packageId !== savedPackage.id ||
					endpoint.webhookName !== name
				) {
					return yield* Effect.fail(
						new TriggerEnablementError(
							'webhook_not_minted',
							`Webhook "${name}" has no URL yet. Mint one with webhookUrlMint, then approve it at the approval URL the mint returns.`,
						),
					)
				}
				return {
					instanceId: endpoint.id,
					triggerName: name,
					webhookEnablers: yield* listEnablementsForInstance({
						db: input.env.APP_DB,
						orgId: savedPackage.userId,
						triggerKind: 'webhook',
						instanceId: endpoint.id,
					}),
					...(!webhookHmacVerification(declared.verification) &&
					!endpoint.hmacSecretEncrypted
						? { unsignedWebhookEndpointId: endpoint.id }
						: {}),
				}
			}
			default: {
				const exhaustive: never = input.kind
				return yield* Effect.fail(
					new Error(`Unhandled trigger kind: ${String(exhaustive)}`),
				)
			}
		}
	},
)

export type DeclaredTrigger = {
	kind: EnablementTriggerKind
	name: string
	/** Job id, package id, or webhook endpoint id; null for an unminted webhook. */
	instanceId: string | null
	/** Webhook only: short label for this minted URL; null when unlabeled. */
	instanceLabel?: string | null
	/** Enablements of this instance that are not off, oldest first. */
	enablements: Array<EnablementRecord>
}

/** Every trigger the package declares, with each instance's live enablements. */
export const listDeclaredTriggers = Effect.fn(
	'enablements.listDeclaredTriggers',
)(function* (input: {
	env: Env
	baseUrl: string
	savedPackage: SavedPackageRecord
}): Effect.fn.Return<Array<DeclaredTrigger>, unknown> {
	const { savedPackage } = input
	const db = input.env.APP_DB
	const orgId = savedPackage.userId
	const { manifest } = yield* legacy(
		'enablements.loadPackageManifestBySourceId',
		() =>
			loadPackageManifestBySourceId({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: savedPackage.userId,
				sourceId: savedPackage.sourceId,
			}),
	)
	const declared: Array<Omit<DeclaredTrigger, 'enablements'>> = [
		...Object.keys(manifest.kody.jobs ?? {}).map((name) => ({
			kind: 'cron' as const,
			name,
			instanceId: buildPackageJobId(savedPackage.id, name),
		})),
		...listPackageSubscriptions(manifest).map((subscription) => ({
			kind: 'subscription' as const,
			name: subscription.topic,
			instanceId: savedPackage.id,
		})),
		...(yield* Effect.forEach(
			listPackageWebhooks(manifest),
			Effect.fn('enablements.listDeclaredWebhookEndpoints')(function* (
				webhook: ReturnType<typeof listPackageWebhooks>[number],
			) {
				// One DeclaredTrigger per minted URL so Approve and credential
				// mapping can target a specific endpoint. Unminted → one row.
				const endpoints = yield* legacy(
					'enablements.listWebhookEndpointsByName',
					() =>
						listWebhookEndpointsByName({
							db,
							userId: orgId,
							packageId: savedPackage.id,
							webhookName: webhook.name,
						}),
				)
				if (endpoints.length === 0) {
					return [
						{
							kind: 'webhook' as const,
							name: webhook.name,
							instanceId: null as string | null,
							instanceLabel: null as string | null,
						},
					]
				}
				return endpoints.map((endpoint) => ({
					kind: 'webhook' as const,
					name: webhook.name,
					instanceId: endpoint.id as string | null,
					instanceLabel: endpoint.instanceLabel,
				}))
			}),
			{ concurrency: 'unbounded' },
		)).flat(),
	]
	return yield* Effect.forEach(
		declared,
		Effect.fn('enablements.loadDeclaredTriggerEnablements')(function* (
			trigger: (typeof declared)[number],
		) {
			return {
				...trigger,
				enablements: trigger.instanceId
					? yield* listEnablementsForInstance({
							db,
							orgId,
							triggerKind: trigger.kind,
							instanceId: trigger.instanceId,
							...(trigger.kind === 'subscription'
								? { triggerName: trigger.name }
								: {}),
						})
					: [],
			}
		}),
		{ concurrency: 'unbounded' },
	)
})

export type NewTriggerEnablementPlan = {
	enablement: null
	kind: EnablementTriggerKind
	triggerName: string
	orgId: string
	instanceId: string
	enablementId: string
	/** Set for an inbound-email insert so a unique-index race can re-read it. */
	enablerUserId?: string
	senderKind?: EnablementSenderKind | null
	senderValue?: string | null
	/**
	 * Inserts the caller's enablement; run it with `runNewEnablementPlans`
	 * (a webhook insert writes nothing when another enabler got there first).
	 */
	statement: D1PreparedStatement
	/** Writes that land in the same batch, just before the insert. */
	prepareStatements: () => Effect.Effect<Array<D1PreparedStatement>, unknown>
}

/**
 * The email-sender insert lost to a row this same enabler already holds.
 * The batch rolled back. The caller plans again and writes against that row.
 */
export class EmailSenderInsertAdopted extends Error {
	constructor() {
		super('An email sender enablement already exists for this enabler.')
		this.name = 'EmailSenderInsertAdopted'
	}
}

export type TriggerEnablementPlan =
	| { enablement: EnablementRecord }
	| NewTriggerEnablementPlan

function webhookOtherEnablerError(triggerName: string) {
	return new TriggerEnablementError(
		'webhook_other_enabler',
		`Webhook "${triggerName}" was just turned on for another person. Each webhook URL runs as one enabler.`,
	)
}

/**
 * Runs new-enablement inserts in one batch, between `before` and `after`
 * (related writes such as credential mappings). A webhook insert that lost a
 * race with another enabler rolls the whole batch back; the caller gets
 * `webhook_other_enabler` when another live enablement holds the webhook.
 * An inbound-email sender insert that loses its unique index rolls back too:
 * `EmailSenderInsertAdopted` when the same enabler already holds the row,
 * `email_sender_conflict` when someone else does.
 */
export const runNewEnablementPlans = Effect.fn(
	'enablements.runNewEnablementPlans',
)(function* (input: {
	db: D1Database
	plans: ReadonlyArray<NewTriggerEnablementPlan>
	before?: ReadonlyArray<D1PreparedStatement>
	after?: ReadonlyArray<D1PreparedStatement>
}) {
	const { db, plans } = input
	const batch: Array<D1PreparedStatement> = [...(input.before ?? [])]
	for (const plan of plans) {
		batch.push(...(yield* plan.prepareStatements()), plan.statement)
		if (plan.kind === 'webhook') {
			batch.push(
				buildEnablementInsertedGuardStatement({ db, id: plan.enablementId }),
			)
		}
	}
	batch.push(...(input.after ?? []))
	if (batch.length === 0) return
	const written = yield* Effect.result(
		d1('enablements.writeEnablementPlansDb', () => db.batch(batch)).pipe(
			Effect.mapError(outboundCause),
		),
	)
	if (Result.isFailure(written)) {
		const error = written.failure
		const loser = yield* findWebhookRaceLoser(db, plans)
		if (loser)
			return yield* Effect.fail(webhookOtherEnablerError(loser.triggerName))
		if (isWebhookOneLiveConflict(error)) {
			const firstWebhook = plans.find((plan) => plan.kind === 'webhook')
			if (firstWebhook)
				return yield* Effect.fail(
					webhookOtherEnablerError(firstWebhook.triggerName),
				)
		}
		if (isEmailSenderOneLiveConflict(error)) {
			const race = yield* classifyEmailSenderRace(db, plans)
			if (race === 'adopt')
				return yield* Effect.fail(new EmailSenderInsertAdopted())
			if (race === 'conflict') {
				return yield* Effect.fail(
					new TriggerEnablementError(
						'email_sender_conflict',
						emailSenderEnablementConflictMessage,
					),
				)
			}
		}
		return yield* Effect.fail(error)
	}
})

/**
 * After a unique failure, the winner's row is committed and this batch is
 * not. Same enabler adopts that row; anyone else is a conflict.
 */
const classifyEmailSenderRace = Effect.fn(
	'enablements.classifyEmailSenderRace',
)(function* (
	db: D1Database,
	plans: ReadonlyArray<NewTriggerEnablementPlan>,
): Effect.fn.Return<'adopt' | 'conflict' | 'unrelated', unknown> {
	const emailPlans = plans.filter(
		(plan) =>
			plan.kind === 'subscription' &&
			isInboundEmailApprovalTopic(plan.triggerName) &&
			plan.senderKind &&
			plan.enablerUserId,
	)
	if (emailPlans.length === 0) return 'unrelated'
	let adopt = false
	for (const plan of emailPlans) {
		const senderKind = plan.senderKind
		const enablerUserId = plan.enablerUserId
		if (!senderKind || !enablerUserId) continue
		const sender = canonicalizeEnablementSender({
			senderKind,
			senderValue: plan.senderValue,
		})
		if (!sender.senderKind) continue
		const existing = yield* findLiveEmailSenderEnablement({
			db,
			orgId: plan.orgId,
			instanceId: plan.instanceId,
			triggerName: plan.triggerName,
			senderKind: sender.senderKind,
			senderValue: sender.senderValue,
		})
		if (!existing) continue
		const same =
			String(existing.enablerUserId) === enablerUserId &&
			existing.senderKind === sender.senderKind &&
			(existing.senderValue ?? '') === (sender.senderValue ?? '')
		if (!same) return 'conflict'
		adopt = true
	}
	// No live winner found yet (replication lag / transient read): rethrow the
	// original unique failure instead of blaming another enabler.
	return adopt ? 'adopt' : 'unrelated'
})

const findWebhookRaceLoser = Effect.fn('enablements.findWebhookRaceLoser')(
	function* (db: D1Database, plans: ReadonlyArray<NewTriggerEnablementPlan>) {
		for (const plan of plans) {
			if (plan.kind !== 'webhook') continue
			const live = yield* listEnablementsForInstance({
				db,
				orgId: plan.orgId,
				triggerKind: 'webhook',
				instanceId: plan.instanceId,
			})
			if (live.length > 0) return plan
		}
		return null
	},
)

/**
 * What turning a declared trigger on for the caller takes, without writing
 * the enablement: the caller's existing enablement (or the webhook's), or an
 * insert to batch with related writes. The caller has already been
 * authorized for `package:execute` on `savedPackage`.
 */
function emailApprovalRequiredMessage(input: {
	baseUrl: string
	orgSlug: string | null
	kodyId: string
	topic: string
}) {
	const topic = input.topic.trim()
	const href = input.orgSlug
		? new URL(
				buildCredentialApprovalHref({
					username: input.orgSlug,
					kodyId: input.kodyId,
					changes: [],
					enable: [{ kind: 'subscription', name: topic }],
				}),
				input.baseUrl,
			).toString()
		: null
	return `Subscription "${topic}" runs only for a sender you approve. Approve it${
		href ? ` at ${href}` : ` from package "${input.kodyId}"`
	} with sender_kind and sender_value (member, address, domain, or any_authenticated). enablementEnable cannot turn it on.`
}

function senderMatches(
	row: EnablementRecord,
	sender: CredentialProposalSender,
) {
	const canonical = canonicalizeEnablementSender({
		senderKind: sender.kind,
		senderValue: sender.value,
	})
	return (
		row.senderKind === canonical.senderKind &&
		(row.senderValue ?? null) === (canonical.senderValue ?? null)
	)
}

function findCallerEnablement(
	rows: ReadonlyArray<EnablementRecord>,
	sender: CredentialProposalSender | null,
) {
	if (!sender) return rows[0]
	return rows.find((row) => senderMatches(row, sender))
}

export const planTriggerEnablementForCaller = Effect.fn(
	'enablements.planTriggerEnablementForCaller',
)(function* (input: {
	env: Env
	baseUrl: string
	request: RequestContext
	savedPackage: SavedPackageRecord
	kind: EnablementTriggerKind
	name: string
	now?: string
	/** Required when turning on an inbound-email subscription. */
	sender?: CredentialProposalSender | null
	/**
	 * Insert another enablement even when the caller already holds one.
	 * Cron and non-email subscriptions only; webhooks stay one live row per
	 * URL, and inbound email keeps its sender-scoped Approve path.
	 */
	createInstance?: boolean
	/** Webhook only: mint to approve. Omit → oldest URL under the name. */
	endpointId?: string | null
}): Effect.fn.Return<TriggerEnablementPlan, unknown> {
	const actor = yield* requireActor(input.request)
	const { savedPackage } = input
	const trigger = yield* resolveDeclaredTrigger({
		env: input.env,
		baseUrl: input.baseUrl,
		savedPackage,
		kind: input.kind,
		name: input.name,
		endpointId: input.endpointId,
	})
	const db = input.env.APP_DB
	const orgId = savedPackage.userId
	const [webhookEnabler] = trigger.webhookEnablers ?? []
	if (
		webhookEnabler &&
		String(webhookEnabler.enablerUserId) !== String(actor.userId)
	) {
		return yield* Effect.fail(
			new TriggerEnablementError(
				'webhook_other_enabler',
				`Webhook "${trigger.triggerName}" is already on for another person. Each webhook URL runs as one enabler.`,
			),
		)
	}
	// Keeps every enabled URL holding a signing secret, so requiring
	// X-Kody-Signature later would not need a re-mint. Ingress does not check it.
	const prepareStatements = Effect.fn('enablements.prepareWebhookHmac')(
		function* () {
			const endpointId = trigger.unsignedWebhookEndpointId
			if (!endpointId) return []
			const { encrypted } = yield* legacy(
				'enablements.mintPackageOwnedWebhookHmacCiphertext',
				() =>
					mintPackageOwnedWebhookHmacCiphertext({
						env: input.env,
						userId: orgId,
						endpointId,
					}),
			)
			return [
				buildSetWebhookEndpointHmacSecretStatement({
					db,
					userId: orgId,
					endpointId,
					hmacSecretEncrypted: encrypted,
				}),
			]
		},
	)
	if (webhookEnabler) {
		const statements = yield* prepareStatements()
		if (statements.length > 0)
			yield* d1('enablements.writeWebhookHmacDb', () =>
				db.batch(statements),
			).pipe(Effect.mapError(outboundCause))
		return { enablement: webhookEnabler }
	}
	const email =
		input.kind === 'subscription' &&
		isInboundEmailApprovalTopic(trigger.triggerName)
	let storedSender: CredentialProposalSender | null = null
	if (email) {
		if (!input.sender) {
			return yield* Effect.fail(
				new TriggerEnablementError(
					'email_approval_required',
					emailApprovalRequiredMessage({
						baseUrl: input.baseUrl,
						orgSlug: input.request.org.slug,
						kodyId: savedPackage.kodyId,
						topic: trigger.triggerName,
					}),
				),
			)
		}
		const canonical = canonicalizeEnablementSender({
			senderKind: input.sender.kind,
			senderValue: input.sender.value,
		})
		if (!isCompleteEnablementSender(canonical) || !canonical.senderKind) {
			return yield* Effect.fail(
				new TriggerEnablementError(
					'email_approval_required',
					emailApprovalRequiredMessage({
						baseUrl: input.baseUrl,
						orgSlug: input.request.org.slug,
						kodyId: savedPackage.kodyId,
						topic: trigger.triggerName,
					}),
				),
			)
		}
		storedSender = {
			kind: canonical.senderKind,
			value: canonical.senderValue,
		}
	}
	const ownRows = (yield* listEnablementsForInstance({
		db,
		orgId,
		triggerKind: input.kind,
		instanceId: trigger.instanceId,
		...(input.kind === 'subscription'
			? { triggerName: trigger.triggerName }
			: {}),
	})).filter((row) => String(row.enablerUserId) === String(actor.userId))
	const createInstance = Boolean(input.createInstance)
	if (createInstance) {
		if (input.kind === 'webhook') {
			return yield* Effect.fail(
				new TriggerEnablementError(
					'webhook_other_enabler',
					`Webhook "${trigger.triggerName}" already has a URL. Each webhook URL runs as one enablement; mint another URL for another instance.`,
				),
			)
		}
		if (
			input.kind === 'subscription' &&
			isInboundEmailApprovalTopic(trigger.triggerName)
		) {
			return yield* Effect.fail(
				new TriggerEnablementError(
					'email_approval_required',
					emailApprovalRequiredMessage({
						baseUrl: input.baseUrl,
						orgSlug: input.request.org.slug,
						kodyId: savedPackage.kodyId,
						topic: trigger.triggerName,
					}),
				),
			)
		}
	}
	const ownExisting = createInstance
		? undefined
		: findCallerEnablement(ownRows, storedSender)
	if (ownExisting) {
		// The caller's credential already passed the chain check above, so a
		// profile-paused enablement turns on again acting as this credential.
		if (
			ownExisting.pause?.reason === 'profile_inactive' &&
			(yield* rebindProfilePausedEnablement({
				db,
				orgId,
				id: ownExisting.id,
				enablerScopes: input.request.credential.scopes,
				enablerProfileId: input.request.credential.profileId ?? null,
				now: input.now,
			}))
		) {
			const rebound = yield* getEnablementById({
				db,
				orgId,
				id: ownExisting.id,
			})
			return { enablement: rebound ?? ownExisting }
		}
		return { enablement: ownExisting }
	}
	const buildInsert =
		input.kind === 'webhook'
			? buildInsertWebhookEnablementStatement
			: buildInsertEnablementStatement
	const { id, statement } = buildInsert({
		db,
		enablement: {
			orgId,
			packageId: savedPackage.id,
			triggerKind: input.kind,
			triggerName: trigger.triggerName,
			instanceId: trigger.instanceId,
			enablerUserId: actor.userId,
			enablerScopes: input.request.credential.scopes,
			enablerProfileId: input.request.credential.profileId ?? null,
			origin: 'enabled',
			senderKind: storedSender?.kind ?? null,
			senderValue: storedSender?.value ?? null,
		},
		now: input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString(),
	})
	return {
		enablement: null,
		kind: input.kind,
		triggerName: trigger.triggerName,
		orgId,
		instanceId: trigger.instanceId,
		enablementId: id,
		enablerUserId: String(actor.userId),
		senderKind: storedSender?.kind ?? null,
		senderValue: storedSender?.value ?? null,
		statement,
		prepareStatements,
	}
})

/**
 * Turn a declared trigger on for the caller. The caller needs
 * `package:execute` on the package, and every run then acts as them. A
 * webhook's first turn-on is refused here: a person approves it (credential
 * approval), which also reviews what it will use. Inbound email is refused
 * here too: it runs only for a sender on that same approval page.
 */
export const enableTriggerForCaller = Effect.fn(
	'enablements.enableTriggerForCaller',
)(function* (input: {
	env: Env
	baseUrl: string
	request: RequestContext
	packageIdOrKodyId: string
	kind: EnablementTriggerKind
	name: string
}): Effect.fn.Return<EnablementRecord, unknown> {
	return (yield* enableTriggerWithJobForCaller(input)).enablement
})

/**
 * What turning a cron enablement on did to its job. `left_off` means the job
 * row is still off because the caller lacks `job:write`; `message` says why
 * and how to get it.
 */
export type EnablementJobOutcome = {
	jobId: string
	state: 'armed' | 'already_on' | 'left_off' | 'expired' | 'missing'
	missingPermission: 'job:write' | null
	message: string | null
}

export function jobLeftOffMessage(jobName: string | null) {
	const job = jobName ? `job "${jobName}"` : 'job'
	return `The enablement is on, but its ${job} is still off, so it will not run yet. Turning a job on needs job:write (what jobUpdate needs), and you do not hold it in this org. Ask an Owner to grant you job:write (accessGrant on the org), or to turn the job on with jobUpdate.`
}

function toEnablementJobOutcome(input: {
	jobId: string
	jobName: string | null
	result: ArmJobForEnablementResult | 'left_off'
}): EnablementJobOutcome {
	if (input.result === 'left_off') {
		return {
			jobId: input.jobId,
			state: 'left_off',
			missingPermission: 'job:write',
			message: jobLeftOffMessage(input.jobName),
		}
	}
	return {
		jobId: input.jobId,
		state: input.result,
		missingPermission: null,
		message:
			input.result === 'expired'
				? 'The enablement is on, but its job passed its expiry time and stays off. Change or clear expiresAt with jobUpdate to run it again.'
				: input.result === 'missing'
					? 'The enablement is on, but its job was not found.'
					: null,
	}
}

/**
 * {@link enableTriggerForCaller} plus what happened to a cron enablement's job,
 * so a caller without `job:write` learns the job stayed off and why.
 */
export const enableTriggerWithJobForCaller = Effect.fn(
	'enablements.enableTriggerWithJobForCaller',
)(function* (input: {
	env: Env
	baseUrl: string
	request: RequestContext
	packageIdOrKodyId: string
	kind: EnablementTriggerKind
	name: string
	/** Set when a package run turns the trigger on. */
	cause?: OrgAuditCause | null
}): Effect.fn.Return<
	{
		enablement: EnablementRecord
		job: EnablementJobOutcome | null
	},
	unknown
> {
	yield* requireActor(input.request)
	const savedPackage = yield* resolveOrgPackage({
		db: input.env.APP_DB,
		request: input.request,
		packageIdOrKodyId: input.packageIdOrKodyId,
	})
	yield* legacy('enablements.authorize', () =>
		authorize(
			{ env: input.env, request: input.request },
			'package:execute',
			packageResource({
				id: savedPackage.id,
				userId: savedPackage.userId,
				label: savedPackage.kodyId,
			}),
		),
	)
	const topic = input.name.trim()
	if (input.kind === 'subscription' && isInboundEmailApprovalTopic(topic)) {
		return yield* Effect.fail(
			new TriggerEnablementError(
				'email_approval_required',
				emailApprovalRequiredMessage({
					baseUrl: input.baseUrl,
					orgSlug: input.request.org.slug,
					kodyId: savedPackage.kodyId,
					topic,
				}),
			),
		)
	}
	const plan = yield* planTriggerEnablementForCaller({
		env: input.env,
		baseUrl: input.baseUrl,
		request: input.request,
		savedPackage,
		kind: input.kind,
		name: input.name,
	})
	if (plan.enablement) {
		const job = yield* armCronJobWithOutcome({
			env: input.env,
			request: input.request,
			enablement: plan.enablement,
			cause: input.cause ?? null,
		})
		return { enablement: plan.enablement, job }
	}
	if (input.kind === 'webhook') {
		const approvalUrl = buildWebhookApprovalUrl({
			baseUrl: input.baseUrl,
			orgSlug: input.request.org.slug,
			packageKodyId: savedPackage.kodyId,
			webhookName: input.name.trim(),
		})
		return yield* Effect.fail(
			new TriggerEnablementError(
				'webhook_approval_required',
				`Webhook "${input.name.trim()}" is not approved yet. A webhook's first turn-on needs a person to Approve it${
					approvalUrl
						? ` at ${approvalUrl}`
						: ` from package "${savedPackage.kodyId}"'s Credentials page`
				}; enablementEnable cannot do it.`,
			),
		)
	}
	const toggle = planEnablementToggle({
		env: input.env,
		request: input.request,
		enablement: {
			id: plan.enablementId,
			orgId: plan.orgId,
			triggerKind: plan.kind,
			triggerName: plan.triggerName,
			instanceId: plan.instanceId,
		},
		from: 'off',
		to: 'on',
		cause: input.cause ?? null,
	})
	yield* runNewEnablementPlans({
		db: input.env.APP_DB,
		plans: [plan],
		after: plannedEnablementToggleStatements(toggle),
	})
	yield* legacy('enablements.deliverPlannedEnablementToggle', () =>
		deliverPlannedEnablementToggle(toggle),
	)
	const created = yield* getEnablementById({
		db: input.env.APP_DB,
		orgId: savedPackage.userId,
		id: plan.enablementId,
	})
	if (!created)
		return yield* Effect.fail(new Error('Unable to read the new enablement.'))
	const job = yield* armCronJobWithOutcome({
		env: input.env,
		request: input.request,
		enablement: created,
		cause: input.cause ?? null,
	})
	return { enablement: created, job }
})

const armCronJobWithOutcome = Effect.fn('enablements.armCronJobWithOutcome')(
	function* (input: {
		env: Env
		request: RequestContext
		enablement: EnablementRecord
		cause?: OrgAuditCause | null
	}): Effect.fn.Return<EnablementJobOutcome | null, unknown> {
		const result = yield* armCronJobForCallerEnablement(input)
		if (result === 'not_applicable') return null
		const jobId = input.enablement.instanceId
		const row = yield* legacy(
			'enablements.jobsData(input.env).getJobById',
			() =>
				jobsData(input.env).getJobById({
					userId: input.enablement.orgId,
					jobId,
				}),
		)
		if (result === 'not_permitted') {
			// The job:write gate stays. Only explain it when the job is actually off.
			if (!row)
				return toEnablementJobOutcome({
					jobId,
					jobName: null,
					result: 'missing',
				})
			return toEnablementJobOutcome({
				jobId,
				jobName: row.record.name,
				result: row.record.enabled ? 'already_on' : 'left_off',
			})
		}
		return toEnablementJobOutcome({
			jobId,
			jobName: row?.record.name ?? null,
			result,
		})
	},
)

/**
 * A scheduled tick runs only when the job row is enabled and an enablement is
 * on. Turning a cron enablement on must not leave its job row off (with a
 * stale `next_run_at`), so when the caller may also write jobs (`job:write`,
 * what `jobUpdate` needs) the job is turned on and rescheduled from now.
 * Without `job:write` the job keeps the state its writers chose.
 */
export const armCronJobForCallerEnablement = Effect.fn(
	'enablements.armCronJobForCallerEnablement',
)(function* (input: {
	env: Env
	request: RequestContext
	enablement: EnablementRecord
	/** Set when a package run turned the enablement on. */
	cause?: OrgAuditCause | null
}): Effect.fn.Return<
	ArmJobForEnablementResult | 'not_permitted' | 'not_applicable',
	unknown
> {
	const { enablement } = input
	if (enablement.triggerKind !== 'cron' || enablement.state !== 'on') {
		return 'not_applicable'
	}
	const access = yield* legacy('enablements.computeEffectivePermissions', () =>
		computeEffectivePermissions({
			env: input.env,
			request: input.request,
		}),
	)
	if (!checkPermission(access, 'job:write').allowed) return 'not_permitted'
	return yield* legacy('enablements.armJobForEnablement', () =>
		armJobForEnablement({
			env: input.env,
			orgId: enablement.orgId,
			jobId: enablement.instanceId,
			actor: toggleActorFromRequest(input.request),
			enablementId: enablement.id,
			cause: input.cause ?? null,
		}),
	)
})

/** {@link armCronJobForCallerEnablement} for enablements written by id. */
export const armCronJobsForCallerEnablementIds = Effect.fn(
	'enablements.armCronJobsForCallerEnablementIds',
)(function* (input: {
	env: Env
	request: RequestContext
	orgId: OwnerId
	enablementIds: ReadonlyArray<string>
}) {
	// One failure must not skip the rest; rethrow the first after the loop.
	const errors: Array<unknown> = []
	for (const id of new Set(input.enablementIds)) {
		const result = yield* Effect.result(
			Effect.gen(function* () {
				const enablement = yield* getEnablementById({
					db: input.env.APP_DB,
					orgId: input.orgId,
					id,
				})
				if (!enablement) return
				yield* armCronJobForCallerEnablement({
					env: input.env,
					request: input.request,
					enablement,
				})
			}),
		)
		if (Result.isFailure(result)) errors.push(result.failure)
	}
	if (errors.length > 0) return yield* Effect.fail(errors[0])
})

/** Turn an enablement off for good. Only its enabler or an Owner may. */
export const disableEnablementForCaller = Effect.fn(
	'enablements.disableEnablementForCaller',
)(function* (input: {
	env: Env
	request: RequestContext
	enablementId: string
	/** Why it was turned off, recorded in the org audit log. */
	reason?: string | null
	/** Set when a package run turns the trigger off. */
	cause?: OrgAuditCause | null
}): Effect.fn.Return<EnablementRecord, unknown> {
	const actor = yield* requireActor(input.request)
	const db = input.env.APP_DB
	const orgId = input.request.org.id
	const enablement = yield* getEnablementById({
		db,
		orgId,
		id: input.enablementId,
	})
	const notFound = new McpCallerError(
		`Enablement "${input.enablementId}" was not found.`,
	)
	if (!enablement) return yield* Effect.fail(notFound)
	if (String(enablement.enablerUserId) !== String(actor.userId)) {
		const access = yield* legacy(
			'enablements.computeEffectivePermissions',
			() =>
				computeEffectivePermissions({
					env: input.env,
					request: input.request,
				}),
		)
		// Someone else's enablement is invisible to non-Owners.
		if (!hasOwnerAuthority(access)) return yield* Effect.fail(notFound)
	}
	const toggle = planEnablementToggle({
		env: input.env,
		request: input.request,
		enablement,
		from: enablement.state,
		to: 'off',
		reason: input.reason,
		cause: input.cause ?? null,
	})
	// The audit row commits with the turn-off and only when it changed a row.
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* d1('enablements.writeDisableWithAuditDb', () =>
		db.batch([
			buildDisableEnablementStatement({ db, orgId, id: enablement.id, now }),
			...plannedEnablementToggleStatements(toggle, { onlyIfChanged: true }),
		]),
	).pipe(Effect.mapError(outboundCause))
	yield* legacy('enablements.deliverPlannedEnablementToggle', () =>
		deliverPlannedEnablementToggle(toggle),
	)
	const updated = yield* getEnablementById({ db, orgId, id: enablement.id })
	if (!updated) return yield* Effect.fail(notFound)
	return updated
})

/** True for the personal-org email catch-all a person can still narrow. */
export function isNarrowableEmailCatchAll(
	enablement: Pick<
		EnablementRecord,
		'origin' | 'senderKind' | 'state' | 'triggerKind' | 'triggerName'
	>,
) {
	return (
		enablement.origin === 'migrated' &&
		enablement.senderKind === 'any_authenticated' &&
		enablement.state !== 'off' &&
		enablement.triggerKind === 'subscription' &&
		isInboundEmailApprovalTopic(enablement.triggerName)
	)
}

/**
 * Limit the caller's carried-over `any_authenticated` email rule to one
 * sender. It only removes senders the rule already ran for, so it needs no
 * new approval. When the caller already holds a live rule for that sender,
 * the catch-all is turned off instead: one live rule runs for a sender.
 */
export const narrowEmailCatchAllForCaller = Effect.fn(
	'enablements.narrowEmailCatchAllForCaller',
)(function* (input: {
	env: Env
	request: RequestContext
	enablementId: string
	sender: NarrowedEmailSender
}): Effect.fn.Return<EnablementRecord, unknown> {
	const actor = yield* requireActor(input.request)
	const db = input.env.APP_DB
	const orgId = input.request.org.id
	const enablement = yield* getEnablementById({
		db,
		orgId,
		id: input.enablementId,
	})
	const notFound = new TriggerEnablementError(
		'trigger_unknown',
		`Enablement "${input.enablementId}" was not found.`,
	)
	if (!enablement) return yield* Effect.fail(notFound)
	if (String(enablement.enablerUserId) !== String(actor.userId))
		return yield* Effect.fail(notFound)
	const notNarrowable = new TriggerEnablementError(
		'trigger_unknown',
		'Only an email rule that runs for any authenticated sender can be limited to one sender.',
	)
	if (!isNarrowableEmailCatchAll(enablement))
		return yield* Effect.fail(notNarrowable)
	const sender = canonicalizeEnablementSender({
		senderKind: input.sender.kind,
		senderValue: input.sender.value,
	})
	if (
		!sender.senderKind ||
		sender.senderKind === 'any_authenticated' ||
		!sender.senderValue
	) {
		return yield* Effect.fail(
			new TriggerEnablementError(
				'trigger_unknown',
				'That sender is not a valid address, domain, or member.',
			),
		)
	}
	const existing = yield* findLiveEmailSenderEnablement({
		db,
		orgId,
		instanceId: enablement.instanceId,
		triggerName: enablement.triggerName,
		senderKind: sender.senderKind,
		senderValue: sender.senderValue,
	})
	const conflict = new TriggerEnablementError(
		'email_sender_conflict',
		emailSenderEnablementConflictMessage,
	)
	if (existing) {
		if (String(existing.enablerUserId) !== String(actor.userId))
			return yield* Effect.fail(conflict)
		return yield* disableEnablementForCaller({
			env: input.env,
			request: input.request,
			enablementId: enablement.id,
			reason: 'Limited to a sender that already has its own rule.',
		})
	}
	const narrowed = yield* narrowMigratedEmailCatchAll({
		db,
		orgId,
		id: enablement.id,
		senderKind: sender.senderKind,
		senderValue: sender.senderValue,
	}).pipe(
		Effect.mapError((error) =>
			isEmailSenderOneLiveConflict(error) ? conflict : error,
		),
	)
	if (!narrowed) return yield* Effect.fail(notNarrowable)
	const updated = yield* getEnablementById({ db, orgId, id: enablement.id })
	if (!updated) return yield* Effect.fail(notFound)
	return updated
})

/** The caller's enablements; an Owner may list the whole org's. */
export const listEnablementsForCaller = Effect.fn(
	'enablements.listEnablementsForCaller',
)(function* (input: {
	env: Env
	request: RequestContext
	scope: 'mine' | 'org'
	includeOff: boolean
}): Effect.fn.Return<Array<EnablementRecord>, unknown> {
	const actor = yield* requireActor(input.request)
	if (input.scope === 'org') {
		const access = yield* legacy(
			'enablements.computeEffectivePermissions',
			() =>
				computeEffectivePermissions({
					env: input.env,
					request: input.request,
				}),
		)
		if (!hasOwnerAuthority(access)) {
			return yield* Effect.fail(
				new McpCallerError(
					'Only an Owner or Admin can list every enablement in the org.',
				),
			)
		}
	}
	return yield* listEnablementsForOrg({
		db: input.env.APP_DB,
		orgId: input.request.org.id,
		enablerUserId: input.scope === 'mine' ? actor.userId : undefined,
		includeOff: input.includeOff,
	})
})
