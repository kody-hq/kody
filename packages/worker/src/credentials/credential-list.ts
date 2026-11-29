/**
 * Every credential a person sees in the credentials list: Keys and the
 * opt-in stored kinds, OAuth integrations, and MCP servers, as one shape
 * (docs/contributing/contracts/credential-mappings-api.md). Org credentials
 * are filtered by the viewer's list scope; personal rows are only the
 * viewer's own credentials granted to the org. Nothing here reads a value.
 */
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import {
	chunkArray,
	maxD1BoundParameters,
} from '@kody-internal/shared/chunk.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { earliestSecretExpiresAt } from '@kody-internal/shared/secret-expires-at.ts'
import {
	listScopeIncludes,
	loadResourceListScope,
} from '#worker/authorization/authorize.ts'
import { getIntegrationAllowedHosts } from '#mcp/execute-modules/integration-host-allowlist.ts'
import { isReservedSecretName } from '#mcp/secrets/name-guards.ts'
import { storedCredentialRevision } from '#mcp/secrets/service.ts'
import {
	integrationUsableInOrgSql,
	oauthCredentialListStatus,
} from '#worker/integrations/connected.ts'
import {
	type CredentialInjectView,
	type CredentialKind,
	type CredentialListFilters,
	type CredentialListItem,
	type CredentialPlacementOriginView,
	type CredentialScope,
	isCredentialKind,
} from '#universal/credential-contracts.ts'
import { filterCredentialList } from '#universal/credentials-list.ts'
import {
	readCredentialFillPlacement,
	readCredentialInject,
} from './credential-fields.ts'
import { isCredentialPlacementOrigin } from './placement-origin.ts'
import { listPersonalCredentialCandidates } from './personal-credentials.ts'

function readPlacementOriginView(
	value: string | null | undefined,
): CredentialPlacementOriginView | null {
	return isCredentialPlacementOrigin(value) ? value : null
}

type Family = 'secret' | 'integration'

type ListedRow = Omit<CredentialListItem, 'scope'> & { family: Family }

function parseStringArray(json: string | null): Array<string> {
	if (!json) return []
	return Result.match(
		Result.try({
			try: () => {
				const parsed: unknown = JSON.parse(json)
				return Array.isArray(parsed)
					? parsed.filter((entry): entry is string => typeof entry === 'string')
					: []
			},
			catch: (error) => error,
		}),
		{
			onSuccess: (value) => value,
			onFailure: () => {
				return []
			},
		},
	)
}

function hostOf(url: string): Array<string> {
	return Result.match(
		Result.try({
			try: () => {
				return [new URL(url).hostname]
			},
			catch: (error) => error,
		}),
		{
			onSuccess: (value) => value,
			onFailure: () => {
				return []
			},
		},
	)
}

const bearerInject: CredentialInjectView = {
	kind: 'header',
	name: 'Authorization',
	format: 'Bearer {value}',
}

type IdFilter = { sql: string; binds: Array<string> }

/**
 * Runs `query` once with no id filter, or once per chunk of `ids` so each
 * statement stays under D1's bound-parameter cap. `fixedBinds` counts the
 * query's other bound parameters.
 */
const queryByIds = Effect.fn('credential-list.queryByIds')(function* <Row>(
	column: string,
	ids: ReadonlyArray<string> | null,
	fixedBinds: number,
	query: (filter: IdFilter) => Effect.Effect<Array<Row>, unknown>,
): Effect.fn.Return<Array<Row>, unknown> {
	if (ids === null) return yield* query({ sql: '', binds: [] })
	const groups = yield* Effect.forEach(
		chunkArray([...new Set(ids)], maxD1BoundParameters - fixedBinds),
		(chunk) =>
			query({
				sql: ` AND ${column} IN (${chunk.map(() => '?').join(', ')})`,
				binds: chunk,
			}),
		{ concurrency: 'unbounded' },
	)
	return groups.flat()
})

type SecretRow = {
	id: string
	name: string
	kind: string
	provider: string | null
	description: string
	allowed_hosts: string
	allowed_packages: string
	inject_json: string | null
	placement_json: string | null
	placement_origin: string | null
	bucket_scope: string
	binding_key: string
	created_at: string
	updated_at: string
	expires_at: string | null
	bucket_expires_at: string | null
	encrypted_value: string | null
	config_json: string | null
	login_reconnect_revision: string | null
}

/** Login rows whose current revision the provider refused (`invalid_grant`). */
const loginsNeedingReconnect = Effect.fn(
	'credential-list.loginsNeedingReconnect',
)(function* (rows: ReadonlyArray<SecretRow>) {
	const ids = yield* Effect.forEach(
		rows,
		(row) =>
			Effect.gen(function* () {
				const { encrypted_value: encryptedValue, inject_json: injectJson } = row
				return row.kind === 'login' &&
					row.login_reconnect_revision &&
					encryptedValue &&
					injectJson &&
					(yield* legacy('storedCredentialRevision', () =>
						storedCredentialRevision({
							encryptedValue,
							configJson: row.config_json,
							allowedHostsJson: row.allowed_hosts,
							injectJson,
						}),
					)) === row.login_reconnect_revision
					? row.id
					: null
			}),
		{ concurrency: 'unbounded' },
	)
	return new Set(ids.filter((id) => id !== null))
})

const loadSecretRows = Effect.fn('credential-list.loadSecretRows')(
	function* (input: {
		db: D1Database
		ownerId: string
		ids: ReadonlyArray<string> | null
		now: string
	}): Effect.fn.Return<Array<ListedRow>, unknown> {
		const rows = yield* queryByIds(
			'e.id',
			input.ids,
			1,
			Effect.fn('credential-list.loadSecretRows')(function* (filter: IdFilter) {
				const result = yield* d1('credential-list.loadSecretRows.all', () =>
					input.db
						.prepare(
							`SELECT e.id, e.name, e.kind, e.provider, e.description, e.allowed_hosts,
					e.allowed_packages, e.inject_json, e.placement_json, e.placement_origin,
					b.scope AS bucket_scope,
					b.binding_key, e.created_at, e.updated_at, e.expires_at,
					b.expires_at AS bucket_expires_at, e.encrypted_value, e.config_json,
					s.failure_revision AS login_reconnect_revision
				FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id
				LEFT JOIN login_credential_sessions s
					ON s.credential_id = e.id AND s.failure_kind = 'needs_reconnect'
				WHERE b.user_id = ? AND b.scope IN ('user', 'package')
					AND e.deleted_at IS NULL AND b.deleted_at IS NULL
					AND e.id IS NOT NULL${filter.sql}`,
						)
						.bind(input.ownerId, ...filter.binds)
						.all<SecretRow>(),
				).pipe(Effect.mapError(outboundCause))
				return result.results ?? []
			}),
		)
		const needsReconnect = yield* loginsNeedingReconnect(rows)
		return rows.flatMap((row): Array<ListedRow> => {
			if (isReservedSecretName(row.name) || !isCredentialKind(row.kind)) {
				return []
			}
			const kind: CredentialKind = row.kind
			const expiresAt = earliestSecretExpiresAt(
				row.expires_at,
				row.bucket_expires_at,
			)
			const expired = expiresAt !== null && expiresAt <= input.now
			const disconnected =
				row.encrypted_value == null || row.encrypted_value.length === 0
			const reconnect = needsReconnect.has(row.id)
			const status = disconnected
				? ('disconnected' as const)
				: expired
					? ('expired' as const)
					: reconnect
						? ('needs_attention' as const)
						: ('ok' as const)
			const statusMessage = disconnected
				? 'Disconnected. Connect again to restore the value.'
				: expired
					? 'This credential has expired.'
					: reconnect
						? 'The login provider rejected the saved refresh token (invalid_grant). This is a provider auth failure, not a Kody plan limit. Save a new value on this credential in its current workspace to reconnect (creating one under another workspace leaves this id broken; credentials cannot be moved between orgs).'
						: null
			const inject =
				kind === 'secret' || kind === 'login'
					? readCredentialInject(row.inject_json)
					: null
			return [
				{
					family: 'secret',
					id: row.id,
					kind,
					name: row.name,
					provider: row.provider,
					description: row.description,
					hosts: parseStringArray(row.allowed_hosts),
					inject:
						inject?.kind === 'body'
							? { kind: 'body' }
							: inject?.kind === 'path'
								? { kind: 'path' }
								: inject,
					placement: readCredentialFillPlacement(row.placement_json),
					placementOrigin: readPlacementOriginView(row.placement_origin),
					packageId: row.bucket_scope === 'package' ? row.binding_key : null,
					lockedToPackageIds: parseStringArray(row.allowed_packages),
					expiresAt,
					createdAt: row.created_at,
					updatedAt: row.updated_at,
					status,
					statusMessage,
					mcp: null,
				},
			]
		})
	},
)

type IntegrationRow = {
	id: string
	name: string
	provider: string | null
	description: string
	required_hosts_json: string
	app_hosts_json: string | null
	api_base_url: string | null
	usage_mode: string
	allowed_packages_json: string
	placement_json: string | null
	connected_at: string | null
	auth_failed_at: string | null
	auth_failed_reason: string | null
	created_at: string
	updated_at: string
}

const loadIntegrationRows = Effect.fn('credential-list.loadIntegrationRows')(
	function* (input: {
		db: D1Database
		ownerId: string
		ids: ReadonlyArray<string> | null
		runOrgId?: string
	}): Effect.fn.Return<Array<ListedRow>, unknown> {
		const rows = yield* queryByIds(
			'i.id',
			input.ids,
			2,
			Effect.fn('credential-list.loadIntegrationRows')(function* (
				filter: IdFilter,
			) {
				const result = yield* d1(
					'credential-list.loadIntegrationRows.all',
					() =>
						input.db
							.prepare(
								`SELECT i.id, i.name, COALESCE(i.provider, p.provider, a.provider) AS provider,
				i.description, i.required_hosts_json,
				p.required_hosts_json AS app_hosts_json,
				CASE WHEN i.platform_app_slug IS NOT NULL THEN p.api_base_url
					ELSE a.api_base_url END AS api_base_url,
				i.usage_mode, i.allowed_packages_json, i.placement_json, i.connected_at,
				i.auth_failed_at, i.auth_failed_reason, i.created_at, i.updated_at
			FROM user_integrations i
			LEFT JOIN user_oauth_apps a
				ON a.user_id = COALESCE(i.app_owner_id, i.user_id) AND a.slug = i.app_slug AND a.deleted_at IS NULL
			LEFT JOIN platform_oauth_apps p ON p.slug = i.platform_app_slug
			WHERE i.user_id = ? AND ${integrationUsableInOrgSql('?', 'i')}
				AND i.deleted_at IS NULL AND i.id IS NOT NULL${filter.sql}`,
							)
							.bind(
								input.ownerId,
								input.runOrgId ?? input.ownerId,
								...filter.binds,
							)
							.all<IntegrationRow>(),
				).pipe(Effect.mapError(outboundCause))
				return result.results ?? []
			}),
		)
		return rows.map((row): ListedRow => {
			const { status, statusMessage } = oauthCredentialListStatus({
				connectedAt: row.connected_at,
				authFailedAt: row.auth_failed_at,
				authFailedReason: row.auth_failed_reason,
			})
			return {
				family: 'integration',
				id: row.id,
				kind: 'oauth',
				name: row.name,
				provider: row.provider,
				description: row.description,
				hosts: getIntegrationAllowedHosts({
					requiredHosts: [
						...parseStringArray(row.required_hosts_json),
						...parseStringArray(row.app_hosts_json),
					],
					apiBaseUrl: row.api_base_url,
				}),
				inject: bearerInject,
				placement: readCredentialFillPlacement(row.placement_json),
				placementOrigin: null,
				packageId: null,
				lockedToPackageIds:
					row.usage_mode === 'packages'
						? parseStringArray(row.allowed_packages_json)
						: [],
				expiresAt: null,
				createdAt: row.created_at,
				updatedAt: row.updated_at,
				status,
				statusMessage,
				mcp: null,
			}
		})
	},
)

type McpRow = {
	id: string
	name: string
	url: string
	provider: string | null
	enabled: number
	usage_mode: string
	allowed_packages_json: string
	last_error: string | null
	created_at: string
	updated_at: string
}

const loadMcpRows = Effect.fn('credential-list.loadMcpRows')(function* (input: {
	db: D1Database
	ownerId: string
	ids: ReadonlyArray<string> | null
}): Effect.fn.Return<Array<ListedRow>, unknown> {
	const rows = yield* queryByIds(
		'id',
		input.ids,
		1,
		Effect.fn('credential-list.loadMcpRows')(function* (filter: IdFilter) {
			const result = yield* d1('credential-list.loadMcpRows.all', () =>
				input.db
					.prepare(
						`SELECT id, name, url, provider, enabled, usage_mode,
					allowed_packages_json, last_error, created_at, updated_at
				FROM mcp_server_settings
				WHERE user_id = ? AND deleted_at IS NULL${filter.sql}`,
					)
					.bind(input.ownerId, ...filter.binds)
					.all<McpRow>(),
			).pipe(Effect.mapError(outboundCause))
			return result.results ?? []
		}),
	)
	return rows.map((row): ListedRow => {
		const enabled = row.enabled === 1
		return {
			family: 'integration',
			id: row.id,
			kind: 'mcp',
			name: row.name,
			provider: row.provider,
			description: '',
			hosts: hostOf(row.url),
			inject: null,
			placement: null,
			placementOrigin: null,
			packageId: null,
			lockedToPackageIds:
				row.usage_mode === 'packages'
					? parseStringArray(row.allowed_packages_json)
					: [],
			expiresAt: null,
			createdAt: row.created_at,
			updatedAt: row.updated_at,
			status: !enabled ? 'disabled' : row.last_error ? 'needs_attention' : 'ok',
			statusMessage: !enabled
				? 'Turned off.'
				: row.last_error
					? 'The last connection attempt failed.'
					: null,
			mcp: { url: row.url, enabled },
		}
	})
})

const loadOwnerRows = Effect.fn('credential-list.loadOwnerRows')(
	function* (input: {
		db: D1Database
		ownerId: string
		ids: ReadonlyArray<string> | null
		now: string
		/** Org of the list, when it is not `ownerId` (personal rows). */
		runOrgId?: string
	}) {
		if (input.ids?.length === 0) return []
		const groups = yield* Effect.all(
			[loadSecretRows(input), loadIntegrationRows(input), loadMcpRows(input)],
			{ concurrency: 'unbounded' },
		)
		return groups.flat()
	},
)

/**
 * The viewer's credentials list for the request's org, sorted by name then
 * scope. Personal rows follow a scoped token's Use scopes like the resolver.
 */
export const listCredentialsForViewer = Effect.fn(
	'credential-list.listCredentialsForViewer',
)(function* (input: {
	env: Env
	request: RequestContext
	filters?: CredentialListFilters
	now?: Date
}): Effect.fn.Return<Array<CredentialListItem>, unknown> {
	const db = input.env.APP_DB
	const orgId = input.request.org.id
	const now = (
		input.now ?? new Date(yield* Clock.currentTimeMillis)
	).toISOString()
	const actor = input.request.actor?.userId ?? null
	const [secretScope, integrationScope, packageScope, orgRows, personal] =
		yield* Effect.all(
			[
				legacy('loadResourceListScope', () =>
					loadResourceListScope(input, 'secret:use', 'credential'),
				),
				legacy('loadResourceListScope', () =>
					loadResourceListScope(input, 'integration:read', 'credential'),
				),
				legacy('loadResourceListScope', () =>
					loadResourceListScope(input, 'package:read', 'package'),
				),
				loadOwnerRows({ db, ownerId: orgId, ids: null, now }),
				legacy('listPersonalCredentialCandidates', () =>
					listPersonalCredentialCandidates({
						db,
						actorPersonId: actor,
						orgId: orgId as OwnerId,
					}),
				),
			],
			{ concurrency: 'unbounded' },
		)
	const withScope = (
		row: ListedRow,
		scope: CredentialScope,
	): CredentialListItem => {
		const item: CredentialListItem & { family?: Family } = { ...row, scope }
		delete item.family
		return item
	}
	const items: Array<CredentialListItem> = orgRows
		.filter(
			(row) =>
				listScopeIncludes(
					row.family === 'secret' ? secretScope : integrationScope,
					row.id,
				) &&
				// A package Key is that package's own; org-wide Use alone does
				// not reveal it to someone who cannot read the package.
				(row.packageId === null ||
					listScopeIncludes(packageScope, row.packageId)),
		)
		.map((row) => withScope(row, 'org'))
	if (actor && personal.length > 0) {
		const tokenScopes = input.request.credential.scopes
		const tokenAllows = (family: Family) =>
			tokenScopes === null ||
			tokenScopes.includes(
				family === 'secret' ? 'secret:use' : 'integration:use',
			)
		const personalRows = yield* loadOwnerRows({
			db,
			ownerId: yield* legacy('loadPersonalOrgIdForPerson', () =>
				loadPersonalOrgIdForPerson(db, actor),
			),
			ids: personal.map((credential) => credential.id),
			now,
			runOrgId: orgId,
		})
		items.push(
			...personalRows
				// credential() refuses a personal MCP server, so it is not usable here.
				.filter(
					(row) =>
						row.packageId === null &&
						row.kind !== 'mcp' &&
						tokenAllows(row.family),
				)
				.map((row) => withScope(row, 'personal')),
		)
	}
	items.sort(
		(left, right) =>
			left.name.localeCompare(right.name) ||
			left.scope.localeCompare(right.scope) ||
			left.kind.localeCompare(right.kind),
	)
	return input.filters ? filterCredentialList(items, input.filters) : items
})
