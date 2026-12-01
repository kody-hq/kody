import type {
	RequestContext,
	RequestCredentialKind,
} from '@kody-internal/shared/request-context.ts'
import { getApiTokenRecord } from '#worker/api-tokens/service.ts'
import {
	checkPermission,
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { allInChunks } from '#worker/d1-chunked-reads.ts'
import { listOrgsForPerson, loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

const maxOrgsNamed = 3
const orgIdsPerQuery = 90

/**
 * Credentials the person can bind to another org themselves. A user-owned API
 * token (`kody login`) selects its org per request too. An org-bound API
 * token, package app, webhook, or run is held to the org it was issued for,
 * so it learns nothing about other orgs.
 */
const rebindableCredentialKinds: ReadonlySet<RequestCredentialKind> = new Set([
	'session',
	'mcp-oauth',
	'cli',
])

async function credentialCanSelectOtherOrgs(env: Env, request: RequestContext) {
	const { credential } = request
	if (rebindableCredentialKinds.has(credential.kind)) return true
	if (credential.kind !== 'api-token' || !credential.id || !request.actor) {
		return false
	}
	const token = await getApiTokenRecord({
		db: env.APP_DB,
		userId: request.actor.userId,
		tokenId: credential.id,
	})
	return token?.org_binding === 'user'
}

/**
 * For a package lookup that missed in the bound org: the full names of the
 * same package in the caller's other orgs, kept only where the caller could
 * read it with this credential. Never switches the lookup to those orgs.
 */
export async function findReadablePackageInOtherOrgs(
	input: OtherOrgLookupInput,
): Promise<Array<string>> {
	try {
		return await readablePackageNamesInOtherOrgs(input)
	} catch (error) {
		// Permanent: a failed hint read must not turn the not-found error into a
		// server error, so the caller gets the error without the hint.
		reportHandledError('package_lookup.other_org_hint', error)
		return []
	}
}

type OtherOrgLookupInput = {
	env: Env
	request: RequestContext | null
	lookup: { packageId: string } | { kodyId: string }
}

async function readablePackageNamesInOtherOrgs(
	input: OtherOrgLookupInput,
): Promise<Array<string>> {
	const actor = input.request?.actor
	if (!input.request || !actor) return []
	if (!(await credentialCanSelectOtherOrgs(input.env, input.request))) return []
	const boundOrgId = input.request.org.id
	const orgIds = (await listOrgsForPerson(input.env.APP_DB, actor.userId))
		.map((org) => org.id)
		.filter((orgId) => orgId !== boundOrgId)
	if (orgIds.length === 0) return []
	const [column, value] =
		'packageId' in input.lookup
			? ['id', input.lookup.packageId]
			: ['kody_id', input.lookup.kodyId]
	const rows = (
		await allInChunks<{ id: string; user_id: string; name: string }, string>(
			input.env.APP_DB,
			orgIds,
			orgIdsPerQuery,
			(chunk) =>
				input.env.APP_DB.prepare(
					`SELECT id, user_id, name FROM saved_packages
				WHERE ${column} = ? AND user_id IN (${chunk.map(() => '?').join(', ')})${andLiveDeletedAtSql()}`,
				).bind(value, ...chunk),
		)
	).sort((left, right) =>
		left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
	)
	const readable: Array<string> = []
	for (const row of rows) {
		if (readable.length >= maxOrgsNamed) break
		const binding = await loadOrgBindingForOrg(
			input.env.APP_DB,
			actor.userId,
			row.user_id,
		)
		if (!binding) continue
		const access = await computeEffectivePermissions({
			env: input.env,
			request: deriveRequestContext({
				user: {
					userId: actor.userId,
					...(actor.username ? { username: actor.username } : {}),
				},
				source: { kind: 'session' },
				orgBinding: binding,
				profileId: input.request.credential.profileId ?? null,
				scopes: input.request.credential.scopes,
			}),
		})
		const decision = checkPermission(
			access,
			'package:read',
			packageResource({ id: row.id, userId: row.user_id }),
		)
		if (decision.allowed) readable.push(row.name)
	}
	return readable
}

/** The sentence to add to a not-found error, or an empty string. */
export function describePackageInOtherOrgs(names: ReadonlyArray<string>) {
	if (names.length === 0) return ''
	const list = names.map((name) => `"${name}"`).join(', ')
	return ` You can read it in another org you belong to: ${list}. Bind the connection to that org to use it; Kody does not switch orgs for you.`
}
