import * as Sentry from '@sentry/cloudflare'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	listUsableCredentials,
	type NeedResolution,
} from './credential-candidates.ts'
import type { SavedCredentialNeed } from './credential-needs.ts'

export async function providerDefaults(
	db: D1Database,
	request: RequestContext,
) {
	const person = request.actor?.userId
	if (!person) return []
	const rows = await db
		.prepare(
			`SELECT provider, credential_id AS credentialId FROM credential_provider_defaults WHERE org_id=? AND person_id=? ORDER BY provider`,
		)
		.bind(request.org.id, person)
		.all<{ provider: string; credentialId: string }>()
	return rows.results
}

export async function providerDefaultOptions(
	env: Env,
	request: RequestContext,
) {
	const usable = await listUsableCredentials({ env, request, packageId: null })
	return usable.filter(
		(c) =>
			c.provider &&
			!c.expired &&
			!c.packageId &&
			!(c.kind === 'mcp' && c.scope === 'personal'),
	)
}

export async function saveProviderDefault(
	env: Env,
	request: RequestContext,
	provider: string,
	credentialId: string | null,
) {
	const person = request.actor?.userId
	if (!person || request.credential.kind !== 'session')
		throw new Error('Sign in to change your defaults.')
	if (credentialId === null) {
		await env.APP_DB.prepare(
			'DELETE FROM credential_provider_defaults WHERE org_id=? AND person_id=? AND provider=?',
		)
			.bind(request.org.id, person, provider)
			.run()
	} else {
		const options = await providerDefaultOptions(env, request)
		if (!options.some((c) => c.id === credentialId && c.provider === provider))
			throw new Error('Choose an available credential for this provider.')
		await env.APP_DB.prepare(`INSERT INTO credential_provider_defaults (org_id,person_id,provider,credential_id) VALUES (?,?,?,?)
 ON CONFLICT(org_id,person_id,provider) DO UPDATE SET credential_id=excluded.credential_id`)
			.bind(request.org.id, person, provider, credentialId)
			.run()
	}
	Sentry.metrics?.count('credential.provider_default', 1, {
		attributes: { action: credentialId ? 'set' : 'clear' },
	})
}

export async function packagePreferences(
	db: D1Database,
	request: RequestContext,
	packageId: string,
	callerId = packageId,
) {
	const person = request.actor?.userId
	if (!person || request.credential.kind === 'package-app') return null
	// Both the entry and the calling package must be trusted in this org.
	const row = await db
		.prepare(`SELECT
 (SELECT json_group_array(json_object('provider',provider,'id',credential_id,'key',need_key)) FROM package_credential_picks WHERE org_id=?1 AND person_id=?2 AND package_id=?3) AS picks,
 (SELECT json_group_array(json_object('provider',provider,'id',credential_id)) FROM credential_provider_defaults WHERE org_id=?1 AND person_id=?2) AS defaults,
 EXISTS(SELECT 1 FROM credential_mapping_decisions WHERE org_id=?1 AND package_id IN (?3,?4) AND kind='declined') AS declined
 WHERE (SELECT count(*) FROM saved_packages WHERE user_id=?1 AND id IN (?3,?4) AND deleted_at IS NULL)=CASE WHEN ?3=?4 THEN 1 ELSE 2 END
 AND NOT EXISTS(SELECT 1 FROM community_forks WHERE forked_package_id IN (?3,?4) AND adopted_at IS NULL)`)
		.bind(request.org.id, person, packageId, callerId)
		.first<{ picks: string; defaults: string; declined: number }>()
	if (!row) return null
	return {
		declined: Boolean(row.declined),
		picks: JSON.parse(row.picks) as Array<{
			key: string
			provider: string
			id: string
		}>,
		defaults: JSON.parse(row.defaults) as Array<{
			provider: string
			id: string
		}>,
		async remember(need: SavedCredentialNeed, id: string) {
			const result = await db
				.prepare(
					`INSERT INTO package_credential_picks(org_id,person_id,package_id,need_key,provider,credential_id) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
				)
				.bind(request.org.id, person, packageId, need.key, need.provider, id)
				.run()
			if (result.meta.changes) return true
			const prior = await db
				.prepare(
					'SELECT credential_id FROM package_credential_picks WHERE org_id=? AND person_id=? AND package_id=? AND need_key=? AND provider=?',
				)
				.bind(request.org.id, person, packageId, need.key, need.provider)
				.first<string>('credential_id')
			return prior === id
		},
	}
}

export type PackagePreferences = Awaited<ReturnType<typeof packagePreferences>>

export function preferredPick(
	need: SavedCredentialNeed,
	auto: NeedResolution,
	preferences: PackagePreferences = null,
) {
	if (
		!preferences ||
		need.supplier === 'publisher' ||
		need.ownerCredentialForVisitors
	)
		return { source: 'auto', credential: auto.autoPick } as const
	if (preferences.declined)
		return { source: 'declined', credential: null } as const
	const previous = preferences.picks.find(
		(p) => p.key === need.key && p.provider === need.provider,
	)
	if (previous)
		return {
			source: 'previous',
			credential:
				auto.options.find(
					(c) =>
						c.id === previous.id &&
						(c.provider === need.provider ||
							(c.packageId && c.name === need.key)),
				) ?? null,
		} as const
	if (
		auto.autoPick?.packageId &&
		auto.autoPick.name === need.key &&
		!auto.autoPick.expired
	)
		return { source: 'packageKey', credential: auto.autoPick } as const
	const personal =
		need.key === need.provider &&
		preferences.defaults.find((p) => p.provider === need.provider)
	if (personal)
		return {
			source: 'providerDefault',
			credential:
				auto.candidates.find((c) => c.id === personal.id && !c.packageId) ??
				null,
		} as const
	return { source: 'auto', credential: auto.autoPick } as const
}
