import {
	packagePreferences,
	preferredPick,
	type PackagePreferences,
} from './credential-preferences.ts'
/**
 * The package credentials view (contract: docs/contributing/contracts/
 * credential-mappings-api.md, "Package credentials API"): a package's needs
 * with their default mappings, its triggers with the viewer's overrides, and
 * what a run would use for each. Everything is seen as the viewer: options
 * and effective mappings hold only credentials they can Use, and only their
 * own `mine` layer shows. Webhooks can show another enabler read-only.
 * Nothing here reads a value.
 */
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import {
	hasApprovedOffWebhookEnablement,
	isNarrowableEmailCatchAll,
	listDeclaredTriggers,
	type DeclaredTrigger,
} from '#worker/enablements/service.ts'
import { canonicalizeEnablementSender } from '#worker/enablements/sender-match.ts'
import type { EnablementRecord } from '#worker/enablements/types.ts'
import { listPendingWebhookEnablementIds } from '#worker/enablements/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import {
	selectWebhookSecretNeedMapping,
	webhookSecretMappingCredentialId,
} from '#worker/webhooks/secret-needs.ts'
import {
	fetchCapableCredentialKinds,
	isInboundEmailApprovalTopic,
	type CredentialKind,
	type CredentialListItem,
	type CredentialProposalSender,
	type CredentialRef,
	type EffectiveCredentialMapping,
	type PackageCredentialNeedView,
	type PackageCredentialsIncomplete,
	type PackageCredentialsView,
	type PackageTriggerInstanceView,
	type PackageTriggerView,
	type StoredCredentialMapping,
} from '#universal/credential-contracts.ts'
import {
	listUsableCredentials,
	resolveNeedCandidates,
	type UsableCredential,
} from './credential-candidates.ts'
import { listCredentialsForViewer } from './credential-list.ts'
import {
	loadCredentialMappings,
	resolveStoredMapping,
	type CredentialMappingRow,
	type CredentialMappingRowTarget,
} from './credential-mappings.ts'
import { loadPublishedCredentialNeeds } from './credential-needs-closure.ts'
import {
	savedCredentialNeeds,
	type SavedCredentialNeed,
} from './credential-needs.ts'
import type { PackageCredentialsTab } from '#universal/package-credentials-page.ts'
import { buildNeedCreateUrl } from './need-create-url.ts'
import { loadLegacyMigrationApprovalKeys } from './legacy-migration-approvals.ts'
import { canResolveMappedWebhookSecret } from './webhook-secret-lookup.ts'
import {
	acceptsPublisherCredential,
	isRecordedCredentialPublisher,
} from './resolve-declared-credential-need.ts'

export type PackageMappingScope = {
	preferences?: PackagePreferences
	env: Env
	baseUrl: string
	/** A session context bound to the package's org. */
	request: RequestContext
	actorId: string
	actorPersonalOrgId?: OwnerId
	savedPackage: SavedPackageRecord
	canManage: boolean
	isPublisher: boolean
	pendingLegacyMigrationKeys?: ReadonlySet<string>
	/** Needs a saved credential fills; secret-provider needs are left out. */
	needs: Array<SavedCredentialNeed>
	usable: Array<UsableCredential>
	webhookSecretCandidates?: ReadonlySet<string>
	triggers: Array<DeclaredTrigger>
	pendingWebhookEnablementIds?: ReadonlyMap<string, string>
	rows: Array<CredentialMappingRow>
	usernames: Map<string, string>
}

export function isPendingWebhookSibling(
	scope: PackageMappingScope,
	trigger: DeclaredTrigger,
): trigger is DeclaredTrigger & { instanceId: string } {
	return (
		trigger.kind === 'webhook' &&
		trigger.instanceId !== null &&
		trigger.enablements.length === 0 &&
		(scope.pendingWebhookEnablementIds?.has(trigger.instanceId) === true ||
			scope.triggers.find(
				(first) => first.kind === 'webhook' && first.name === trigger.name,
			) !== trigger)
	)
}

function sameSender(
	enablement: EnablementRecord,
	sender: CredentialProposalSender,
) {
	const canonical = canonicalizeEnablementSender({
		senderKind: sender.kind,
		senderValue: sender.value,
	})
	return (
		enablement.senderKind === canonical.senderKind &&
		(enablement.senderValue ?? null) === (canonical.senderValue ?? null)
	)
}

/**
 * The enablement a viewer edits for a trigger: their own for a schedule or
 * subscription. For webhooks, prefer the viewer's row and otherwise return
 * the first available enabler as read-only.
 * An inbound-email subscription with `sender` matches that sender only, so
 * another sender of the same topic stays a separate enablement. With no
 * sender, one email row is that rule; several rows are ambiguous and match
 * nothing, so a caller cannot edit an arbitrary sender's credentials.
 */
export function viewerEnablement(
	trigger: DeclaredTrigger,
	actorId: string,
	sender?: CredentialProposalSender | null,
): { enablement: EnablementRecord | null; otherEnabler: boolean } {
	const ownRows = trigger.enablements.filter(
		(enablement) => String(enablement.enablerUserId) === actorId,
	)
	const emailTopic =
		trigger.kind === 'subscription' && isInboundEmailApprovalTopic(trigger.name)
	let own: EnablementRecord | null
	if (emailTopic && sender) {
		own = ownRows.find((enablement) => sameSender(enablement, sender)) ?? null
	} else if (emailTopic && ownRows.length !== 1) {
		// Zero rows, or several sender rules and no sender to choose among them.
		own = null
	} else {
		own = ownRows[0] ?? null
	}
	if (own) return { enablement: own, otherEnabler: false }
	if (trigger.kind === 'webhook' && trigger.enablements[0]) {
		return { enablement: trigger.enablements[0], otherEnabler: true }
	}
	return { enablement: null, otherEnabler: false }
}

async function loadUsernames(db: D1Database, ids: ReadonlyArray<string>) {
	const unique = [...new Set(ids.filter(Boolean))]
	if (unique.length === 0) return new Map<string, string>()
	const result = await db
		.prepare(
			`SELECT stable_user_id, username FROM users
			WHERE stable_user_id IN (${unique.map(() => '?').join(', ')})
				AND deleted_at IS NULL`,
		)
		.bind(...unique)
		.all<{ stable_user_id: string; username: string }>()
	return new Map(
		(result.results ?? []).map((row) => [row.stable_user_id, row.username]),
	)
}

export type MappingPreview = {
	usable: (packageId: string) => Promise<Array<UsableCredential>>
	includesPick: (credential: UsableCredential) => boolean
}

export async function loadPackageMappingScope(input: {
	env: Env
	baseUrl: string
	request: RequestContext
	actorPersonalOrgId?: OwnerId
	savedPackage: SavedPackageRecord
	canManage: boolean
	preview?: MappingPreview
}): Promise<PackageMappingScope> {
	const actorId = input.request.actor?.userId
	if (!actorId) {
		throw new Error('Package credentials are only available to a person.')
	}
	const { savedPackage } = input
	const [preferences, needs, usable, triggers, pendingLegacyMigrationKeys] =
		await Promise.all([
			packagePreferences(input.env.APP_DB, input.request, savedPackage.id),
			loadPublishedCredentialNeeds({
				env: input.env,
				userId: savedPackage.userId,
				sourceId: savedPackage.sourceId,
				request: input.request,
			}).then(savedCredentialNeeds),
			input.preview?.usable(savedPackage.id) ??
				listUsableCredentials({
					env: input.env,
					request: input.request,
					packageId: savedPackage.id,
					actorPersonalOrgId: input.actorPersonalOrgId,
				}),
			listDeclaredTriggers({
				env: input.env,
				baseUrl: input.baseUrl,
				savedPackage,
			}),
			loadLegacyMigrationApprovalKeys({
				db: input.env.APP_DB,
				orgId: savedPackage.userId,
				packageId: savedPackage.id,
			}),
		])
	const pendingWebhookEnablementIds = triggers.some(
		(trigger) => trigger.kind === 'webhook' && trigger.instanceId !== null,
	)
		? await listPendingWebhookEnablementIds({
				db: input.env.APP_DB,
				orgId: savedPackage.userId,
				packageId: savedPackage.id,
				actorId,
			})
		: new Map<string, string>()
	const ownEnablementIds = triggers.flatMap((trigger) =>
		// One person may hold several enablements of the same trigger (cron,
		// subscription, or inbound-email senders). Load every one of theirs so
		// each instance's mapping is visible and editable.
		trigger.enablements
			.filter((enablement) => String(enablement.enablerUserId) === actorId)
			.map((enablement) => enablement.id),
	)
	ownEnablementIds.push(...pendingWebhookEnablementIds.values())
	const hasWebhookSecrets = triggers.some(
		(trigger) => trigger.webhookSecretNeedKeys?.length,
	)
	const [eligibleIds, { rows, usernames }, isPublisher] = await Promise.all([
		mapWithConcurrency(
			hasWebhookSecrets
				? usable.filter(
						(credential) =>
							credential.scope === 'org' &&
							(!input.preview || input.preview.includesPick(credential)),
					)
				: [],
			8,
			async ({ id }) => {
				const eligible = await canResolveMappedWebhookSecret({
					env: input.env,
					orgId: savedPackage.userId,
					packageId: savedPackage.id,
					credentialId: id,
				})
				return eligible ? id : null
			},
		),
		loadCredentialMappings({
			db: input.env.APP_DB,
			orgId: savedPackage.userId,
			packageId: savedPackage.id,
			personId: actorId,
			enablementIds: ownEnablementIds,
			includeInvalid: true,
		}).then(async (rows) => ({
			rows,
			usernames: await loadUsernames(
				input.env.APP_DB,
				rows.map((row) => row.updatedByUserId ?? ''),
			),
		})),
		needs.some((need) => need.supplier === 'publisher') &&
			isRecordedCredentialPublisher({
				db: input.env.APP_DB,
				orgId: savedPackage.userId,
				packageId: savedPackage.id,
				personId: actorId,
			}),
	])
	return {
		env: input.env,
		baseUrl: input.baseUrl,
		request: input.request,
		actorId,
		preferences,
		pendingWebhookEnablementIds,
		actorPersonalOrgId: input.actorPersonalOrgId,
		savedPackage,
		canManage: input.canManage,
		isPublisher,
		pendingLegacyMigrationKeys,
		needs,
		usable,
		webhookSecretCandidates: new Set(
			eligibleIds.filter((id): id is string => id !== null),
		),
		triggers,
		rows,
		usernames,
	}
}

function webhookSecretTriggerNames(scope: PackageMappingScope, key: string) {
	return [
		...new Set(
			scope.triggers
				.filter(
					(trigger) =>
						trigger.kind === 'webhook' &&
						trigger.webhookSecretNeedKeys?.includes(key),
				)
				.map((trigger) => trigger.name),
		),
	]
}

export function isWebhookSecretMapping(
	scope: PackageMappingScope,
	key: string,
	target: 'org' | 'mine' | 'enablement',
	trigger?: Pick<DeclaredTrigger, 'kind' | 'name'> | null,
) {
	if (target === 'mine') return false
	const names = webhookSecretTriggerNames(scope, key)
	return target === 'org'
		? names.length > 0
		: trigger?.kind === 'webhook' && names.includes(trigger.name)
}

export function toCredentialRef(credential: UsableCredential): CredentialRef {
	return {
		id: credential.id,
		name: credential.name,
		scope: credential.scope,
		kind: credential.kind,
	}
}

/** Kinds that can fill a need: its own, or any fetch-capable kind without one. */
export function needAcceptsKind(
	needKind: CredentialKind | null | undefined,
	kind: CredentialKind,
) {
	return needKind == null
		? (fetchCapableCredentialKinds as ReadonlyArray<CredentialKind>).includes(
				kind,
			)
		: needKind === kind
}

/** A provider matches when both sides have one and they agree. */
export function needAcceptsProvider(
	needProvider: string,
	provider: string | null,
) {
	return provider === null || provider === needProvider
}

export function findStoredRow(
	scope: PackageMappingScope,
	needKey: string,
	target: CredentialMappingRowTarget,
): CredentialMappingRow | null {
	return (
		scope.rows.find((row) => {
			if (row.needKey !== needKey || row.invalidIds) return false
			switch (target.target) {
				case 'org':
					return row.target.target === 'org'
				case 'mine':
					return row.target.target === 'mine'
				case 'enablement':
					return (
						row.target.target === 'enablement' &&
						row.target.enablementId === target.enablementId
					)
				default: {
					const exhaustive: never = target
					throw new Error(
						`Unhandled mapping target: ${JSON.stringify(exhaustive)}`,
					)
				}
			}
		}) ?? null
	)
}

export function refsForIds(
	scope: PackageMappingScope,
	ids: ReadonlyArray<string>,
): Array<CredentialRef> {
	const byId = new Map(
		scope.usable.map((credential) => [credential.id, credential]),
	)
	return ids.flatMap((id) => {
		const credential = byId.get(id)
		return credential ? [toCredentialRef(credential)] : []
	})
}

function storedView(
	scope: PackageMappingScope,
	row: CredentialMappingRow | null,
	trigger?: Pick<DeclaredTrigger, 'kind' | 'name'>,
): StoredCredentialMapping | null {
	if (!row) return null
	const usableIds = new Set(
		scope.usable
			.filter(
				({ id }) =>
					!isWebhookSecretMapping(
						scope,
						row.needKey,
						row.target.target,
						trigger,
					) || scope.webhookSecretCandidates?.has(id),
			)
			.map(({ id }) => id),
	)
	const username = row.updatedByUserId
		? scope.usernames.get(row.updatedByUserId)
		: undefined
	return {
		credentials: refsForIds(
			scope,
			row.credentialIds.filter((id) => usableIds.has(id)),
		),
		unusableIds: row.credentialIds.filter((id) => !usableIds.has(id)),
		updatedAt: row.updatedAt,
		updatedBy: username ? { username } : null,
	}
}

export function effectiveMapping(
	scope: PackageMappingScope,
	need: SavedCredentialNeed,
	input: {
		trigger: CredentialMappingRow | null
		triggerRef?: Pick<DeclaredTrigger, 'kind' | 'name'>
		createUrl: string
	},
): EffectiveCredentialMapping {
	const layer = (target: CredentialMappingRowTarget) =>
		findStoredRow(scope, need.key, target)?.credentialIds ?? null
	const usable = scope.usable
	const stored = resolveStoredMapping({
		trigger: input.trigger?.credentialIds ?? null,
		mine: layer({ target: 'mine', personId: scope.actorId }),
		org: layer({ target: 'org' }),
		usable,
		accepts: (credential, source) =>
			needAcceptsKind(need.kind, credential.kind) &&
			needAcceptsProvider(need.provider, credential.provider) &&
			acceptsPublisherCredential(need, credential, scope.isPublisher, source) &&
			(!isWebhookSecretMapping(
				scope,
				need.key,
				source === 'trigger' ? 'enablement' : source,
				input.triggerRef,
			) ||
				scope.webhookSecretCandidates?.has(credential.id) === true),
	})
	const notReady = (
		status: Exclude<EffectiveCredentialMapping['status'], 'ready'>,
		source: EffectiveCredentialMapping['source'],
		candidates: Array<CredentialRef> = [],
	): EffectiveCredentialMapping => ({
		source,
		status,
		credentials: [],
		candidates,
		createUrl: input.createUrl,
	})
	if (stored) {
		switch (stored.status) {
			case 'ready': {
				const expired = stored.credentials.some(
					(credential) => credential.expired,
				)
				return {
					source: stored.source,
					status: expired ? 'expired' : 'ready',
					credentials: stored.credentials.map(toCredentialRef),
					candidates: [],
					createUrl: null,
				}
			}
			case 'none':
				return notReady('none', stored.source)
			case 'unusable':
				return notReady('unusable', stored.source)
			default: {
				const exhaustive: never = stored
				throw new Error(
					`Unhandled mapping status: ${JSON.stringify(exhaustive)}`,
				)
			}
		}
	}
	if (scope.pendingLegacyMigrationKeys?.has(need.key))
		return notReady('unbound', 'auto')
	const resolution = resolveNeedCandidates(
		need,
		usable.filter((credential) =>
			acceptsPublisherCredential(need, credential, scope.isPublisher),
		),
	)
	const { source, credential } = preferredPick(
		need,
		resolution,
		scope.preferences,
	)
	if (!credential && source !== 'auto') return notReady('unusable', source)
	if (credential) {
		return {
			source,
			status: credential.expired ? 'expired' : 'ready',
			credentials: [toCredentialRef(credential)],
			candidates: [],
			createUrl: null,
		}
	}
	if (resolution.status === 'expired') {
		// autoPick was null: several expired-only matches. Contract allows at
		// most one selected ref unless the need is multiple, so keep them as
		// candidates (Expired alternatives), not a fake multi-selection.
		return {
			source: 'auto',
			status: 'expired',
			credentials: need.multiple
				? resolution.candidates.map(toCredentialRef)
				: [],
			candidates: need.multiple
				? []
				: resolution.candidates.map(toCredentialRef),
			createUrl: null,
		}
	}
	return resolution.status === 'ambiguous'
		? notReady(
				'ambiguous',
				'auto',
				resolution.candidates
					.filter((credential) => !credential.expired)
					.map(toCredentialRef),
			)
		: notReady(
				'unbound',
				'auto',
				resolution.possibleMatches
					.filter((credential) => !credential.expired)
					.map(toCredentialRef),
			)
}

function effectivePendingWebhookMapping(
	scope: PackageMappingScope,
	needKey: string,
	enablementId: string | null,
	createUrl: string,
): EffectiveCredentialMapping {
	const row = selectWebhookSecretNeedMapping(scope.rows, needKey, enablementId)
	const source = !row ? 'none' : row.target.target === 'org' ? 'org' : 'trigger'
	const id = webhookSecretMappingCredentialId(row)
	const credential =
		id && scope.webhookSecretCandidates?.has(id)
			? scope.usable.find((candidate) => candidate.id === id)
			: undefined
	let status: EffectiveCredentialMapping['status'] = 'unbound'
	if (credential) status = credential.expired ? 'expired' : 'ready'
	else if (row)
		status =
			!row.invalidIds && row.credentialIds.length === 0 ? 'none' : 'unusable'
	return {
		source,
		status,
		credentials: credential ? [toCredentialRef(credential)] : [],
		candidates: [],
		createUrl: credential ? null : createUrl,
	}
}

function possibleMatchesOf(
	effective: EffectiveCredentialMapping,
): Pick<PackageCredentialsIncomplete, 'possibleMatches'> {
	return effective.status === 'unbound' && effective.candidates.length > 0
		? { possibleMatches: effective.candidates }
		: {}
}

function isIncomplete(
	status: EffectiveCredentialMapping['status'],
): status is PackageCredentialsIncomplete['status'] {
	// Expired stays bound: package-scope self-refreshing Keys need no owner
	// "Add a credential" path, and user-scope expired also shows as Expired
	// rather than missing (Secrets page already lists them).
	return status === 'unbound' || status === 'ambiguous' || status === 'unusable'
}

export async function needCreateUrls(scope: PackageMappingScope) {
	const urls = await Promise.all(
		scope.needs.map(
			async (need) =>
				[
					need.key,
					await buildNeedCreateUrl({
						db: scope.env.APP_DB,
						baseUrl: scope.baseUrl,
						orgSlug: scope.request.org.slug,
						key: need.key,
						provider: need.provider,
						need,
						packageKodyId: scope.savedPackage.kodyId,
					}),
				] as const,
		),
	)
	return new Map(urls)
}

function lockedToPackage(
	items: ReadonlyArray<CredentialListItem>,
	packageId: string,
) {
	return items.filter(
		(item) =>
			item.packageId === packageId ||
			item.lockedToPackageIds.includes(packageId),
	)
}

/** Build choices for one need, with a separate eligible subset for signing. */
export function buildPackageMappingPickerChoices(
	scope: PackageMappingScope,
	need: SavedCredentialNeed,
): Pick<PackageCredentialNeedView, 'options' | 'webhookSecretOptions'> {
	const triggerNames = webhookSecretTriggerNames(scope, need.key)
	const options = scope.usable
		.filter(
			(credential) =>
				acceptsPublisherCredential(need, credential, scope.isPublisher) &&
				needAcceptsKind(need.kind, credential.kind) &&
				needAcceptsProvider(need.provider, credential.provider),
		)
		.map(toCredentialRef)
	return {
		options,
		...(triggerNames.length
			? {
					webhookSecretOptions: {
						triggerNames,
						credentials: options.filter(({ id }) =>
							scope.webhookSecretCandidates?.has(id),
						),
					},
				}
			: {}),
	}
}

export async function buildPackageCredentialsView(
	scope: PackageMappingScope,
	options: { tab?: PackageCredentialsTab; includePickerChoices?: boolean } = {},
): Promise<PackageCredentialsView> {
	const createUrls = await needCreateUrls(scope)
	const createUrlFor = (key: string) => createUrls.get(key)!
	const incomplete: Array<PackageCredentialsIncomplete> = []
	const needs = scope.needs.map((need): PackageCredentialNeedView => {
		const effective = effectiveMapping(scope, need, {
			trigger: null,
			createUrl: createUrlFor(need.key),
		})
		if (isIncomplete(effective.status)) {
			incomplete.push({
				needKey: need.key,
				where: { type: 'default' },
				status: effective.status,
				...possibleMatchesOf(effective),
			})
		}
		return {
			key: need.key,
			kind: need.kind ?? null,
			provider: need.provider,
			description: need.description,
			multiple: need.multiple,
			...(need.supplier ? { supplier: need.supplier } : {}),
			...(need.supplier === 'executor'
				? { required: need.required ?? true }
				: {}),
			...(need.from ? { from: need.from } : {}),
			defaults: {
				org: storedView(
					scope,
					findStoredRow(scope, need.key, { target: 'org' }),
				),
				mine: storedView(
					scope,
					findStoredRow(scope, need.key, {
						target: 'mine',
						personId: scope.actorId,
					}),
				),
			},
			effective,
			...(options.includePickerChoices === false
				? { options: [] }
				: buildPackageMappingPickerChoices(scope, need)),
			createUrl: createUrlFor(need.key),
		}
	})
	// Group declared triggers by kind and name, including sibling webhook URLs.
	const groupedTriggers = new Map<string, typeof scope.triggers>()
	for (const trigger of scope.triggers) {
		const key = `${trigger.kind}:${trigger.name}`
		const members = groupedTriggers.get(key)
		if (members) members.push(trigger)
		else groupedTriggers.set(key, [trigger])
	}
	const triggerReads = [...groupedTriggers.values()].map(
		async (members): Promise<PackageTriggerView> => {
			const primary = members[0]!
			const merged = {
				...primary,
				instanceId:
					members.find((member) => member.instanceId)?.instanceId ?? null,
				enablements: members.flatMap((member) => member.enablements),
			}
			const { enablement, otherEnabler } = viewerEnablement(
				merged,
				scope.actorId,
			)
			const ref = { kind: primary.kind, name: primary.name }
			const emailTopic =
				primary.kind === 'subscription' &&
				isInboundEmailApprovalTopic(primary.name)
			const ownRows = merged.enablements.filter(
				(row) => String(row.enablerUserId) === scope.actorId,
			)
			const liveOwnCount = ownRows.filter((row) => row.state !== 'off').length
			const mappingRowsFor = (
				enablementId: string | null,
				options: { recordIncomplete: boolean; pendingWebhook?: boolean },
			) =>
				otherEnabler && options.recordIncomplete
					? []
					: scope.needs.map((need) => {
							const override = enablementId
								? findStoredRow(scope, need.key, {
										target: 'enablement',
										enablementId,
										personId: scope.actorId,
									})
								: null
							const createUrl = createUrlFor(need.key)
							const effective = options.pendingWebhook
								? effectivePendingWebhookMapping(
										scope,
										need.key,
										enablementId,
										createUrl,
									)
								: effectiveMapping(scope, need, {
										trigger: override,
										triggerRef: ref,
										createUrl,
									})
							if (
								options.recordIncomplete &&
								enablementId &&
								isIncomplete(effective.status)
							) {
								incomplete.push({
									needKey: need.key,
									where: {
										type: 'trigger',
										trigger: ref,
										// Disambiguate only when the viewer has several live instances.
										...(liveOwnCount > 1 ? { enablementId } : {}),
									},
									status: effective.status,
									...possibleMatchesOf(effective),
								})
							}
							return {
								needKey: need.key,
								override: storedView(scope, override, ref),
								effective,
							}
						})
			const canEditPrimary =
				primary.kind === 'webhook'
					? merged.instanceId !== null && !otherEnabler
					: true
			const labelFor = (row: EnablementRecord) =>
				members.find((member) => member.instanceId === row.instanceId)
					?.instanceLabel ?? null
			const instances: Array<PackageTriggerInstanceView> = otherEnabler
				? enablement
					? [
							{
								enablement: {
									id: enablement.id,
									state: enablement.state,
									enabledByYou: false,
								},
								canEdit: false,
								endpointId:
									primary.kind === 'webhook' ? enablement.instanceId : null,
								instanceLabel: labelFor(enablement),
								mappings: [],
							},
						]
					: []
				: ownRows.map((row) => ({
						enablement: {
							id: row.id,
							state: row.state,
							enabledByYou: true,
							...(emailTopic && row.senderKind
								? {
										emailSender: {
											kind: row.senderKind,
											value: row.senderValue,
											narrowable: isNarrowableEmailCatchAll(row),
										},
									}
								: {}),
						},
						canEdit: canEditPrimary,
						endpointId: primary.kind === 'webhook' ? row.instanceId : null,
						instanceLabel: labelFor(row),
						mappings: mappingRowsFor(row.id, { recordIncomplete: true }),
					}))
			// An off trigger without an instance still shows default need mappings.
			const mappings = otherEnabler
				? []
				: (instances[0]?.mappings ??
					mappingRowsFor(null, { recordIncomplete: false }))
			const hasApprovedOffEnablement =
				(options.tab === undefined || options.tab === 'triggers') &&
				primary.kind === 'webhook' &&
				enablement === null &&
				!otherEnabler &&
				merged.instanceId !== null
					? await hasApprovedOffWebhookEnablement({
							db: scope.env.APP_DB,
							orgId: scope.savedPackage.userId,
							instanceId: merged.instanceId,
							triggerName: primary.name,
							enablerUserId: scope.actorId,
						})
					: false
			return {
				trigger: ref,
				instanceId: merged.instanceId,
				enablement: enablement
					? {
							id: enablement.id,
							state: enablement.state,
							enabledByYou: !otherEnabler,
						}
					: null,
				canEdit: canEditPrimary,
				mappings,
				instances,
				...(primary.kind === 'webhook'
					? {
							pendingWebhooks: members.flatMap((member) => {
								if (!isPendingWebhookSibling(scope, member)) return []
								const needs = new Set(member.webhookSecretNeedKeys)
								if (!needs.size) return []
								return [
									{
										endpointId: member.instanceId,
										instanceLabel: member.instanceLabel ?? null,
										mappings: mappingRowsFor(
											scope.pendingWebhookEnablementIds?.get(
												member.instanceId,
											) ?? null,
											{ recordIncomplete: false, pendingWebhook: true },
										).filter(({ needKey }) => needs.has(needKey)),
									},
								]
							}),
						}
					: {}),
				canAddInstance:
					canEditPrimary && !emailTopic && merged.instanceId !== null,
				...(hasApprovedOffEnablement ? { hasApprovedOffEnablement: true } : {}),
			}
		},
	)
	const [triggers, listed] = await Promise.all([
		Promise.all(triggerReads),
		options.tab === undefined || options.tab === 'credentials'
			? listCredentialsForViewer({
					env: scope.env,
					request: scope.request,
					actorPersonalOrgId: scope.actorPersonalOrgId,
				})
			: [],
	])
	return {
		ok: true,
		package: {
			id: scope.savedPackage.id,
			kodyId: scope.savedPackage.kodyId,
			canManage: scope.canManage,
		},
		needs,
		triggers,
		locked: lockedToPackage(listed, scope.savedPackage.id),
		incomplete,
	}
}
