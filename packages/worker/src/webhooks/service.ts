import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	credentialPlacementRefusedCode,
	readCredentialPlacementRefusalFromInvocationBody,
} from '#worker/credentials/placement-refusal.ts'
import {
	decryptWebhookUrlSecret,
	encryptWebhookUrlSecret,
	userWebhookUrlSecretContext,
} from '#mcp/secrets/crypto.ts'
import {
	authorize,
	authorizePackageWrite,
	checkPermission,
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { getUniqueConstraintField } from '#worker/database-errors.ts'
import { listEnablementsForInstance } from '#worker/enablements/repo.ts'
import {
	resolvePublicHandleForOwner,
	resolvePublicUsername,
} from '#worker/identity/user-lookup.ts'
import {
	listPackageWebhooks,
	type PackageWebhookManifestEntry,
	webhookHmacVerification,
} from '#worker/package-registry/manifest.ts'
import { resolveSavedPackage } from '#worker/package-invocations/module-artifacts.ts'
import { listSavedPackagesByUserId } from '#worker/package-registry/repo.ts'
import { loadPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import {
	dispatchWebhookUrlApply,
	type WebhookUrlApplyDestination,
	type WebhookUrlApplyResult,
} from './apply.ts'
import {
	generateWebhookUrlSecret,
	hashWebhookUrlSecret,
	webhookUrlSecretMatches,
} from './crypto.ts'
import { WebhookEndpointIdRaceError } from './errors.ts'
import {
	formatWebhookUrlHandle,
	parseWebhookUrlHandle,
	webhookUrlHostFromOrigin,
} from './handle.ts'
import { buildWebhookApprovalUrl } from './approval.ts'
import { buildWebhookEndpointUrl } from './public-url.ts'
import { attestedPackageStamp } from '#worker/credentials/package-stamp.ts'
import { resolveCredential } from '#worker/credentials/resolve-credential.ts'
import {
	deleteWebhookEndpoint,
	getWebhookEndpointByIdForUser,
	getWebhookEndpointByKey,
	listWebhookEndpointsForUser,
	setWebhookEndpointHmacVerificationState,
	upsertWebhookEndpointSecret,
} from './repo.ts'
import { encryptWebhookVerificationSnapshot } from './hmac-rotation.ts'
import {
	defaultWebhookVerification,
	resolveHmacCiphertextForMint,
} from './signing-secret.ts'
import {
	isWebhookPreviousUrlLive,
	webhookIdempotencyKeyHeader,
	webhookMaxPayloadBytes,
	type WebhookEndpointRecord,
} from './types.ts'

import { utf8ByteLength } from '@kody-internal/shared/backup-restore-safety.ts'
import { readPreExecutionPackageInvocationInfrastructureCode } from '#worker/package-invocations/infrastructure-codes.ts'
import {
	dispatchWebhookInvocation,
	readWebhookInvocationResult,
	recordWebhookDelivery,
	type WebhookInvocationDispatch,
} from './delivery.ts'
import { collectSafeWebhookHeaders } from './headers.ts'
import {
	buildWebhookExportParams,
	resolveWebhookParamsModeFirstArg,
} from './params.ts'
import {
	buildFreshSyntheticWebhookIdempotencyKey,
	buildWebhookInputModeMismatchMessage,
	buildWebhookNotMintedMessage,
	stripUntrustedWebhookSyntheticFields,
} from './synthetic.ts'

export type ListedWebhook = {
	packageId: string
	packageKodyId: string
	packageName: string
	name: string
	exportName: string
	description: string | null
	responseMode: 'ack' | 'sync'
	inputMode: 'request' | 'params'
	rateLimitPerMinute: number
	verification: PackageWebhookManifestEntry['verification']
	replay: PackageWebhookManifestEntry['replay']
	challenge: PackageWebhookManifestEntry['challenge']
	minted: boolean
	/** Endpoint id when minted; null when this row is the unminted declaration. */
	endpointId: string | null
	/** User-set label when several URLs share this declared name. */
	instanceLabel: string | null
	handle: string | null
	urlHost: string | null
	/**
	 * True once a person has approved the webhook: it has a live enablement.
	 * Minting alone leaves this false; an off webhook answers 404.
	 */
	approved: boolean
	/** Where to approve it; null when not minted or already approved. */
	approvalUrl: string | null
	/**
	 * False for mints that predate encrypted secret storage: the hash alone
	 * cannot rebuild the URL, so apply / reveal need a rotate first.
	 */
	urlRecoverable: boolean
	createdAt: string | null
	rotatedAt: string | null
	/** ISO timestamp while the previous URL still accepts deliveries. */
	previousUrlActiveUntil: string | null
}

/**
 * A minted URL whose webhook name is not in the package's current manifest.
 * It cannot run, and only webhookEndpointDelete removes it.
 */
export type OrphanedWebhookEndpoint = {
	packageId: string
	packageKodyId: string
	packageName: string
	name: string
	endpointId: string
	instanceLabel: string | null
	handle: string
	approved: boolean
	createdAt: string
}

export type MintedWebhookHandle = {
	packageId: string
	packageKodyId: string
	name: string
	endpointId: string
	instanceLabel: string | null
	handle: string
	urlHost: string
	createdAt: string
	rotatedAt: string
	previousUrlActiveUntil: string | null
	/**
	 * Where a person approves the webhook so it runs; null once it has a
	 * live enablement. Minting never turns a webhook on.
	 */
	approvalUrl: string | null
}

export type {
	WebhookUrlApplyDestination,
	WebhookUrlApplyHttpDestination,
	WebhookUrlApplyResult,
} from './apply.ts'

/**
 * Public handle for a minted URL's `/@handle` segment: the namespace that
 * owns the package (a team org's slug, not the acting person's username),
 * verified to route back to that owner at ingress.
 */
const resolveWebhookUrlOwnerHandle = Effect.fn(
	'webhooks.service.resolveWebhookUrlOwnerHandle',
)(function* (input: {
	db: D1Database
	ownerId: OwnerId
	email?: string | null
	username?: string | null
}) {
	const preferredHandle = yield* legacy('identity.resolvePublicUsername', () =>
		resolvePublicUsername({
			db: input.db,
			username: input.username,
			email: input.email,
		}),
	)
	const handle = yield* legacy('identity.resolvePublicHandleForOwner', () =>
		resolvePublicHandleForOwner({
			db: input.db,
			ownerId: input.ownerId,
			preferredHandle,
		}),
	)
	if (!handle) {
		return yield* Effect.fail(
			new Error(
				'A public handle for the package owner is required to mint webhook endpoint URLs.',
			),
		)
	}
	return handle
})

const authorizeWebhookPackageWrite = Effect.fn(
	'webhooks.service.authorizeWebhookPackageWrite',
)(function* (input: {
	env: Env
	request: RequestContext
	savedPackage: SavedPackageRecord
}) {
	yield* legacy('authorization.authorizePackageWrite', () =>
		authorizePackageWrite(
			{ env: input.env, request: input.request },
			{
				id: input.savedPackage.id,
				userId: input.savedPackage.userId,
				label: input.savedPackage.name,
			},
		),
	)
})

const resolveOwnedPackage = Effect.fn('webhooks.service.resolveOwnedPackage')(
	function* (input: {
		db: D1Database
		userId: OwnerId
		packageId?: string
		kodyId?: string
	}): Effect.fn.Return<SavedPackageRecord, unknown> {
		const packageIdOrKodyId = (input.packageId ?? input.kodyId ?? '').trim()
		if (!packageIdOrKodyId) {
			return yield* Effect.fail(
				new McpCallerError('packageId or kodyId is required.'),
			)
		}
		const savedPackage = yield* legacy(
			'package-invocations.resolveSavedPackage',
			() =>
				resolveSavedPackage({
					db: input.db,
					userId: input.userId,
					packageIdOrKodyId,
				}),
		)
		if (!savedPackage) {
			return yield* Effect.fail(
				new McpCallerError(
					`Saved package "${packageIdOrKodyId}" was not found for this user.`,
				),
			)
		}
		return savedPackage
	},
)

const loadDeclaredWebhook = Effect.fn('webhooks.service.loadDeclaredWebhook')(
	function* (input: {
		env: Env
		baseUrl: string
		userId: OwnerId
		savedPackage: SavedPackageRecord
		webhookName: string
	}): Effect.fn.Return<PackageWebhookManifestEntry, unknown> {
		const loaded = yield* legacy(
			'package-registry.loadPackageManifestBySourceId',
			() =>
				loadPackageManifestBySourceId({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.userId,
					sourceId: input.savedPackage.sourceId,
				}),
		)
		const declared = listPackageWebhooks(loaded.manifest).find(
			(webhook) => webhook.name === input.webhookName,
		)
		if (!declared) {
			return yield* Effect.fail(
				new McpCallerError(
					`Package "${input.savedPackage.kodyId}" does not declare webhook "${input.webhookName}".`,
				),
			)
		}
		return declared
	},
)

/** Declared webhooks on the owner's packages that the caller may read. */
export const listWebhooksForUser = Effect.fn(
	'webhooks.service.listWebhooksForUser',
)(function* (input: {
	env: Env
	request: RequestContext
	baseUrl: string
	userId: OwnerId
	packageId?: string
	kodyId?: string
}): Effect.fn.Return<
	{
		webhooks: Array<ListedWebhook>
		orphanedEndpoints: Array<OrphanedWebhookEndpoint>
	},
	unknown
> {
	const access = yield* legacy(
		'authorization.computeEffectivePermissions',
		() =>
			computeEffectivePermissions({
				env: input.env,
				request: input.request,
			}),
	)
	const packages = (yield* legacy(
		'package-registry.listSavedPackagesByUserId',
		() =>
			listSavedPackagesByUserId(input.env.APP_DB, {
				userId: input.userId,
			}),
	)).filter(
		(entry) =>
			checkPermission(access, 'package:read', packageResource(entry)).allowed,
	)
	const packageFilter = (input.packageId ?? input.kodyId ?? '').trim()
	const filteredPackages = packageFilter
		? packages.filter(
				(entry) => entry.id === packageFilter || entry.kodyId === packageFilter,
			)
		: packages

	const mintedByPackageName = new Map<string, Array<WebhookEndpointRecord>>()
	for (const mint of yield* listWebhookEndpointsForUser({
		db: input.env.APP_DB,
		userId: input.userId,
	})) {
		const key = `${mint.packageId}:${mint.webhookName}`
		const rows = mintedByPackageName.get(key) ?? []
		rows.push(mint)
		mintedByPackageName.set(key, rows)
	}
	for (const rows of mintedByPackageName.values()) {
		rows.sort(
			(left, right) =>
				left.createdAt.localeCompare(right.createdAt) ||
				left.id.localeCompare(right.id),
		)
	}

	const manifests = yield* Effect.forEach(
		filteredPackages,
		(savedPackage) =>
			legacy('package-registry.loadPackageManifestBySourceId', () =>
				loadPackageManifestBySourceId({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.userId,
					sourceId: savedPackage.sourceId,
				}),
			).pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						console.warn('Failed to load package manifest for webhooks', {
							packageId: savedPackage.id,
							sourceId: savedPackage.sourceId,
							error,
						})
						return null
					}),
				),
			),
		{ concurrency: 'unbounded' },
	)

	const allMints = [...mintedByPackageName.values()].flat()
	const approvedEndpointIds = new Set<string>()
	yield* Effect.forEach(
		allMints,
		(mint) =>
			legacy('enablements.listEnablementsForInstance', () =>
				listEnablementsForInstance({
					db: input.env.APP_DB,
					orgId: mint.userId,
					triggerKind: 'webhook',
					instanceId: mint.id,
				}),
			).pipe(
				Effect.tap((enablements) =>
					Effect.sync(() => {
						if (enablements.length > 0) approvedEndpointIds.add(mint.id)
					}),
				),
			),
		{ concurrency: 'unbounded', discard: true },
	)

	const now = new Date(yield* Clock.currentTimeMillis)
	const listed: Array<ListedWebhook> = []
	const orphanedEndpoints: Array<OrphanedWebhookEndpoint> = []
	const urlHost = webhookUrlHostFromOrigin(input.baseUrl)
	for (const [index, savedPackage] of filteredPackages.entries()) {
		const loaded = manifests[index]
		// A manifest that failed to load says nothing about what is declared.
		if (!loaded) continue
		const declared = listPackageWebhooks(loaded.manifest)
		const declaredNames = new Set(declared.map((webhook) => webhook.name))
		for (const mint of allMints) {
			if (mint.packageId !== savedPackage.id) continue
			if (declaredNames.has(mint.webhookName)) continue
			orphanedEndpoints.push({
				packageId: savedPackage.id,
				packageKodyId: savedPackage.kodyId,
				packageName: savedPackage.name,
				name: mint.webhookName,
				endpointId: mint.id,
				instanceLabel: mint.instanceLabel,
				handle: formatWebhookUrlHandle(mint.id),
				approved: approvedEndpointIds.has(mint.id),
				createdAt: mint.createdAt,
			})
		}
		for (const webhook of declared) {
			const mints =
				mintedByPackageName.get(`${savedPackage.id}:${webhook.name}`) ?? []
			const base = {
				packageId: savedPackage.id,
				packageKodyId: savedPackage.kodyId,
				packageName: savedPackage.name,
				name: webhook.name,
				exportName: webhook.exportName,
				description: webhook.description,
				responseMode: webhook.responseMode,
				inputMode: webhook.inputMode,
				rateLimitPerMinute: webhook.rateLimitPerMinute,
				verification: webhook.verification,
				replay: webhook.replay,
				challenge: webhook.challenge,
			}
			if (mints.length === 0) {
				listed.push({
					...base,
					minted: false,
					endpointId: null,
					instanceLabel: null,
					handle: null,
					urlHost: null,
					approved: false,
					approvalUrl: null,
					urlRecoverable: false,
					createdAt: null,
					rotatedAt: null,
					previousUrlActiveUntil: null,
				})
				continue
			}
			for (const mint of mints) {
				const approved = approvedEndpointIds.has(mint.id)
				listed.push({
					...base,
					minted: true,
					endpointId: mint.id,
					instanceLabel: mint.instanceLabel,
					handle: formatWebhookUrlHandle(mint.id),
					urlHost,
					approved,
					approvalUrl: !approved
						? buildWebhookApprovalUrl({
								baseUrl: input.baseUrl,
								orgSlug: input.request.org.slug,
								packageKodyId: savedPackage.kodyId,
								webhookName: webhook.name,
								endpointId: mint.id,
							})
						: null,
					urlRecoverable: mint.urlSecretEncrypted != null,
					createdAt: mint.createdAt,
					rotatedAt: mint.rotatedAt,
					previousUrlActiveUntil: isWebhookPreviousUrlLive(mint, now)
						? mint.previousUrlSecretExpiresAt
						: null,
				})
			}
		}
	}

	const byPackageNameAge = (
		left: Pick<
			ListedWebhook,
			'packageKodyId' | 'name' | 'createdAt' | 'endpointId'
		>,
		right: Pick<
			ListedWebhook,
			'packageKodyId' | 'name' | 'createdAt' | 'endpointId'
		>,
	) =>
		left.packageKodyId.localeCompare(right.packageKodyId) ||
		left.name.localeCompare(right.name) ||
		(left.createdAt ?? '').localeCompare(right.createdAt ?? '') ||
		(left.endpointId ?? '').localeCompare(right.endpointId ?? '')
	return {
		webhooks: listed.sort(byPackageNameAge),
		orphanedEndpoints: orphanedEndpoints.sort(byPackageNameAge),
	}
})

/**
 * A declared webhook's URL is refused: a provider may be calling it, and
 * turning it off (enablementDisable) or rotating it keeps the endpoint.
 */
export const deleteOrphanedWebhookEndpointForUser = Effect.fn(
	'webhooks.service.deleteOrphanedWebhookEndpointForUser',
)(function* (input: {
	env: Env
	request: RequestContext
	baseUrl: string
	userId: OwnerId
	packageId?: string
	kodyId?: string
	endpointId: string
}): Effect.fn.Return<
	{ packageKodyId: string; name: string; endpointId: string },
	unknown
> {
	const savedPackage = yield* resolveOwnedPackage({
		db: input.env.APP_DB,
		userId: input.userId,
		packageId: input.packageId,
		kodyId: input.kodyId,
	})
	yield* authorizeWebhookPackageWrite({
		env: input.env,
		request: input.request,
		savedPackage,
	})
	const endpoint = yield* getWebhookEndpointByIdForUser({
		db: input.env.APP_DB,
		userId: input.userId,
		endpointId: input.endpointId,
	})
	if (!endpoint || endpoint.packageId !== savedPackage.id) {
		return yield* Effect.fail(
			new McpCallerError(
				`Package "${savedPackage.kodyId}" has no webhook endpoint "${input.endpointId}".`,
			),
		)
	}
	// A manifest that cannot be read throws here, so nothing is removed on a guess.
	const loaded = yield* legacy(
		'package-registry.loadPackageManifestBySourceId',
		() =>
			loadPackageManifestBySourceId({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: input.userId,
				sourceId: savedPackage.sourceId,
			}),
	)
	if (
		listPackageWebhooks(loaded.manifest).some(
			(webhook) => webhook.name === endpoint.webhookName,
		)
	) {
		return yield* Effect.fail(
			new McpCallerError(
				`Package "${savedPackage.kodyId}" still declares webhook "${endpoint.webhookName}", so its URL is not orphaned. Turn it off with enablementDisable, or rotate it with webhookUrlRotate.`,
			),
		)
	}
	yield* deleteWebhookEndpoint({
		db: input.env.APP_DB,
		userId: input.userId,
		endpointId: endpoint.id,
	})
	return {
		packageKodyId: savedPackage.kodyId,
		name: endpoint.webhookName,
		endpointId: endpoint.id,
	}
})

export const mintWebhookUrlForUser = Effect.fn(
	'webhooks.service.mintWebhookUrlForUser',
)(function* (input: {
	env: Env
	request: RequestContext
	userId: OwnerId
	email?: string | null
	username?: string | null
	packageId?: string
	kodyId?: string
	webhookName: string
	requestUrl?: string | null
	/**
	 * Mint another URL under the same declared name. Requires a short
	 * `instanceLabel` so Settings and Triggers can tell the URLs apart.
	 */
	createInstance?: boolean
	instanceLabel?: string | null
	/**
	 * Remint / rotate a specific minted endpoint. Ignored when
	 * `createInstance` is true (always inserts a new row).
	 */
	endpointId?: string | null
}): Effect.fn.Return<MintedWebhookHandle, unknown> {
	const webhookName = input.webhookName.trim()
	if (!webhookName) {
		return yield* Effect.fail(new McpCallerError('webhookName is required.'))
	}
	const createInstance = input.createInstance === true
	const instanceLabel = input.instanceLabel?.trim() || null
	if (createInstance && !instanceLabel) {
		return yield* Effect.fail(
			new McpCallerError(
				'instanceLabel is required when minting another URL under the same webhook name.',
			),
		)
	}
	if (instanceLabel && instanceLabel.length > 64) {
		return yield* Effect.fail(
			new McpCallerError('instanceLabel must be at most 64 characters.'),
		)
	}
	const baseUrl = getAppBaseUrl({
		env: input.env,
		requestUrl: input.requestUrl,
	})
	const savedPackage = yield* resolveOwnedPackage({
		db: input.env.APP_DB,
		userId: input.userId,
		packageId: input.packageId,
		kodyId: input.kodyId,
	})
	yield* authorizeWebhookPackageWrite({
		env: input.env,
		request: input.request,
		savedPackage,
	})
	const declared = yield* loadDeclaredWebhook({
		env: input.env,
		baseUrl,
		userId: input.userId,
		savedPackage,
		webhookName,
	})

	const verification =
		webhookHmacVerification(declared.verification) ?? defaultWebhookVerification

	const urlSecret = yield* generateWebhookUrlSecret()
	const urlSecretHash = yield* hashWebhookUrlSecret(urlSecret)
	const existing = createInstance
		? null
		: input.endpointId
			? yield* requireOwnedWebhookEndpoint({
					db: input.env.APP_DB,
					userId: input.userId,
					packageId: savedPackage.id,
					webhookName,
					endpointId: input.endpointId,
				})
			: yield* getWebhookEndpointByKey({
					db: input.env.APP_DB,
					userId: input.userId,
					packageId: savedPackage.id,
					webhookName,
				})
	let endpointId = existing?.id ?? crypto.randomUUID()
	let stored: WebhookEndpointRecord | null = null
	for (let attempt = 0; attempt < 2; attempt++) {
		const currentEndpointId = endpointId
		const encrypted = yield* legacy('secrets.encryptWebhookUrlSecret', () =>
			encryptWebhookUrlSecret(
				input.env,
				urlSecret,
				userWebhookUrlSecretContext(input.userId, currentEndpointId),
			),
		)
		const hmacSecretEncrypted = yield* resolveHmacCiphertextForMint({
			env: input.env,
			request: input.request,
			baseUrl,
			userId: input.userId,
			endpointId: currentEndpointId,
			packageId: savedPackage.id,
			verification,
			existingHmacEncrypted: existing?.hmacSecretEncrypted,
		})
		const upsertExit = yield* Effect.exit(
			upsertWebhookEndpointSecret({
				db: input.env.APP_DB,
				id: currentEndpointId,
				userId: input.userId,
				packageId: savedPackage.id,
				webhookName,
				urlSecretHash,
				urlSecretEncrypted: encrypted,
				...(hmacSecretEncrypted !== undefined ? { hmacSecretEncrypted } : {}),
				createInstance,
				instanceLabel,
			}),
		)
		if (Exit.isSuccess(upsertExit)) {
			stored = upsertExit.value
			break
		}
		const error = Cause.squash(upsertExit.cause)
		if (attempt > 0) return yield* Effect.fail(error)
		if (error instanceof WebhookEndpointIdRaceError) {
			endpointId = error.existingId
			continue
		}
		if (!getUniqueConstraintField(error)) return yield* Effect.fail(error)
		if (createInstance) return yield* Effect.fail(error)
		const raced = yield* getWebhookEndpointByKey({
			db: input.env.APP_DB,
			userId: input.userId,
			packageId: savedPackage.id,
			webhookName,
		})
		if (!raced) return yield* Effect.fail(error)
		endpointId = raced.id
	}
	if (!stored) {
		return yield* Effect.fail(
			new Error('Unable to persist webhook URL secret.'),
		)
	}
	const storedRecord = stored
	const declaredSecretName =
		('secretName' in verification
			? verification.secretName
			: undefined
		)?.trim() ?? ''
	if (declaredSecretName && !storedRecord.hmacSecretName) {
		yield* Effect.gen(function* () {
			const resolved = yield* legacy('credentials.resolveCredential', () =>
				resolveCredential({
					env: input.env,
					orgId: input.userId,
					actor: input.request,
					packageStamp: attestedPackageStamp(savedPackage.id),
					baseUrl,
					credential: { use: 'webhook-secret', name: declaredSecretName },
				}),
			)
			if (resolved.found && resolved.value) {
				const snapshot = yield* encryptWebhookVerificationSnapshot({
					env: input.env,
					userId: input.userId,
					endpointId: storedRecord.id,
					plaintext: resolved.value,
				})
				yield* setWebhookEndpointHmacVerificationState({
					db: input.env.APP_DB,
					userId: input.userId,
					endpointId: storedRecord.id,
					hmacSecretName: declaredSecretName,
					hmacCredentialId: resolved.credentialId,
					hmacVerificationSecretEncrypted: snapshot,
				})
			}
		}).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn('webhook-mint-verification-seed-failed', {
						endpointId: storedRecord.id,
						secretName: declaredSecretName,
						error,
					})
				}),
			),
		)
	}
	const enablements = yield* legacy(
		'enablements.listEnablementsForInstance',
		() =>
			listEnablementsForInstance({
				db: input.env.APP_DB,
				orgId: savedPackage.userId,
				triggerKind: 'webhook',
				instanceId: storedRecord.id,
			}),
	)
	const now = new Date(yield* Clock.currentTimeMillis)

	return {
		approvalUrl:
			enablements.length > 0
				? null
				: buildWebhookApprovalUrl({
						baseUrl,
						orgSlug: input.request.org.slug,
						packageKodyId: savedPackage.kodyId,
						webhookName,
						endpointId: storedRecord.id,
					}),
		packageId: savedPackage.id,
		packageKodyId: savedPackage.kodyId,
		name: webhookName,
		endpointId: storedRecord.id,
		instanceLabel: storedRecord.instanceLabel,
		handle: formatWebhookUrlHandle(storedRecord.id),
		urlHost: webhookUrlHostFromOrigin(baseUrl),
		createdAt: storedRecord.createdAt,
		rotatedAt: storedRecord.rotatedAt,
		previousUrlActiveUntil: isWebhookPreviousUrlLive(storedRecord, now)
			? storedRecord.previousUrlSecretExpiresAt
			: null,
	}
})

/** Whether a URL secret already exists for this declared webhook. */
export const isWebhookUrlMinted = Effect.fn(
	'webhooks.service.isWebhookUrlMinted',
)(function* (input: {
	env: Env
	userId: OwnerId
	packageId?: string
	kodyId?: string
	webhookName: string
}) {
	const webhookName = input.webhookName.trim()
	if (!webhookName) {
		return yield* Effect.fail(new McpCallerError('webhookName is required.'))
	}
	const savedPackage = yield* resolveOwnedPackage({
		db: input.env.APP_DB,
		userId: input.userId,
		packageId: input.packageId,
		kodyId: input.kodyId,
	})
	const existing = yield* getWebhookEndpointByKey({
		db: input.env.APP_DB,
		userId: input.userId,
		packageId: savedPackage.id,
		webhookName,
	})
	return existing !== null
})

export const rotateWebhookUrlForUser = Effect.fn(
	'webhooks.service.rotateWebhookUrlForUser',
)(function* (input: {
	env: Env
	request: RequestContext
	userId: OwnerId
	email?: string | null
	username?: string | null
	packageId?: string
	kodyId?: string
	webhookName: string
	requestUrl?: string | null
	/** Required when several URLs share the name; otherwise rotates the oldest. */
	endpointId?: string | null
}): Effect.fn.Return<MintedWebhookHandle, unknown> {
	const webhookName = input.webhookName.trim()
	if (!webhookName) {
		return yield* Effect.fail(new McpCallerError('webhookName is required.'))
	}
	const savedPackage = yield* resolveOwnedPackage({
		db: input.env.APP_DB,
		userId: input.userId,
		packageId: input.packageId,
		kodyId: input.kodyId,
	})
	yield* authorizeWebhookPackageWrite({
		env: input.env,
		request: input.request,
		savedPackage,
	})
	const existing = input.endpointId
		? yield* requireOwnedWebhookEndpoint({
				db: input.env.APP_DB,
				userId: input.userId,
				packageId: savedPackage.id,
				webhookName,
				endpointId: input.endpointId,
			})
		: yield* getWebhookEndpointByKey({
				db: input.env.APP_DB,
				userId: input.userId,
				packageId: savedPackage.id,
				webhookName,
			})
	if (!existing) {
		return yield* Effect.fail(
			new McpCallerError(
				'Webhook URL has not been minted. Call webhookUrlMint first.',
			),
		)
	}
	return yield* mintWebhookUrlForUser({
		...input,
		endpointId: existing.id,
	})
})

const resolveMintedWebhookUrl = Effect.fn(
	'webhooks.service.resolveMintedWebhookUrl',
)(function* (input: {
	env: Env
	userId: OwnerId
	email?: string | null
	username?: string | null
	handle: string
	requestUrl?: string | null
}) {
	const endpointId = parseWebhookUrlHandle(input.handle)
	if (!endpointId) {
		return yield* Effect.fail(new McpCallerError('Invalid webhook URL handle.'))
	}
	const endpoint = yield* getWebhookEndpointByIdForUser({
		db: input.env.APP_DB,
		userId: input.userId,
		endpointId,
	})
	if (!endpoint) {
		return yield* Effect.fail(
			new McpCallerError('Webhook handle was not found for this user.'),
		)
	}
	if (!endpoint.urlSecretEncrypted) {
		return yield* Effect.fail(
			new McpCallerError(
				'Webhook URL secret is not recoverable from this mint. Call webhookUrlRotate, then webhookUrlApply.',
			),
		)
	}
	const urlSecretEncrypted = endpoint.urlSecretEncrypted
	const urlSecret = yield* legacy('secrets.decryptWebhookUrlSecret', () =>
		decryptWebhookUrlSecret(
			input.env,
			urlSecretEncrypted,
			userWebhookUrlSecretContext(input.userId, endpoint.id),
		),
	)
	const matches = yield* webhookUrlSecretMatches({
		candidate: urlSecret,
		storedHash: endpoint.urlSecretHash,
	})
	if (!matches) {
		return yield* Effect.fail(
			new McpCallerError(
				'Webhook URL secret is inconsistent. Call webhookUrlRotate, then webhookUrlApply.',
			),
		)
	}
	const savedPackage = yield* resolveOwnedPackage({
		db: input.env.APP_DB,
		userId: input.userId,
		packageId: endpoint.packageId,
	})
	const baseUrl = getAppBaseUrl({
		env: input.env,
		requestUrl: input.requestUrl,
	})
	const ownerHandle = yield* resolveWebhookUrlOwnerHandle({
		db: input.env.APP_DB,
		ownerId: endpoint.userId,
		email: input.email,
		username: input.username,
	})
	const url = buildWebhookEndpointUrl({
		origin: baseUrl,
		username: ownerHandle,
		packageKodyId: savedPackage.kodyId,
		webhookName: endpoint.webhookName,
		urlSecret,
	})
	return {
		endpoint,
		savedPackage,
		urlSecret,
		url,
		urlHost: webhookUrlHostFromOrigin(baseUrl),
		baseUrl,
	}
})

export const applyWebhookUrlForUser = Effect.fn(
	'webhooks.service.applyWebhookUrlForUser',
)(function* (input: {
	env: Env
	request: RequestContext
	userId: OwnerId
	email?: string | null
	username?: string | null
	handle: string
	destination: WebhookUrlApplyDestination
	requestUrl?: string | null
	waitUntil?: (promise: Promise<unknown>) => void
	/** Credential id pinned by destination Allow; rejects mid-flight name swaps. */
	expectedAuthCredentialId?: string | null
}): Effect.fn.Return<WebhookUrlApplyResult, unknown> {
	const resolved = yield* resolveMintedWebhookUrl(input)
	yield* authorizeWebhookPackageWrite({
		env: input.env,
		request: input.request,
		savedPackage: resolved.savedPackage,
	})
	return yield* dispatchWebhookUrlApply({
		env: input.env,
		request: input.request,
		userId: input.userId,
		userEmail: input.email,
		baseUrl: resolved.baseUrl,
		packageId: resolved.savedPackage.id,
		packageKodyId: resolved.savedPackage.kodyId,
		webhookName: resolved.endpoint.webhookName,
		savedPackage: resolved.savedPackage,
		endpoint: resolved.endpoint,
		webhookUrl: resolved.url,
		urlSecret: resolved.urlSecret,
		urlHost: resolved.urlHost,
		destination: input.destination,
		waitUntil: input.waitUntil,
		expectedAuthCredentialId: input.expectedAuthCredentialId,
	})
})

type WebhookUrlRevealTarget =
	| { handle: string }
	| {
			packageId?: string
			kodyId?: string
			webhookName: string
			endpointId?: string | null
	  }

const requireOwnedWebhookEndpoint = Effect.fn(
	'webhooks.service.requireOwnedWebhookEndpoint',
)(function* (input: {
	db: D1Database
	userId: OwnerId
	packageId: string
	webhookName: string
	endpointId: string
}): Effect.fn.Return<WebhookEndpointRecord, unknown> {
	const existing = yield* getWebhookEndpointByIdForUser({
		db: input.db,
		userId: input.userId,
		endpointId: input.endpointId,
	})
	if (
		!existing ||
		existing.packageId !== input.packageId ||
		existing.webhookName !== input.webhookName
	) {
		return yield* Effect.fail(
			new McpCallerError(
				'Webhook URL has not been minted. Call webhookUrlMint first.',
			),
		)
	}
	return existing
})

const resolveRevealHandle = Effect.fn('webhooks.service.resolveRevealHandle')(
	function* (input: {
		db: D1Database
		userId: OwnerId
		target: WebhookUrlRevealTarget
	}) {
		if ('handle' in input.target) return input.target.handle
		const webhookName = input.target.webhookName.trim()
		if (!webhookName) {
			return yield* Effect.fail(new McpCallerError('webhookName is required.'))
		}
		const savedPackage = yield* resolveOwnedPackage({
			db: input.db,
			userId: input.userId,
			packageId: input.target.packageId,
			kodyId: input.target.kodyId,
		})
		const existing = input.target.endpointId
			? yield* requireOwnedWebhookEndpoint({
					db: input.db,
					userId: input.userId,
					packageId: savedPackage.id,
					webhookName,
					endpointId: input.target.endpointId,
				})
			: yield* getWebhookEndpointByKey({
					db: input.db,
					userId: input.userId,
					packageId: savedPackage.id,
					webhookName,
				})
		if (!existing) {
			return yield* Effect.fail(
				new McpCallerError('Webhook URL has not been minted yet.'),
			)
		}
		return formatWebhookUrlHandle(existing.id)
	},
)

/**
 * Owner-only reveal for the signed-in package settings UI (the Webhooks
 * section of `/@:username/:kodyId/settings`). The credential URL is the human
 * path: do not expose this through MCP or execute, and do not return it from
 * mint / rotate / list capabilities.
 */
export const revealWebhookUrlForWebsite = Effect.fn(
	'webhooks.service.revealWebhookUrlForWebsite',
)(function* (input: {
	env: Env
	userId: OwnerId
	email?: string | null
	username?: string | null
	target: WebhookUrlRevealTarget
	requestUrl?: string | null
}) {
	const handle = yield* resolveRevealHandle({
		db: input.env.APP_DB,
		userId: input.userId,
		target: input.target,
	})
	const resolved = yield* resolveMintedWebhookUrl({ ...input, handle })
	return {
		endpointId: resolved.endpoint.id,
		handle: formatWebhookUrlHandle(resolved.endpoint.id),
		urlHost: resolved.urlHost,
		url: resolved.url,
	}
})

export type SyntheticWebhookRequestFixture = {
	method?: string
	headers?: Record<string, string>
	body?: string
	json?: unknown
	contentType?: string
}

export type SyntheticWebhookDispatchResult = {
	packageId: string
	packageKodyId: string
	webhookName: string
	inputMode: 'request' | 'params'
	synthetic: true
	status: number
	runId: string
	idempotencyKey: string
	result?: unknown
	error?: { code: string; message: string }
}

/**
 * Interactive-MCP synthetic smoke test for one minted package webhook.
 * Skips public URL + HMAC, invokes the bound export with a caller fixture,
 * marks the Activity webhook run `synthetic: true`, and burns automation
 * usage through the normal `internal:webhook:` invocation token.
 */
export const dispatchSyntheticWebhookForUser = Effect.fn(
	'webhooks.service.dispatchSyntheticWebhookForUser',
)(function* (input: {
	env: Env
	requestContext: RequestContext
	userId: OwnerId
	baseUrl: string
	packageId?: string
	kodyId?: string
	webhookName: string
	request?: SyntheticWebhookRequestFixture
	params?: Record<string, unknown>
}): Effect.fn.Return<SyntheticWebhookDispatchResult, unknown> {
	const webhookName = input.webhookName.trim()
	if (!webhookName) {
		return yield* Effect.fail(new McpCallerError('webhookName is required.'))
	}

	const hasRequest = input.request !== undefined
	const hasParams = input.params !== undefined
	if (hasRequest === hasParams) {
		return yield* Effect.fail(
			new McpCallerError(
				'Provide exactly one of `request` (inputMode request) or `params` (inputMode params).',
			),
		)
	}

	const savedPackage = yield* resolveOwnedPackage({
		db: input.env.APP_DB,
		userId: input.userId,
		packageId: input.packageId,
		kodyId: input.kodyId,
	})
	yield* legacy('authorization.authorize', () =>
		authorize(
			{ env: input.env, request: input.requestContext },
			'package:execute',
			packageResource(savedPackage),
		),
	)
	const declared = yield* loadDeclaredWebhook({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.userId,
		savedPackage,
		webhookName,
	})
	const endpoint = yield* getWebhookEndpointByKey({
		db: input.env.APP_DB,
		userId: input.userId,
		packageId: savedPackage.id,
		webhookName,
	})
	if (!endpoint) {
		return yield* Effect.fail(
			new McpCallerError(
				buildWebhookNotMintedMessage({
					kodyId: savedPackage.kodyId,
					webhookName,
				}),
			),
		)
	}

	const providedMode: 'request' | 'params' = hasParams ? 'params' : 'request'
	if (declared.inputMode !== providedMode) {
		return yield* Effect.fail(
			new McpCallerError(
				buildWebhookInputModeMismatchMessage({
					webhookName,
					inputMode: declared.inputMode,
					provided: providedMode,
				}),
			),
		)
	}

	const startedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
	const invocationId = crypto.randomUUID()
	const idempotencyKey = buildFreshSyntheticWebhookIdempotencyKey()

	let exportParams: Record<string, unknown>
	let payloadBytes: number

	if (declared.inputMode === 'params') {
		const resolved = resolveWebhookParamsModeFirstArg(input.params)
		if (!resolved.ok) {
			return yield* Effect.fail(
				new McpCallerError(
					'params fixture must be a JSON object for inputMode "params".',
				),
			)
		}
		exportParams = {
			...stripUntrustedWebhookSyntheticFields(resolved.params),
			synthetic: true,
		}
		payloadBytes = utf8ByteLength(JSON.stringify(exportParams) ?? '{}')
	} else {
		const fixture = input.request ?? {}
		const headers = yield* Effect.try({
			try: () => {
				const next = new Headers()
				for (const [name, value] of Object.entries(fixture.headers ?? {})) {
					if (typeof value === 'string') next.set(name, value)
				}
				if (fixture.contentType) {
					next.set('content-type', fixture.contentType)
				}
				return next
			},
			catch: (error) =>
				new McpCallerError(
					`Invalid request fixture header: ${error instanceof Error ? error.message : String(error)}`,
				),
		})
		let bodyText: string
		if (typeof fixture.body === 'string') {
			bodyText = fixture.body
		} else if (fixture.json !== undefined) {
			bodyText = JSON.stringify(fixture.json)
			if (!headers.has('content-type')) {
				headers.set('content-type', 'application/json')
			}
		} else {
			bodyText = ''
		}
		payloadBytes = utf8ByteLength(bodyText)
		if (payloadBytes > webhookMaxPayloadBytes) {
			return yield* Effect.fail(
				new McpCallerError(
					`Fixture exceeds the ${String(webhookMaxPayloadBytes)}-byte webhook payload limit (${String(payloadBytes)} bytes).`,
				),
			)
		}
		const method = (fixture.method ?? 'POST').toUpperCase()
		const request = yield* Effect.try({
			try: () =>
				new Request('https://kody.synthetic/webhook', {
					method,
					headers,
					body: method === 'GET' || method === 'HEAD' ? undefined : bodyText,
				}),
			catch: (error) =>
				new McpCallerError(
					`Invalid request fixture method: ${error instanceof Error ? error.message : String(error)}`,
				),
		})
		const hmacVerification = webhookHmacVerification(declared.verification)
		const extraAllowedHeaders = [
			...(hmacVerification ? [hmacVerification.header] : []),
			...(declared.replay?.timestampHeader
				? [declared.replay.timestampHeader]
				: []),
			...(declared.replay?.deliveryIdHeader
				? [declared.replay.deliveryIdHeader]
				: []),
			webhookIdempotencyKeyHeader,
		]
		const safeHeaders = collectSafeWebhookHeaders(request, extraAllowedHeaders)
		const requestParams = buildWebhookExportParams({
			packageKodyId: savedPackage.kodyId,
			webhookName,
			request,
			bodyText,
			receivedAt: startedAt,
			headers: safeHeaders,
		})
		exportParams = {
			...requestParams,
			synthetic: true,
		}
	}

	if (payloadBytes > webhookMaxPayloadBytes) {
		return yield* Effect.fail(
			new McpCallerError(
				`Fixture exceeds the ${String(webhookMaxPayloadBytes)}-byte webhook payload limit (${String(payloadBytes)} bytes).`,
			),
		)
	}

	const finish = Effect.fn('webhooks.service.finishSyntheticWebhook')(
		function* (inputFinish: {
			status: number
			outcome: 'delivered' | 'failed'
			error?: string | null
			result?: unknown
			errorBody?: { code: string; message: string }
			request?: WebhookInvocationDispatch['request']
		}): Effect.fn.Return<SyntheticWebhookDispatchResult, unknown> {
			const record = yield* recordWebhookDelivery({
				...(inputFinish.errorBody
					? { invocationBody: { error: inputFinish.errorBody } }
					: {}),
				env: input.env,
				endpoint,
				kodyId: savedPackage.kodyId,
				outcome: inputFinish.outcome,
				httpStatus:
					inputFinish.outcome === 'delivered' ? inputFinish.status : 502,
				error: inputFinish.error ?? null,
				payloadBytes,
				invocationId,
				result: inputFinish.result,
				startedAt,
				requirePersistence: true,
				synthetic: true,
				request: inputFinish.request,
			})
			if (!record) {
				return yield* Effect.fail(
					new Error('Webhook synthetic delivery record was not persisted.'),
				)
			}
			return {
				packageId: savedPackage.id,
				packageKodyId: savedPackage.kodyId,
				webhookName,
				inputMode: declared.inputMode,
				synthetic: true,
				status: inputFinish.status,
				runId: record.id,
				idempotencyKey,
				...(inputFinish.outcome === 'delivered'
					? { result: inputFinish.result }
					: {
							error: inputFinish.errorBody ?? {
								code: 'invocation_failed',
								message:
									inputFinish.error ??
									`Webhook export invocation failed with HTTP ${inputFinish.status}.`,
							},
						}),
			}
		},
	)

	const dispatchExit = yield* Effect.exit(
		Effect.gen(function* () {
			const res = yield* dispatchWebhookInvocation({
				env: input.env,
				baseUrl: input.baseUrl,
				endpoint,
				packageKodyId: savedPackage.kodyId,
				exportName: declared.exportName,
				params: exportParams,
				idempotencyKey,
			})
			const retryableCode =
				readPreExecutionPackageInvocationInfrastructureCode(res)
			if (retryableCode) {
				return yield* Effect.fail(
					new Error(
						`Retryable package invocation infrastructure response: ${retryableCode}.`,
					),
				)
			}
			return res
		}),
	)
	if (Exit.isFailure(dispatchExit)) {
		const error = Cause.squash(dispatchExit.cause)
		if (error instanceof McpCallerError) return yield* Effect.fail(error)
		const message = error instanceof Error ? error.message : 'invocation_failed'
		return yield* finish({
			status: 502,
			outcome: 'failed',
			error: message,
			errorBody: {
				code: 'invocation_failed',
				message,
			},
		})
	}
	const response = dispatchExit.value

	const ok = response.status >= 200 && response.status < 300
	const result = readWebhookInvocationResult(response.body)
	if (ok) {
		return yield* finish({
			status: response.status,
			outcome: 'delivered',
			result,
			request: response.request,
		})
	}
	const errorRecord =
		response.body && typeof response.body === 'object'
			? ((response.body as Record<string, unknown>)['error'] as
					| Record<string, unknown>
					| undefined)
			: undefined
	const placementRefused = Boolean(
		readCredentialPlacementRefusalFromInvocationBody(response.body),
	)
	return yield* finish({
		status: response.status,
		outcome: 'failed',
		error: placementRefused
			? credentialPlacementRefusedCode
			: `invocation_status_${response.status}`,
		request: response.request,
		result,
		errorBody: {
			code: placementRefused
				? credentialPlacementRefusedCode
				: String(errorRecord?.['code'] ?? 'invocation_failed'),
			message: String(
				errorRecord?.['message'] ??
					`Webhook export invocation failed with HTTP ${response.status}.`,
			),
		},
	})
})
