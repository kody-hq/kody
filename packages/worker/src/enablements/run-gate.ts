import { isProductionRuntime } from '#app/deployment-env.ts'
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
	isResourceCreationPermission,
	isOrgPermission,
	isOrgGrantResourceType,
	orgPermissions,
	type OrgPermission,
} from '@kody-internal/shared/org-permissions.ts'
import type { PersonId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	checkPermission,
	computeEffectivePermissions,
	type EffectivePermissions,
	hasOwnerAuthority,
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
} from '#worker/secrets/secret-providers/service.ts'
import {
	checkEnablementMappedCredentials,
	isEnablementMappingPause,
} from './credential-mapping-pause.ts'
import { vaultPauseResourceType } from './pause-on-denial.ts'
import {
	getEnablementById,
	isCurrentEnablement,
	listEnablementsForInstance,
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

type EnablementSkipReason =
	/** The trigger changed while the event was being planned or delivered. */
	| 'changed'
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
	/** Recheck just before dispatch, including after an earlier run awaited. */
	isCurrent?: (run: EnablementRun) => Promise<boolean>
	/** Each run's enabler access, checked for this event, by run id. */
	access?: Map<string, EffectivePermissions>
}

/**
 * What an org-wide event is about, for the audience rule. `resource: null`
 * is something only Owners see (an ad hoc run with no package or job).
 */
export type EnablementAudience =
	| {
			resource: Pick<OrgResource, 'type' | 'id'> | null
			/** Org-level access to events such as membership changes. */
			orgPermission?: OrgPermission
			resourcePermission?: never
	  }
	| {
			/** Require this permission on the exact resource, even for Owners. */
			resource: OrgResource
			resourcePermission: OrgPermission
			/** Do not backfill queued events into a newly enabled subscription. */
			enabledBy?: string
			/** Recheck the resource and its audience just before each invocation. */
			resourceIsLiveFor?: (
				personId: PersonId,
				profileId: string | null,
			) => Promise<boolean>
			orgPermission?: never
	  }

/**
 * Whether an enabler with `access` may receive an event about `audience`:
 * unless a specific permission is required, any permission on the resource
 * counts, since there is no implied hierarchy (write-only still sees it).
 */
export function enablerCanSee(
	access: EffectivePermissions,
	audience: EnablementAudience,
): boolean {
	if (audience.resourcePermission) {
		return checkPermission(
			access,
			audience.resourcePermission,
			audience.resource,
		).allowed
	}
	if (hasOwnerAuthority(access)) return true
	if (audience.orgPermission) {
		return checkPermission(access, audience.orgPermission).allowed
	}
	if (!audience.resource) return false
	const resource: OrgResource = { ...audience.resource, orgId: access.orgId }
	const families: ReadonlyArray<string> =
		resource.type === 'credential' ? ['secret', 'integration'] : [resource.type]
	return orgPermissions.some((permission) => {
		const [family] = permission.split(':')
		return (
			families.includes(family ?? '') &&
			!isResourceCreationPermission(permission) &&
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
 * live binding now. A name that still names nothing only Owners and org-wide
 * holders pass, and a name that names two integrations resumes on Use of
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
		revision: enablement.revision,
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
}): Promise<AccessCheck> {
	const { enablement } = input
	const db = input.env.APP_DB
	const identity = await loadEnablementRunIdentity(db, enablement)
	if (!identity) return { ok: false, pause: { reason: 'org_access' } }
	const { request, run } = identity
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

/** A different event may already have resumed this exact pause. Do not
 * follow a rebind, replacement, or another off/on cycle into its new run. */
function isSameResumedTrigger(
	before: EnablementRecord,
	after: EnablementRecord,
) {
	return (
		after.state === 'on' &&
		after.revision === before.revision + 1 &&
		after.enabledAt === before.enabledAt &&
		after.packageId === before.packageId &&
		after.triggerKind === before.triggerKind &&
		after.instanceId === before.instanceId &&
		after.triggerName === before.triggerName &&
		after.senderKind === before.senderKind &&
		after.senderValue === before.senderValue &&
		after.enablerUserId === before.enablerUserId &&
		after.enablerProfileId === before.enablerProfileId &&
		JSON.stringify(after.enablerScopes) === JSON.stringify(before.enablerScopes)
	)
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
	const instance = {
		db,
		orgId: input.orgId,
		triggerKind: input.trigger.kind,
		instanceId: input.trigger.instanceId,
		triggerName: input.trigger.triggerName,
	}
	const enablements = await listEnablementsForInstance(instance)
	const packagePaused = async () =>
		isProductionRuntime(input.env) &&
		(await db
			.prepare(
				'SELECT 1 FROM saved_packages WHERE id = ? AND user_id = ? AND jobs_paused_at IS NOT NULL AND deleted_at IS NULL',
			)
			.bind(input.packageId, input.orgId)
			.first())
	if (enablements.length && (await packagePaused())) {
		return {
			runs: [],
			skipped: enablements.map((row) => ({
				enablementId: row.id,
				enablerUserId: row.enablerUserId,
				reason: 'paused',
			})),
		}
	}
	const runs: Array<EnablementRun> = []
	const skipped: Array<EnablementSkip> = []
	const access = new Map<string, EffectivePermissions>()
	const enablerIds = input.enablerIds ? new Set(input.enablerIds) : null
	const checkRow = (row: EnablementRecord) =>
		checkEnablerAccess({
			env: input.env,
			enablement: row,
			packageResource: {
				type: 'package',
				id: input.packageId,
				orgId: row.orgId,
			},
		})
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
		if (
			input.audience?.resourcePermission &&
			input.audience.enabledBy &&
			!(
				Date.parse(enablement.enabledAt) <= Date.parse(input.audience.enabledBy)
			)
		) {
			skip('audience')
			continue
		}
		let check = await checkRow(enablement)
		if (!check.ok) {
			// A paused enablement whose cause changed gets the current cause, so
			// Waiting names what to fix now.
			if (
				check.pause &&
				(enablement.state === 'on' || !samePause(enablement.pause, check.pause))
			) {
				const paused = await pauseEnablement({
					db,
					orgId: input.orgId,
					id: enablement.id,
					expectedRevision: enablement.revision,
					pause: check.pause,
					replace: true,
				})
				if (!paused) {
					skip('changed')
					continue
				}
			}
			skip('paused')
			continue
		}
		if (enablement.state === 'paused') {
			const resumed = await resumeEnablement({
				db,
				orgId: input.orgId,
				id: enablement.id,
				expectedRevision: enablement.revision,
			})
			if (resumed) {
				// This write advances the revision once. Do not adopt any later edit.
				check.run.revision = enablement.revision + 1
			} else {
				const current = await getEnablementById({
					db,
					orgId: input.orgId,
					id: enablement.id,
				})
				if (!current || !isSameResumedTrigger(enablement, current)) {
					skip('changed')
					continue
				}
				check = await checkRow(current)
				if (!check.ok) {
					skip('changed')
					continue
				}
			}
		}
		if (input.audience && !enablerCanSee(check.access, input.audience)) {
			skip('audience')
			continue
		}
		runs.push(check.run)
		access.set(check.run.id, check.access)
	}
	// Checking other enablers can take long enough for any earlier result to
	// change. Re-read the instance once rather than once per planned run.
	if (!runs.length) return { runs, skipped, access }
	const live = new Map(
		(await listEnablementsForInstance(instance))
			.filter((row) => row.state === 'on')
			.map((row) => [row.id, row.revision]),
	)
	const paused = await packagePaused()
	const current = runs.filter((run) => {
		if (!paused && live.has(run.id) && live.get(run.id) === run.revision)
			return true
		access.delete(run.id)
		skipped.push({
			enablementId: run.id,
			enablerUserId: run.enabler.userId,
			reason: 'changed',
		})
		return false
	})
	return {
		runs: current,
		skipped,
		access,
		async isCurrent(run) {
			if (run.revision === undefined || (await packagePaused())) return false
			const key = { db, orgId: input.orgId, id: run.id }
			const audience = input.audience
			if (!audience?.resourcePermission)
				return isCurrentEnablement({ ...key, revision: run.revision })
			// Grants and room membership can change while another handler runs,
			// without changing the next enablement's revision.
			const row = await getEnablementById(key)
			if (row?.state !== 'on' || row.revision !== run.revision) return false
			if (enablements.length > 1) {
				const fresh = await checkRow(row)
				if (
					!fresh.ok ||
					fresh.run.role !== run.role ||
					!enablerCanSee(fresh.access, audience)
				)
					return false
				access.set(run.id, fresh.access)
			}
			return audience.resourceIsLiveFor
				? audience.resourceIsLiveFor(run.enabler.userId, run.profileId ?? null)
				: true
		},
	}
}
