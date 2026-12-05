/**
 * The one gate every trigger passes before it runs (credentials plan v4,
 * section 3.3). A trigger runs once per on enablement, as that enablement's
 * enabler, and only while the enabler still has access. A trigger nobody
 * turned on runs nothing: there is no run without a person.
 *
 * Lost access pauses the enablement. The next matching event rechecks access,
 * but an inactive-profile pause requires turning the enablement on again.
 * Permission-read errors propagate instead of being recorded as access loss.
 */
import {
	isOrgPermission,
	isOrgGrantResourceType,
	orgPermissions,
	type OrgPermission,
} from '@kody-internal/shared/org-permissions.ts'
import type { PersonId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	withoutDerivedAccessCache,
	withoutUnifiedPermissionLegacyFloor,
	withSimulatedAccessForRequest,
	type CompiledAccess,
} from '#worker/authorization/access-compile.ts'
import {
	checkPermission,
	computeEffectivePermissions,
	type EffectivePermissions,
	type OrgResource,
} from '#worker/authorization/authorize.ts'
import {
	findCredentialIdsByLegacyName,
	getOrgCredential,
	isLegacyNamedCredentialTarget,
} from '#worker/credentials/credential-ids.ts'
import { loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import {
	deriveRequestContext,
	type EnablementRun,
} from '#worker/request-context/request-context.ts'
import {
	getSecretProviderBinding,
	normalizeProviderId,
} from '#mcp/secrets/secret-providers/service.ts'
import {
	checkEnablementMappedCredentials,
	isEnablementMappingPause,
	loadTriggerPicksForEnablements,
} from './credential-mapping-pause.ts'
import { vaultPauseResourceType } from './pause-on-denial.ts'
import {
	listEnablementsForInstance,
	listEnablementsForOrg,
	pageEnablementsForPermissionBackfill,
	pauseEnablement,
	resumeEnablement,
	type EnablementPauseInput,
} from './repo.ts'
import {
	enablementMatchesInboundSender,
	type InboundSenderMatch,
} from './sender-match.ts'
import type {
	EnablementPause,
	EnablementRecord,
	EnablementTriggerKind,
} from './types.ts'

export type EnablementTrigger = {
	kind: EnablementTriggerKind
	/** Job id, subscribing package id, or webhook endpoint id. */
	instanceId: string
	/** The topic, for subscriptions. */
	triggerName?: string
}

export type EnablementSkipReason =
	/** Paused before this event, or paused by this event's access check. */
	| 'paused'
	/**
	 * Not an enabler this event may reach (run-raised, emailed, and admin
	 * events).
	 */
	| 'other_enabler'
	/** The inbound sender does not match this enablement's sender rule. */
	| 'sender'
	/** The event is about something the enabler cannot see. */
	| 'audience'

export type EnablementSkip = {
	enablementId: string
	enablerUserId: PersonId
	reason: EnablementSkipReason
}

export type EnablementRunPlan = {
	runs: Array<EnablementRun>
	skipped: Array<EnablementSkip>
	/** Each run's enabler access, checked for this event, by run id. */
	access?: Map<string, EffectivePermissions>
}

/**
 * What an org-wide event is about, for the audience rule. `resource: null`
 * without an org permission is an org administration event without a
 * grantable target (for example an ad hoc run with no package or job).
 */
export type EnablementAudience = {
	resource: Pick<OrgResource, 'type' | 'id'> | null
	/**
	 * An org-level permission that lets the enabler see the event instead,
	 * for things that are not a grantable resource (org membership).
	 */
	orgPermission?: OrgPermission
}

/**
 * Whether an enabler with `access` may receive an event about `audience`:
 * like `canSeeResource`, any permission on the resource counts, since there
 * is no implied hierarchy (write-only still sees it).
 */
export function enablerCanSee(
	access: EffectivePermissions,
	audience: EnablementAudience,
): boolean {
	if (audience.orgPermission) {
		return checkPermission(access, audience.orgPermission).allowed
	}
	if (!audience.resource) return access.isOwner || access.isAdmin === true
	const resource: OrgResource = { ...audience.resource, orgId: access.orgId }
	const families: ReadonlyArray<string> =
		resource.type === 'credential' ? ['secret', 'integration'] : [resource.type]
	return orgPermissions.some((permission) => {
		const [family, action] = permission.split(':')
		return (
			families.includes(family ?? '') &&
			action !== 'create' &&
			checkPermission(access, permission, resource).allowed
		)
	})
}

type EnablerRow = { stable_user_id: string; username: string }

async function loadLiveEnabler(db: D1Database, userId: string) {
	return await db
		.prepare(
			`SELECT stable_user_id, username FROM users
			 WHERE stable_user_id = ? AND deleted_at IS NULL
			   AND deleting_at IS NULL AND suspended_at IS NULL`,
		)
		.bind(userId)
		.first<EnablerRow>()
}

/**
 * What a credential pause waits on. The credential's stable id while it is
 * still live; once soft-deleted, its name resolves now (by name), so a
 * grant on a deleted credential never resumes the enablement. A vault
 * binding, or an id whose row is gone (vault bindings are hard-deleted), has
 * no name lane. A vault that had no binding resolves its provider id to the
 * live binding now. A name that still names nothing only org-wide holders
 * pass, and a name that names two integrations resumes on Use of
 * either.
 */
async function storedPauseResource(
	db: D1Database,
	enablement: EnablementRecord,
): Promise<{
	permission: OrgPermission
	resources: Array<OrgResource>
} | null> {
	const pause = enablement.pause
	if (pause?.reason !== 'credential_access') return null
	if (!isOrgPermission(pause.permission)) return null
	if (pause.credentialId) {
		const credential = await getOrgCredential(
			db,
			enablement.orgId,
			pause.credentialId,
		)
		if (!credential || credential.live || credential.kind === 'vault') {
			return {
				permission: pause.permission,
				resources: [
					{
						type: 'credential',
						id: credential?.live ? pause.credentialId : '',
						orgId: enablement.orgId,
					},
				],
			}
		}
	}
	if (!pause.resourceId) return null
	if (pause.resourceType === vaultPauseResourceType) {
		const binding = await getSecretProviderBinding(db, {
			userId: enablement.orgId,
			providerId: normalizeProviderId(pause.resourceId),
		})
		return {
			permission: pause.permission,
			resources: [
				{
					type: 'credential',
					id: binding?.credentialId ?? '',
					orgId: enablement.orgId,
				},
			],
		}
	}
	if (isLegacyNamedCredentialTarget(pause.resourceType)) {
		const credentialIds = await findCredentialIdsByLegacyName(
			db,
			enablement.orgId,
			{ type: pause.resourceType, name: pause.resourceId },
		)
		return {
			permission: pause.permission,
			resources: (credentialIds.length > 0 ? credentialIds : ['']).map(
				(id) => ({ type: 'credential', id, orgId: enablement.orgId }),
			),
		}
	}
	if (!isOrgGrantResourceType(pause.resourceType)) return null
	return {
		permission: pause.permission,
		resources: [
			{
				type: pause.resourceType,
				id: pause.resourceId,
				orgId: enablement.orgId,
			},
		],
	}
}

type AccessCheck =
	| { ok: true; run: EnablementRun; access: EffectivePermissions }
	| { ok: false; pause: EnablementPauseInput | null }

/** Reconstruct the enabler's request context; permission checks are separate. */
export async function loadEnablementRunIdentity(
	db: D1Database,
	enablement: EnablementRecord,
) {
	const enabler = await loadLiveEnabler(db, enablement.enablerUserId)
	const binding = enabler
		? await loadOrgBindingForOrg(db, enablement.enablerUserId, enablement.orgId)
		: null
	if (!enabler || !binding) {
		return null
	}
	const run: EnablementRun = {
		id: enablement.id,
		enabler: {
			userId: enablement.enablerUserId,
			username: enabler.username,
		},
		role: binding.role,
		scopes: enablement.enablerScopes,
		profileId: enablement.enablerProfileId,
	}
	const request = deriveRequestContext({
		user: run.enabler,
		source: {
			kind: 'platform-event',
			sourceId: enablement.id,
			enablement: run,
		},
		orgBinding: binding,
	})
	return { request, run }
}

async function checkEnablerAccess(input: {
	env: Env
	enablement: EnablementRecord
	packageResource: OrgResource
	referenceAccess?: CompiledAccess
	credentialIds?: Set<string>
	triggerPicks?: Parameters<
		typeof checkEnablementMappedCredentials
	>[0]['triggerPicks']
}): Promise<AccessCheck> {
	const { enablement } = input
	const db = input.env.APP_DB
	const identity = await loadEnablementRunIdentity(db, enablement)
	if (!identity) return { ok: false, pause: { reason: 'org_access' } }
	const { request, run } = identity
	const check = () => checkBoundEnablerAccess({ ...input, request, run })
	return input.referenceAccess
		? withSimulatedAccessForRequest(request, input.referenceAccess, check)
		: check()
}

async function checkBoundEnablerAccess(
	input: Parameters<typeof checkEnablerAccess>[0] &
		NonNullable<Awaited<ReturnType<typeof loadEnablementRunIdentity>>>,
): Promise<AccessCheck> {
	const { enablement, request, run } = input
	const db = input.env.APP_DB
	// A profile chain never comes back once revoked or expired, so a
	// profile pause never lifts here: an active credential must turn it on.
	if (enablement.pause?.reason === 'profile_inactive') {
		return { ok: false, pause: null }
	}
	const access = await computeEffectivePermissions({ env: input.env, request })
	if (access.profileChain?.inactive) {
		return {
			ok: false,
			pause: {
				reason: 'profile_inactive',
				resourceType: 'profile',
				resourceId: access.profileChain.inactive.id,
			},
		}
	}
	const packageDecision = checkPermission(
		access,
		'package:execute',
		input.packageResource,
	)
	if (!packageDecision.allowed) {
		return {
			ok: false,
			pause: {
				reason: 'package_access',
				permission: 'package:execute',
				resourceType: input.packageResource.type,
				resourceId: input.packageResource.id,
			},
		}
	}
	// A run-time credential pause stays authoritative: a mapping pause must
	// not replace it, or fixing the mapping would resume a still-blocked run.
	const stored = isEnablementMappingPause(enablement.pause)
		? null
		: await storedPauseResource(db, enablement)
	if (stored) {
		for (const resource of stored.resources)
			if (resource.id) input.credentialIds?.add(resource.id)
		// Still blocked on the same credential: stay paused as is.
		const allowed = stored.resources.some(
			(resource) =>
				checkPermission(access, stored.permission, resource).allowed,
		)
		if (!allowed) return { ok: false, pause: null }
	}
	const mappingPause = await checkEnablementMappedCredentials({
		env: input.env,
		request,
		enablement,
		credentialIds: input.credentialIds,
		triggerPicks: input.triggerPicks,
	})
	if (mappingPause) return { ok: false, pause: mappingPause }
	const profileChain = access.profileChain?.layers
		.map((layer) => layer.id)
		.reverse()
	return {
		ok: true,
		run: profileChain?.length ? { ...run, profileChain } : run,
		access,
	}
}

/**
 * Check each non-off enablement under its persisted run identity without
 * dispatching an event or updating enablement state. Sender and audience
 * filters need a particular event and are not part of this check.
 */
export async function checkEnablementContinuity(input: {
	env: Env
	orgId: string
	referenceAccess?: (userId: string) => Promise<CompiledAccess>
}) {
	return withoutDerivedAccessCache(() => loadEnablementContinuity(input))
}

export async function verifyEnablementPermissionPage(
	env: Env,
	orgId: string,
	after: string,
) {
	const enablements = await pageEnablementsForPermissionBackfill(
		env.APP_DB,
		orgId,
		after,
	)
	const picks = await loadTriggerPicksForEnablements(
		env.APP_DB,
		orgId,
		enablements,
	)
	const failures: Array<{ id: string; credential: boolean }> = []
	for (const enablement of enablements) {
		const args = {
			env,
			enablement,
			packageResource: {
				type: 'package' as const,
				id: enablement.packageId,
				orgId: enablement.orgId,
			},
			triggerPicks: picks.get(enablement.id) ?? [],
		}
		const legacy = await withoutDerivedAccessCache(() =>
			checkEnablerAccess(args),
		)
		if (!legacy.ok) continue
		const strict = await withoutUnifiedPermissionLegacyFloor(() =>
			checkEnablerAccess(args),
		)
		if (!strict.ok)
			failures.push({
				id: enablement.id,
				credential: isEnablementMappingPause(strict.pause),
			})
	}
	return { failures, next: enablements.at(-1)?.id ?? null }
}

async function loadEnablementContinuity(
	input: Parameters<typeof checkEnablementContinuity>[0],
) {
	const enablements = await listEnablementsForOrg({
		db: input.env.APP_DB,
		orgId: input.orgId,
	})
	const report = []
	for (const enablement of enablements) {
		const args = {
			env: input.env,
			enablement,
			packageResource: {
				type: 'package' as const,
				id: enablement.packageId,
				orgId: enablement.orgId,
			},
		}
		const credentialIds = new Set<string>()
		const legacy =
			input.referenceAccess &&
			(await checkEnablerAccess({
				...args,
				referenceAccess: await input.referenceAccess(enablement.enablerUserId),
				credentialIds,
			}))
		const check = await checkEnablerAccess({ ...args, credentialIds })
		const pause = check.ok ? null : (check.pause ?? enablement.pause)
		report.push({
			id: enablement.id,
			enablerUserId: enablement.enablerUserId,
			triggerKind: enablement.triggerKind,
			state: enablement.state,
			eligible: check.ok,
			legacyEligible: legacy?.ok ?? null,
			change:
				!legacy || legacy.ok === check.ok
					? ('unchanged' as const)
					: legacy.ok
						? ('lost' as const)
						: ('gained' as const),
			packageId: enablement.packageId,
			instanceId: enablement.instanceId,
			credentialIds: [...credentialIds].sort(),
			pause: pause && {
				reason: pause.reason,
				permission: pause.permission ?? null,
				resourceType: pause.resourceType ?? null,
				resourceId: pause.resourceId ?? null,
				credentialId: pause.credentialId ?? null,
			},
		})
	}
	return report
}

function samePause(
	stored: EnablementPause | null,
	next: EnablementPauseInput,
): boolean {
	return (
		stored !== null &&
		stored.reason === next.reason &&
		stored.permission === (next.permission ?? null) &&
		stored.resourceType === (next.resourceType ?? null) &&
		stored.resourceId === (next.resourceId ?? null) &&
		stored.credentialId === (next.credentialId ?? null)
	)
}

/**
 * Decide which enablements of `trigger` run for one event, pausing the ones
 * whose enabler lost access and resuming the ones whose access is back.
 *
 * - `onlyEnablerId`: events raised by a run reach only that person's
 *   enablements.
 * - `enablerIds`: only enablements turned on by one of these people run
 *   (admin events: current site admins).
 * - `inboundSender`: inbound email skips enablements whose sender rule does
 *   not match. A null sender kind never matches. Checked before access, so
 *   a non-matching row is not paused.
 * - `audience`: the audience rule for org-wide topics. An enabler who cannot
 *   see what the event is about is skipped without pausing.
 */
export async function planEnablementRuns(input: {
	env: Env
	orgId: string
	packageId: string
	trigger: EnablementTrigger
	onlyEnablerId?: string | null
	enablerIds?: ReadonlyArray<string>
	inboundSender?: InboundSenderMatch
	audience?: EnablementAudience | null
}): Promise<EnablementRunPlan> {
	const db = input.env.APP_DB
	const enablements = await listEnablementsForInstance({
		db,
		orgId: input.orgId,
		triggerKind: input.trigger.kind,
		instanceId: input.trigger.instanceId,
		triggerName: input.trigger.triggerName,
	})
	const runs: Array<EnablementRun> = []
	const skipped: Array<EnablementSkip> = []
	const access = new Map<string, EffectivePermissions>()
	const enablerIds = input.enablerIds ? new Set(input.enablerIds) : null
	for (const enablement of enablements) {
		const skip = (reason: EnablementSkipReason) =>
			skipped.push({
				enablementId: enablement.id,
				enablerUserId: enablement.enablerUserId,
				reason,
			})
		if (
			(input.onlyEnablerId &&
				String(enablement.enablerUserId) !== String(input.onlyEnablerId)) ||
			(enablerIds && !enablerIds.has(String(enablement.enablerUserId)))
		) {
			skip('other_enabler')
			continue
		}
		if (
			input.inboundSender &&
			!enablementMatchesInboundSender({
				senderKind: enablement.senderKind,
				senderValue: enablement.senderValue,
				match: input.inboundSender,
			})
		) {
			skip('sender')
			continue
		}
		const check = await checkEnablerAccess({
			env: input.env,
			enablement,
			packageResource: {
				type: 'package',
				id: input.packageId,
				orgId: enablement.orgId,
			},
		})
		if (!check.ok) {
			// A paused enablement whose cause changed gets the current cause, so
			// Waiting names what to fix now.
			if (
				check.pause &&
				(enablement.state === 'on' || !samePause(enablement.pause, check.pause))
			) {
				await pauseEnablement({
					db,
					orgId: input.orgId,
					id: enablement.id,
					pause: check.pause,
					replace: true,
				})
			}
			skip('paused')
			continue
		}
		if (enablement.state === 'paused') {
			await resumeEnablement({ db, orgId: input.orgId, id: enablement.id })
		}
		if (input.audience && !enablerCanSee(check.access, input.audience)) {
			skip('audience')
			continue
		}
		runs.push(check.run)
		access.set(check.run.id, check.access)
	}
	return { runs, skipped, access }
}
