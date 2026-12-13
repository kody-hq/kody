import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import {
	defaultFeatureFlagAudience,
	isFeatureFlagAudience,
} from '#universal/feature-flags/audiences.ts'
import {
	evaluateFlagState,
	isMissingFeatureFlagsTable,
} from '#worker/feature-flags/service.ts'
import {
	getFeatureFlagDefaultAudience,
	getFeatureFlagDefinition,
	packageCredentialSuppliersFlagKey,
} from '#universal/feature-flags/registry.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import { andActiveOrgSql } from '#worker/soft-delete/live-sql.ts'

const enabledByRequest = new WeakMap<object, Map<string, Promise<boolean>>>()

type SupplierFlagRow = {
	owner_id: number | null
	experiments_opt_in: number | null
	user_enabled: number | null
	org_enabled: number | null
	global_enabled: number | null
	rollout_percent: number | null
	audience: string | null
}

export function packageCredentialSuppliersFlagSql(
	orgId: string,
	flagKey: string,
) {
	return `(SELECT json_object(
			'owner_id', flag_owner.id, 'experiments_opt_in', flag_owner.experiments_opt_in,
			'user_enabled', user_flag.enabled, 'org_enabled', org_flag.enabled,
			'global_enabled', global_flag.enabled, 'rollout_percent', global_flag.rollout_percent,
			'audience', global_flag.audience
		)
		FROM (SELECT 1)
		LEFT JOIN users flag_owner ON flag_owner.id = (
			SELECT u.id FROM org_memberships m
			JOIN users u ON u.stable_user_id = m.user_id
			WHERE m.org_id = ${orgId} AND m.role = 'owner'
				AND m.deleted_at IS NULL AND u.deleted_at IS NULL
			ORDER BY u.id LIMIT 1
		)
		LEFT JOIN feature_flags global_flag ON global_flag.key = ${flagKey}
		LEFT JOIN feature_flag_user_overrides user_flag
			ON user_flag.flag_key = ${flagKey} AND user_flag.user_id = flag_owner.id
		LEFT JOIN orgs flag_org
			ON flag_org.id = ${orgId} AND flag_owner.id IS NOT NULL${andActiveOrgSql('flag_org')}
		LEFT JOIN feature_flag_org_overrides org_flag
			ON org_flag.flag_key = ${flagKey} AND org_flag.org_id = flag_org.id)`
}

function evaluatePackageCredentialSuppliersFlag(value: string) {
	const row = JSON.parse(value) as SupplierFlagRow
	const key = packageCredentialSuppliersFlagKey
	return evaluateFlagState({
		key,
		rolloutSubject: row.owner_id,
		overrideEnabled: row.user_enabled === null ? null : row.user_enabled === 1,
		orgEnabled: row.org_enabled === null ? null : row.org_enabled === 1,
		global:
			row.global_enabled === null
				? null
				: {
						enabled: row.global_enabled === 1,
						rolloutPercent: row.rollout_percent,
						audience: isFeatureFlagAudience(row.audience)
							? row.audience
							: defaultFeatureFlagAudience,
					},
		defaultEnabled: getFeatureFlagDefinition(key).defaultEnabled,
		defaultAudience: getFeatureFlagDefaultAudience(key),
		experimentsOptIn: row.experiments_opt_in === 1,
	}).enabled
}

async function evaluateForOrg(input: {
	db: D1Database
	orgId: string
}): Promise<boolean> {
	try {
		const row = await input.db
			.prepare(
				`WITH flag_input(org_id, flag_key) AS (VALUES (?, ?))
				 SELECT ${packageCredentialSuppliersFlagSql('flag_input.org_id', 'flag_input.flag_key')} AS flag
				 FROM flag_input`,
			)
			.bind(input.orgId, packageCredentialSuppliersFlagKey)
			.first<{ flag: string }>()
		return row === null
			? false
			: evaluatePackageCredentialSuppliersFlag(row.flag)
	} catch (error) {
		if (isMissingFeatureFlagsTable(error)) return false
		throw error
	}
}

/**
 * How long one org's supplier-flag answer is reused across requests. Same
 * 15 s window as `callerFeatureFlagEvaluationTtlMs` and the package freshness
 * tier, so a flag flip reaches package apps within one freshness window.
 */
export const packageCredentialSuppliersFlagTtlMs = 15_000

/**
 * The answer depends only on `orgId` (evaluated as the org's owner), never on
 * the viewer, so an org-keyed cache cannot leak one visitor's answer to
 * another. Failures are not cached.
 */
function createEnabledByOrgCache() {
	return new PromiseLruCache<boolean>({
		ttlMs: packageCredentialSuppliersFlagTtlMs,
		limit: 1000,
	})
}

const enabledByOrg = isolateState(createEnabledByOrgCache)

export function packageCredentialSuppliersFlagCacheVersion() {
	return enabledByOrg.current.snapshotVersion()
}

/**
 * Reused across requests per `orgId` for {@link packageCredentialSuppliersFlagTtlMs}
 * (package-app serve calls this on every request), and memoized on the
 * caller's `request` object so one request never sees two answers. Callers
 * that load many packages for one org can still pass a precomputed
 * `supplierSemanticsEnabled` (see credential-detail listUsage / KODY-BV).
 */
export async function isPackageCredentialSuppliersEnabled(input: {
	db: D1Database
	orgId: string
	request?: object | null
	admissionFlag?: PackageCredentialSuppliersAdmissionFlag
}): Promise<boolean> {
	const evaluate = () => {
		const cache = enabledByOrg.current
		const flag = input.admissionFlag
		if (
			flag?.orgId === input.orgId &&
			Date.now() - flag.startedAt < packageCredentialSuppliersFlagTtlMs &&
			!cache.wasWrittenAfter(input.orgId, flag.cacheVersion)
		) {
			const cached = cache.get(input.orgId)
			if (cached) return cached
			const result = Promise.resolve(
				evaluatePackageCredentialSuppliersFlag(flag.value),
			)
			cache.set(input.orgId, result, flag.startedAt)
			return result
		}
		return cache.getOrCreate({
			cacheKey: input.orgId,
			create: () => evaluateForOrg(input),
		})
	}
	if (!input.request) return await evaluate()
	let flags = enabledByRequest.get(input.request)
	if (!flags) {
		flags = new Map()
		enabledByRequest.set(input.request, flags)
	}
	let result = flags.get(input.orgId)
	if (!result) {
		result = evaluate()
		flags.set(input.orgId, result)
	}
	try {
		return await result
	} catch (error) {
		flags.delete(input.orgId)
		throw error
	}
}

export type PackageCredentialSuppliersAdmissionFlag = {
	orgId: string
	startedAt: number
	cacheVersion: number
	value: string
}
