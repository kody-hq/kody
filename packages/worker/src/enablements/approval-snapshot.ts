/**
 * Approval snapshots for webhook URLs and inbound-email sender rules.
 * `enablementEnable` compares the saved snapshot with current state; see
 * {@link describeApprovalChanges} for what requires a fresh approval.
 */
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { PackageSecretAccessDeniedError } from '#mcp/secrets/package-access.ts'
import { isInboundEmailApprovalTopic } from '#universal/credential-contracts.ts'
import { liveUsableCredentials } from '#worker/credentials/credential-candidates.ts'
import { loadCredentialMappings } from '#worker/credentials/credential-mappings.ts'
import { CredentialNeedUndeclaredError } from '#worker/credentials/credential-need-enforcement.ts'
import { mappedCredentialFitsNeed } from '#worker/credentials/credential-need-fit.ts'
import { webhookCredentialNeedRefs } from '#worker/credentials/credential-needs.ts'
import {
	effectiveMapping,
	loadPackageMappingScope,
} from '#worker/credentials/package-credential-mappings.ts'
import { canResolveMappedWebhookSecret } from '#worker/credentials/webhook-secret-lookup.ts'
import {
	listPackageSubscriptions,
	listPackageWebhooks,
} from '#worker/package-registry/manifest.ts'
import { loadPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { getWebhookEndpointByIdForUser } from '#worker/webhooks/repo.ts'
import {
	lookupLegacyWebhookSecret,
	selectWebhookSecretNeedMapping,
	webhookSecretMappingCredentialId,
} from '#worker/webhooks/secret-needs.ts'
import {
	buildSetEnablementApprovalStatement,
	readEnablementApprovalJson,
} from './repo.ts'
import type { EnablementRecord, EnablementTriggerKind } from './types.ts'

type ApprovalPackage = {
	capabilities: Array<string>
	needs: Record<string, string>
	machine: Record<string, string>
	trigger: string | null
}

type ApprovalLive = {
	url: string | null
	destinations: Array<string>
	sender: string | null
	credentials: Record<string, string>
}

export type EnablementApprovalSnapshot = {
	v: 1
	/** Package requirements pinned at approval. */
	package: ApprovalPackage
	/**
	 * Refresh URL, destinations, and sender on disable to reflect changes that
	 * were allowed while live. Credential picks depend on the caller's Use
	 * access, so keep them as approved or updated by a mapping write.
	 */
	live: ApprovalLive
}

/** Webhooks and inbound-email sender rules turn on only through Approve. */
export function isApprovalGatedTrigger(input: {
	triggerKind: EnablementTriggerKind
	triggerName: string
}) {
	return (
		input.triggerKind === 'webhook' ||
		(input.triggerKind === 'subscription' &&
			isInboundEmailApprovalTopic(input.triggerName))
	)
}

function stableJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
	if (value && typeof value === 'object') {
		const entries = Object.entries(value)
			.filter(([, entry]) => entry !== undefined)
			.sort(([left], [right]) => left.localeCompare(right))
		return `{${entries
			.map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
			.join(',')}}`
	}
	return JSON.stringify(value ?? null)
}

/** Descriptions are copy; a reworded need asks for nothing new. */
function withoutDescription(value: object) {
	const { description: _description, ...rest } = value as {
		description?: unknown
	}
	return stableJson(rest)
}

async function listApprovedDestinations(input: {
	db: D1Database
	orgId: string
	endpointId: string
}) {
	const result = await input.db
		.prepare(
			`SELECT destination_fingerprint FROM webhook_apply_destination_grants
			WHERE user_id = ? AND webhook_endpoint_id = ?
			ORDER BY destination_fingerprint`,
		)
		.bind(input.orgId, input.endpointId)
		.all<{ destination_fingerprint: string }>()
	return (result.results ?? []).map((row) => row.destination_fingerprint)
}

/**
 * The current state of `enablement` as its enabler sees it. `request` must
 * act as the enabler: credential picks are what they can Use.
 */
export async function captureEnablementApproval(input: {
	env: Env
	baseUrl: string
	request: RequestContext
	savedPackage: SavedPackageRecord
	enablement: EnablementRecord
}): Promise<EnablementApprovalSnapshot> {
	const { env, savedPackage, enablement } = input
	const db = env.APP_DB
	const orgId = savedPackage.userId
	const webhook = enablement.triggerKind === 'webhook'
	const [{ manifest }, scope, enablementRows, endpoint, destinations] =
		await Promise.all([
			loadPackageManifestBySourceId({
				env,
				baseUrl: input.baseUrl,
				userId: orgId,
				sourceId: savedPackage.sourceId,
			}),
			loadPackageMappingScope({
				env,
				baseUrl: input.baseUrl,
				request: input.request,
				savedPackage,
				canManage: false,
			}),
			loadCredentialMappings({
				db,
				orgId,
				packageId: savedPackage.id,
				personId: String(enablement.enablerUserId),
				enablementIds: [enablement.id],
				includeInvalid: webhook,
			}),
			webhook
				? getWebhookEndpointByIdForUser({
						db,
						userId: orgId,
						endpointId: enablement.instanceId,
					})
				: null,
			webhook
				? listApprovedDestinations({
						db,
						orgId,
						endpointId: enablement.instanceId,
					})
				: [],
		])
	const triggerRows = enablementRows.filter(
		(row) =>
			row.target.target === 'enablement' &&
			row.target.enablementId === enablement.id,
	)
	const webhookDeclaration = webhook
		? listPackageWebhooks(manifest).find(
				(entry) => entry.name === enablement.triggerName,
			)
		: null
	const declaration = webhook
		? webhookDeclaration
		: listPackageSubscriptions(manifest).find(
				(entry) => entry.topic === enablement.triggerName,
			)
	const webhookSecretRefs = webhookDeclaration
		? webhookCredentialNeedRefs(webhookDeclaration)
		: []
	const enablerUsable = new Map(
		liveUsableCredentials(scope.usable).map((key) => [key.id, key]),
	)
	const credentials = Object.fromEntries(
		await Promise.all(
			scope.needs.map(async (need) => {
				const refs = webhookSecretRefs.filter(({ key }) => key === need.key)
				if (refs.length > 0) {
					const row = selectWebhookSecretNeedMapping(
						enablementRows,
						need.key,
						enablement.id,
					)
					if (!row) {
						const ids = new Set<string>()
						if (endpoint) {
							for (const ref of refs) {
								const secret = await lookupLegacyWebhookSecret(
									{ env, endpoint, ref },
									'presence',
								).catch((error: unknown) => {
									if (
										error instanceof PackageSecretAccessDeniedError ||
										error instanceof CredentialNeedUndeclaredError
									)
										return null
									throw error
								})
								if (secret?.found && secret.credentialId)
									ids.add(secret.credentialId)
							}
						}
						return [
							need.key,
							stableJson({
								trigger: null,
								status: ids.size > 0 ? 'ready' : 'unbound',
								ids: [...ids],
							}),
						] as const
					}
					const trigger = row.target.target === 'enablement'
					const id = webhookSecretMappingCredentialId(row)
					const usable = id ? enablerUsable.get(id) : undefined
					const ready =
						id &&
						(!trigger || (usable && mappedCredentialFitsNeed(usable, need))) &&
						(await canResolveMappedWebhookSecret({
							env,
							orgId,
							packageId: savedPackage.id,
							name: need.key,
							credentialId: id,
						}))
					return [
						need.key,
						stableJson({
							trigger: trigger ? row.credentialIds : null,
							status:
								!row.invalidIds && row.credentialIds.length === 0
									? 'none'
									: ready
										? 'ready'
										: 'unusable',
							ids: row.credentialIds,
						}),
					] as const
				}
				const trigger =
					triggerRows.find(
						(row) => row.needKey === need.key && !row.invalidIds,
					) ?? null
				const effective = effectiveMapping(scope, need, {
					trigger,
					triggerRef: {
						kind: enablement.triggerKind,
						name: enablement.triggerName,
					},
					createUrl: '',
				})
				return [
					need.key,
					stableJson({
						trigger: trigger?.credentialIds ?? null,
						status: effective.status,
						ids: effective.credentials.map((credential) => credential.id),
					}),
				] as const
			}),
		),
	)
	return {
		v: 1,
		package: {
			capabilities: [...new Set(manifest.kody.capabilities ?? [])].sort(),
			needs: Object.fromEntries(
				scope.needs.map((need) => [need.key, withoutDescription(need)]),
			),
			machine: Object.fromEntries(
				Object.entries(manifest.kody.machine ?? {}).map(([key, entry]) => [
					key,
					withoutDescription(entry),
				]),
			),
			trigger: declaration ? withoutDescription(declaration) : null,
		},
		live: {
			url: webhook ? (endpoint?.urlSecretHash ?? null) : null,
			destinations,
			sender: enablement.senderKind
				? stableJson([enablement.senderKind, enablement.senderValue ?? null])
				: null,
			credentials,
		},
	}
}

export function parseEnablementApproval(
	json: string | null,
): EnablementApprovalSnapshot | null {
	if (!json) return null
	try {
		const parsed = JSON.parse(json) as Partial<EnablementApprovalSnapshot>
		if (parsed?.v === 1 && parsed.package && parsed.live) {
			return parsed as EnablementApprovalSnapshot
		}
	} catch {}
	console.warn(
		'enablement approval: unreadable approval_json; treating it as missing',
	)
	return null
}

/**
 * Records what the enabler approved for an approval-gated enablement. With
 * `refreshRecorded`, only an approval already on record is updated: its URL,
 * destinations, and sender become current, and its package part and
 * credential picks stay as approved, so a version published since or a
 * different credential still counts as a change. Does nothing when `request`
 * is not the enabler.
 */
export async function recordEnablementApproval(input: {
	env: Env
	baseUrl: string
	request: RequestContext
	savedPackage: SavedPackageRecord
	enablement: EnablementRecord
	refreshRecorded?: boolean
}) {
	const { enablement } = input
	if (!isApprovalGatedTrigger(enablement)) return
	if (
		String(enablement.enablerUserId) !== String(input.request.actor?.userId)
	) {
		return
	}
	const db = input.env.APP_DB
	const stored = input.refreshRecorded
		? parseEnablementApproval(
				await readEnablementApprovalJson({
					db,
					orgId: enablement.orgId,
					id: enablement.id,
				}),
			)
		: null
	if (input.refreshRecorded && !stored) return
	const current = await captureEnablementApproval(input)
	const snapshot: EnablementApprovalSnapshot = stored
		? {
				...current,
				package: stored.package,
				live: { ...current.live, credentials: stored.live.credentials },
			}
		: current
	await buildSetEnablementApprovalStatement({
		db,
		orgId: enablement.orgId,
		id: enablement.id,
		approvalJson: JSON.stringify(snapshot),
	}).run()
}

function quoteList(values: ReadonlyArray<string>) {
	return values.map((value) => `"${value}"`).join(', ')
}

function changedKeys(
	approved: Record<string, string>,
	current: Record<string, string>,
) {
	const added: Array<string> = []
	const changed: Array<string> = []
	for (const [key, value] of Object.entries(current)) {
		if (!Object.hasOwn(approved, key)) added.push(key)
		else if (approved[key] !== value) changed.push(key)
	}
	return { added: added.sort(), changed: changed.sort() }
}

/**
 * What differs between an approval and the current state, in plain words.
 * Empty when nothing changed. A package that now asks for less is not a
 * change; one that asks for more, or for something different, is.
 */
export function describeApprovalChanges(
	approved: EnablementApprovalSnapshot,
	current: EnablementApprovalSnapshot,
): Array<string> {
	const changes: Array<string> = []
	if (approved.live.url !== current.live.url) {
		changes.push('its URL was rotated or re-minted')
	}
	if (approved.live.sender !== current.live.sender) {
		changes.push('its sender changed')
	}
	if (
		stableJson(approved.live.destinations) !==
		stableJson(current.live.destinations)
	) {
		changes.push('the destination its URL is applied to changed')
	}
	const needs = changedKeys(approved.package.needs, current.package.needs)
	// Only picks for needs the package still has count; a pick for a new need
	// is reported as that need.
	const credentials = changedKeys(
		approved.live.credentials,
		current.live.credentials,
	)
	const credentialKeys = [...credentials.added, ...credentials.changed]
		.filter(
			(key) =>
				Object.hasOwn(current.package.needs, key) && !needs.added.includes(key),
		)
		.sort()
	if (credentialKeys.length > 0) {
		changes.push(
			`the credentials picked for ${quoteList(credentialKeys)} changed`,
		)
	}
	const addedCapabilities = current.package.capabilities.filter(
		(name) => !approved.package.capabilities.includes(name),
	)
	if (addedCapabilities.length > 0) {
		changes.push(
			`the package now calls ${quoteList(addedCapabilities)}, which the approval did not cover`,
		)
	}
	if (needs.added.length > 0) {
		changes.push(`the package now needs credential ${quoteList(needs.added)}`)
	}
	if (needs.changed.length > 0) {
		changes.push(
			`the package changed what credential ${quoteList(needs.changed)} accepts`,
		)
	}
	const machine = changedKeys(approved.package.machine, current.package.machine)
	const machineKeys = [...machine.added, ...machine.changed].sort()
	if (machineKeys.length > 0) {
		changes.push(
			`the package now needs machine access ${quoteList(machineKeys)}`,
		)
	}
	if (approved.package.trigger !== current.package.trigger) {
		changes.push('the package changed how it declares this trigger')
	}
	return changes
}
