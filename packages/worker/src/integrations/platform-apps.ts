import {
	validatePlatformAppPreview,
	type PlatformAppPreview,
} from './platform-app-preview.ts'
import { canonicalJsonStringify } from '@kody-internal/shared/canonical-json.ts'
import {
	parseJsonStringArray,
	parseJsonWithFallback,
} from '@kody-internal/shared/json-parsing.ts'
import {
	decryptPlatformOauthClientSecret,
	encryptPlatformOauthClientSecret,
	platformOauthAppContext,
} from '#worker/secrets/crypto.ts'
import {
	canonicalIntegrationName,
	type integrationFlowValues,
	type tokenExchangeStyleValues,
} from '#mcp/capabilities/integrations/integration-shared.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	assertSafeDeviceAuthorizationUrl,
	assertSafeTokenUrl,
} from './device-flow.ts'
import {
	needsServerExchange,
	parsePlatformTokenOptions,
	platformTokenOptionsSchema,
	requiresScopeSelection,
	type PlatformTokenOptions,
} from './platform-token-options.ts'
import { apiRouteMatchesIssuer } from './platform-api-route.ts'
import { resolveTokenExchangeStyle } from './oauth-token-exchange.ts'
import { isPlatformScopeName } from './platform-scope-check.ts'
import { providerFromSlug } from './provider-from-slug.ts'
import {
	authFailureDetectionRuleSchema,
	parseAuthFailureDetectionJson,
	serializeAuthFailureDetectionRule,
	type AuthFailureDetectionRule,
} from './auth-failure-detection.ts'

/**
 * Operator-fixable input rejection while saving a platform OAuth app
 * (missing required fields, enabling a confidential app without a secret).
 * MCP capabilities re-wrap this as `McpCallerError` so agent staging mistakes
 * stay on `mcp-event` lines and out of Sentry.
 */
export class PlatformOauthAppValidationError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'PlatformOauthAppValidationError'
	}
}

export const platformOauthAppVisibilityValues = ['draft', 'published'] as const

/**
 * Catalog visibility, independent of `enabled`. Only apps that are both
 * enabled and published are discoverable: offered on onboarding, account
 * integrations, and the /connect/oauth chooser. Drafts keep serving existing
 * connections. Only an explicit, time-limited preview allows new draft sign-ins.
 */
type PlatformOauthAppVisibility =
	(typeof platformOauthAppVisibilityValues)[number]

/**
 * Operator-provisioned built-in OAuth apps shared across every user.
 *
 * The client secret is stored encrypted in `platform_oauth_apps` and is
 * deliberately outside the user secret store: no `{{secret:...}}` placeholder
 * can reference it, so sandboxed code has no resolution path to the shared
 * credential. Host-side exchange, refresh and configured revocation read it
 * via `getPlatformOauthAppClientSecret`. App renames decrypt it to re-encrypt
 * it under the new slug. Never expose it in outputs, loader payloads, or logs.
 */
export type PlatformOauthApp = {
	slug: string
	provider: string
	label: string | null
	/** Operator-authored note (limitations, scope caveats) shown pre-connect. */
	description: string | null
	clientId: string
	hasClientSecret: boolean
	tokenUrl: string
	authorizeUrl: string
	deviceAuthorizationUrl: string | null
	apiBaseUrl: string | null
	flow: (typeof integrationFlowValues)[number]
	usePkce: boolean | null
	tokenExchangeStyle: (typeof tokenExchangeStyleValues)[number] | null
	scopeSeparator: string | null
	extraAuthorizeParams: Record<string, string>
	allowedScopes: Array<string>
	defaultScopes: Array<string>
	requiredHosts: Array<string>
	tokenOptions?: PlatformTokenOptions | null
	authFailureDetection?: AuthFailureDetectionRule | null
	enabled: boolean
	visibility: PlatformOauthAppVisibility
	/** Admin only. Never expose the preview workspace in a public projection. */
	preview?: PlatformAppPreview | null
	/** Host-only revision of the registration selected for a new sign-in. */
	registrationRevision?: string | null
	/** R2 key of the operator-uploaded logo asset, or null. */
	logoKey: string | null
	logoContentType: string | null
	createdAt: string
	updatedAt: string
}

export type PlatformOauthAppRow = {
	slug: string
	provider: string
	label: string | null
	description: string | null
	client_id: string
	client_secret_encrypted: string | null
	token_url: string
	authorize_url: string
	device_authorization_url: string | null
	api_base_url: string | null
	flow: (typeof integrationFlowValues)[number]
	use_pkce: number | null
	token_exchange_style: (typeof tokenExchangeStyleValues)[number] | null
	scope_separator: string | null
	extra_authorize_params_json: string
	allowed_scopes_json: string
	default_scopes_json: string
	required_hosts_json: string
	token_options_json: string | null
	auth_failure_detection_json: string | null
	enabled: number
	visibility: PlatformOauthAppVisibility
	// Joined credential reads omit sign-in revision and operator preview data.
	preview_org_id?: string | null
	preview_until?: string | null
	registration_revision?: string | null
	logo_key: string | null
	logo_content_type: string | null
	created_at: string
	updated_at: string
}

const platformAppColumns = [
	'slug',
	'provider',
	'label',
	'description',
	'client_id',
	'client_secret_encrypted',
	'token_url',
	'authorize_url',
	'device_authorization_url',
	'api_base_url',
	'flow',
	'use_pkce',
	'token_exchange_style',
	'scope_separator',
	'extra_authorize_params_json',
	'allowed_scopes_json',
	'default_scopes_json',
	'required_hosts_json',
	'auth_failure_detection_json',
	'token_options_json',
	'enabled',
	'visibility',
	'preview_org_id',
	'preview_until',
	'registration_revision',
	'logo_key',
	'logo_content_type',
	'created_at',
	'updated_at',
] as const satisfies ReadonlyArray<keyof PlatformOauthAppRow>
// Keep these exclusions in sync with deviceGrantPolicy. Display fields and
// detection of expired credentials on later API calls do not affect approval.
const devicePolicyColumns = platformAppColumns.filter(
	(column) =>
		![
			'label',
			'description',
			'logo_key',
			'logo_content_type',
			'auth_failure_detection_json',
			'updated_at',
			'registration_revision',
		].includes(column),
)
export const devicePolicyMatchSql = devicePolicyColumns
	.map((column) => `${column} IS ?`)
	.join(' AND ')

const platformAppSelectColumns = platformAppColumns.join(', ')
const snapshotPlaceholders = platformAppColumns.map(() => '?').join(', ')

const discoverableWhereClause = `enabled = 1 AND visibility = 'published'`

export async function listPlatformOauthApps(input: {
	db: D1Database
	includeDisabled?: boolean
}): Promise<Array<PlatformOauthApp>> {
	const statement = input.includeDisabled
		? `SELECT ${platformAppSelectColumns} FROM platform_oauth_apps ORDER BY slug ASC`
		: `SELECT ${platformAppSelectColumns} FROM platform_oauth_apps WHERE enabled = 1 ORDER BY slug ASC`
	const result = await input.db.prepare(statement).all<PlatformOauthAppRow>()
	return (result.results ?? []).map(mapPlatformOauthAppRow)
}

export function isPlatformOauthAppDiscoverable(
	app: Pick<PlatformOauthApp, 'enabled' | 'visibility'>,
): boolean {
	return app.enabled && app.visibility === 'published'
}

/** Enabled + published apps: the only ones discovery surfaces may offer. */
export async function listDiscoverablePlatformOauthApps(input: {
	db: D1Database
}): Promise<Array<PlatformOauthApp>> {
	const result = await input.db
		.prepare(
			`SELECT ${platformAppSelectColumns} FROM platform_oauth_apps
			WHERE ${discoverableWhereClause}
			ORDER BY slug ASC`,
		)
		.all<PlatformOauthAppRow>()
	return (result.results ?? []).map(mapPlatformOauthAppRow)
}

/**
 * Package needs name a provider, not an operator's OAuth app. Keep an
 * exact-slug default when present. Otherwise only preselect a single
 * eligible app, since siblings can grant different kinds of access.
 */
export async function findPlatformOauthSlugForProvider(input: {
	db: D1Database
	provider: string
}): Promise<string | null> {
	const { results } = await input.db
		.prepare(
			`SELECT slug FROM platform_oauth_apps
			WHERE provider = ? AND ${discoverableWhereClause}
			ORDER BY (slug = provider) DESC LIMIT 2`,
		)
		.bind(input.provider)
		.all<{ slug: string }>()
	const first = results[0]?.slug
	return first && (first === input.provider || results.length === 1)
		? first
		: null
}

/** Only explicit browser connects pass a workspace from the authenticated request. */
function canConnect(app: PlatformOauthApp, connectOrgId?: string) {
	return (
		isPlatformOauthAppDiscoverable(app) ||
		(app.enabled &&
			app.visibility === 'draft' &&
			app.flow === 'confidential' &&
			!!connectOrgId &&
			app.preview?.orgId === connectOrgId &&
			Date.parse(app.preview.expiresAt) > Date.now())
	)
}

export async function getConnectablePlatformOauthApp(input: {
	db: D1Database
	slug: string
	connectOrgId?: string
}): Promise<PlatformOauthApp | null> {
	const app = await getPlatformOauthAppBySlug({
		db: input.db,
		slug: input.slug,
	})
	return app && canConnect(app, input.connectOrgId) ? app : null
}

export async function getPlatformOauthAppBySlug(input: {
	db: D1Database
	slug: string
	includeDisabled?: boolean
}): Promise<PlatformOauthApp | null> {
	const slug = canonicalIntegrationName(input.slug)
	if (!slug) return null
	const row = await input.db
		.prepare(
			`SELECT ${platformAppSelectColumns}
			FROM platform_oauth_apps
			WHERE slug = ?${input.includeDisabled ? '' : ' AND enabled = 1'}
			LIMIT 1`,
		)
		.bind(slug)
		.first<PlatformOauthAppRow>()
	if (!row || (!input.includeDisabled && hasUnknownTokenOptions(row)))
		return null
	return mapPlatformOauthAppRow(row)
}

// An older Worker must not treat newer options as an unrestricted client.
// Admins can still inspect and repair the registration.
function hasUnknownTokenOptions(row: PlatformOauthAppRow) {
	return (
		row.token_options_json != null &&
		!parsePlatformTokenOptions(row.token_options_json)
	)
}

/**
 * Except for the temporary preview, optional fields retain the stored value
 * on update, so a partial admin save can never silently clear the scope menu,
 * required hosts, or the stored client secret. Pass `null` (or an empty
 * array/record) to clear a field explicitly.
 */
export type PlatformOauthAppSaveInput = {
	slug: string
	provider?: string | null
	label?: string | null
	description?: string | null
	clientId: string
	/**
	 * Plaintext client secret to encrypt and store. `undefined` keeps the
	 * currently stored ciphertext; `null` clears it (public PKCE apps).
	 */
	clientSecret?: string | null
	tokenUrl: string
	authorizeUrl: string
	deviceAuthorizationUrl?: string | null
	apiBaseUrl?: string | null
	flow: (typeof integrationFlowValues)[number]
	usePkce?: boolean | null
	tokenExchangeStyle?: (typeof tokenExchangeStyleValues)[number] | null
	scopeSeparator?: string | null
	extraAuthorizeParams?: Record<string, string>
	allowedScopes?: Array<string>
	defaultScopes?: Array<string>
	requiredHosts?: Array<string>
	tokenOptions?: PlatformTokenOptions | null
	authFailureDetection?: AuthFailureDetectionRule | null
	enabled?: boolean
	/** Defaults to draft on create; omit to keep the stored value. */
	visibility?: PlatformOauthAppVisibility
	/** Each registration save closes the previous preview unless explicitly renewed. */
	preview?: PlatformAppPreview | null
}

type PlatformLogoEdit = (
	slug: string,
	previous: string | null,
) => Promise<{ logoKey: string | null; logoContentType: string | null }>

type PlatformRegistrationEdit = {
	db: D1Database
	env: Pick<Env, 'SECRET_STORE_KEY'>
	app: PlatformOauthAppSaveInput
	prepareLogo?: PlatformLogoEdit
}

export async function upsertPlatformOauthApp(
	input: PlatformRegistrationEdit,
): Promise<PlatformOauthApp> {
	const slug = canonicalIntegrationName(input.app.slug)
	if (!slug) {
		throw new PlatformOauthAppValidationError(
			'Platform app slug must contain letters or numbers.',
		)
	}
	return savePlatformRegistration(
		input,
		slug,
		await getPlatformOauthAppRowBySlug({ db: input.db, slug }),
	)
}

// D1 compares the stored JSON in the device grant transaction. Preserve the
// original bytes for equivalent maps, including older, unsorted registrations.
// Arrays keep their order. Invalid JSON can still be repaired by an edit.
function preserveEquivalentJson(
	previous: string | null | undefined,
	next: string | null,
) {
	if (!previous || !next || previous === next) return next
	const oldValue = parseJsonWithFallback<unknown>(previous, undefined)
	if (oldValue === undefined) return next
	return canonicalJsonStringify(oldValue) ===
		canonicalJsonStringify(JSON.parse(next))
		? previous
		: next
}

async function secretForRegistrationSave(
	{ app, env }: PlatformRegistrationEdit,
	slug: string,
	existing: PlatformOauthAppRow | null,
) {
	const stored = existing?.client_secret_encrypted ?? null
	const context = platformOauthAppContext(slug)
	if (app.clientSecret === undefined) {
		if (!existing || existing.slug === slug) return stored
		// A rename must bind the carried secret to its new slug.
		const carried = await readRegistrationSecret(env, existing)
		return carried
			? encryptPlatformOauthClientSecret(env, carried, context)
			: null
	}

	const secret = app.clientSecret?.trim()
	if (!secret) return null
	// The device grant transaction compares ciphertext. Keep the original
	// value on an identical save, without persisting a separate fingerprint.
	if (stored && existing?.slug === slug) {
		try {
			if ((await readRegistrationSecret(env, existing)) === secret)
				return stored
		} catch (error) {
			// An explicit replacement can repair an unreadable secret.
			reportHandledError('replace-unreadable-platform-client-secret', error)
		}
	}
	return encryptPlatformOauthClientSecret(env, secret, context)
}

async function savePlatformRegistration(
	input: PlatformRegistrationEdit,
	slug: string,
	existing: PlatformOauthAppRow | null,
): Promise<PlatformOauthApp> {
	const renaming = existing !== null && existing.slug !== slug
	const clientId = input.app.clientId.trim()
	if (!clientId) {
		throw new PlatformOauthAppValidationError('Client id is required.')
	}
	const tokenUrl = input.app.tokenUrl.trim()
	const authorizeUrl = input.app.authorizeUrl.trim()
	if (!tokenUrl) {
		throw new PlatformOauthAppValidationError('Token URL is required.')
	}
	const tokenUrlError = assertSafeTokenUrl(tokenUrl)
	if (tokenUrlError) {
		throw new PlatformOauthAppValidationError(tokenUrlError)
	}
	const deviceAuthorizationUrl =
		input.app.deviceAuthorizationUrl === undefined
			? (existing?.device_authorization_url ?? null)
			: input.app.deviceAuthorizationUrl?.trim() || null
	switch (input.app.flow) {
		case 'device': {
			const deviceUrlError = assertSafeDeviceAuthorizationUrl(
				deviceAuthorizationUrl ?? '',
			)
			if (deviceUrlError) {
				throw new PlatformOauthAppValidationError(deviceUrlError)
			}
			break
		}
		case 'pkce':
		case 'confidential': {
			if (!authorizeUrl) {
				throw new PlatformOauthAppValidationError('Authorize URL is required.')
			}
			break
		}
		default: {
			const exhaustiveCheck: never = input.app.flow
			throw new PlatformOauthAppValidationError(
				`Unhandled OAuth flow: ${String(exhaustiveCheck)}`,
			)
		}
	}

	const clientSecretEncrypted = await secretForRegistrationSave(
		input,
		slug,
		existing,
	)
	const enabled =
		input.app.enabled === undefined
			? (existing?.enabled ?? 1)
			: input.app.enabled
				? 1
				: 0
	// Disabled apps may omit credentials so an agent can stage the full
	// provider config through MCP and an operator pastes credentials (and
	// enables) later. Confidential flow requires a client secret once
	// enabled; device flow allows public (no-secret) clients.
	if (enabled && input.app.flow === 'confidential' && !clientSecretEncrypted) {
		throw new PlatformOauthAppValidationError(
			'Confidential flow requires a client secret before the app can be enabled. Save it with enabled: false to stage the config first.',
		)
	}

	const visibility =
		input.app.visibility ?? existing?.visibility ?? ('draft' as const)

	const preview = input.app.preview
	async function checkEnrollment() {
		if (!preview) return
		const problem = await validatePlatformAppPreview({
			db: input.db,
			preview,
			enabled: Boolean(enabled),
			visibility,
			flow: input.app.flow,
		})
		if (problem) throw new PlatformOauthAppValidationError(problem)
	}
	await checkEnrollment()

	let authFailureDetectionJson: string | null
	if (input.app.authFailureDetection === undefined) {
		authFailureDetectionJson = existing?.auth_failure_detection_json ?? null
	} else if (input.app.authFailureDetection === null) {
		authFailureDetectionJson = null
	} else {
		const parsedRule = authFailureDetectionRuleSchema.safeParse(
			input.app.authFailureDetection,
		)
		if (!parsedRule.success) {
			throw new PlatformOauthAppValidationError(
				parsedRule.error.issues[0]?.message ??
					'Invalid authFailureDetection rule.',
			)
		}
		authFailureDetectionJson = serializeAuthFailureDetectionRule(
			parsedRule.data,
		)
	}

	const tokenExchangeStyle =
		input.app.tokenExchangeStyle === undefined
			? (existing?.token_exchange_style ?? null)
			: input.app.tokenExchangeStyle
	const tokenOptions =
		input.app.tokenOptions === undefined
			? parsePlatformTokenOptions(existing?.token_options_json)
			: input.app.tokenOptions
	if (
		input.app.tokenOptions === undefined &&
		existing?.token_options_json != null &&
		tokenOptions == null
	) {
		throw new PlatformOauthAppValidationError(
			'Cannot preserve invalid platform token options. Replace or clear them explicitly.',
		)
	}
	let tokenOptionsJson: string | null = null
	if (tokenOptions != null) {
		const result = platformTokenOptionsSchema.safeParse(tokenOptions)
		if (!result.success)
			throw new PlatformOauthAppValidationError(
				'Invalid platform token options. Check the endpoint paths and approved hosts.',
			)
		// A device client can require an explicit selection before starting.
		// Keep exchange and renewal options exclusive to confidential clients.
		const deviceSelectionOnly =
			input.app.flow === 'device' &&
			typeof result.data.requireScopeSelection === 'boolean' &&
			Object.keys(result.data).every((key) => key === 'requireScopeSelection')
		if (input.app.flow !== 'confidential' && !deviceSelectionOnly)
			throw new PlatformOauthAppValidationError(
				'Platform token options require a confidential client. Device apps can set requireScopeSelection alone.',
			)
		if (
			result.data.jsonBody &&
			resolveTokenExchangeStyle({ tokenUrl, tokenExchangeStyle }) !== 'form'
		) {
			throw new PlatformOauthAppValidationError(
				'JSON body credentials require the form exchange style.',
			)
		}
		tokenOptionsJson = JSON.stringify(result.data)
	}
	const defaultScopes =
		input.app.defaultScopes === undefined
			? parseJsonStringArray(existing?.default_scopes_json ?? '[]')
			: normalizeScopes(input.app.defaultScopes)
	const allowedScopes = normalizeScopes([
		...(input.app.allowedScopes === undefined
			? parseJsonStringArray(existing?.allowed_scopes_json ?? '[]')
			: input.app.allowedScopes),
		...defaultScopes,
	])
	const usePkce =
		input.app.usePkce === undefined
			? (existing?.use_pkce ?? null)
			: input.app.usePkce == null
				? null
				: input.app.usePkce
					? 1
					: 0
	if (needsServerExchange(tokenOptions) && !usePkce)
		throw new PlatformOauthAppValidationError(
			'Enable PKCE for server-verified account routing or exact scope checks.',
		)
	if (requiresScopeSelection(tokenOptions)) {
		if (
			!allowedScopes.length ||
			allowedScopes.some((scope) => !isPlatformScopeName(scope))
		) {
			throw new PlatformOauthAppValidationError(
				'Provide at least one individual, unambiguous permission name in the scope menu.',
			)
		}
	}
	const apiBaseUrl =
		input.app.apiBaseUrl === undefined
			? (existing?.api_base_url ?? null)
			: input.app.apiBaseUrl?.trim() || null
	const requiredHostsJson =
		input.app.requiredHosts === undefined
			? (existing?.required_hosts_json ?? '[]')
			: JSON.stringify(input.app.requiredHosts)
	const route = tokenOptions?.apiRoute
	if (
		route &&
		(apiBaseUrl ||
			deviceAuthorizationUrl ||
			parseJsonStringArray(requiredHostsJson).length ||
			!apiRouteMatchesIssuer(route, tokenUrl))
	)
		throw new PlatformOauthAppValidationError(
			'Account routing requires public hosts in the token issuer domain, no device endpoint, no fixed API base and an empty host list.',
		)
	const previousOptions = parsePlatformTokenOptions(
		existing?.token_options_json,
	)
	const changeGrantPolicy =
		existing !== null &&
		(hasUnknownTokenOptions(existing) ||
			requiresScopeSelection(previousOptions) !==
				requiresScopeSelection(tokenOptions) ||
			Boolean(previousOptions?.requireExactScopes) !==
				Boolean(tokenOptions?.requireExactScopes) ||
			canonicalJsonStringify(previousOptions?.apiRoute) !==
				canonicalJsonStringify(route) ||
			(needsServerExchange(previousOptions) &&
				(existing.client_id !== clientId ||
					existing.token_url !== tokenUrl ||
					existing.authorize_url !== authorizeUrl)))
	if (
		changeGrantPolicy &&
		existing &&
		(await countConnectionsForPlatformApp({
			db: input.db,
			slug: existing.slug,
		})) > 0
	) {
		throw new PlatformOauthAppValidationError(
			'Use a separate registration for these permissions or hosts. Existing accounts need fresh consent.',
		)
	}
	// Finish validation and fallible storage work before changing the preview.
	const logo = await input.prepareLogo?.(slug, existing?.logo_key ?? null)
	// The upload may outlast the preview or an active workspace.
	if (input.prepareLogo) await checkEnrollment()
	const now = new Date().toISOString()
	const previousSlug = existing?.slug ?? slug
	const previous = [
		previousSlug,
		...platformAppColumns.map((column) => existing?.[column] ?? null),
		...(changeGrantPolicy ? [previousSlug] : []),
	]
	// Compare the complete snapshot. Concurrent edits can share a timestamp.
	const unchanged =
		`(SELECT ${platformAppSelectColumns} FROM platform_oauth_apps WHERE slug = ?)
		IS (${snapshotPlaceholders})` +
		(changeGrantPolicy
			? ` AND NOT EXISTS (SELECT 1 FROM user_integrations WHERE platform_app_slug = ?${andLiveDeletedAtSql()})`
			: '')
	// A rename uses a plain INSERT. A concurrent collision must abort the batch.
	const update = renaming
		? ''
		: 'ON CONFLICT(slug) DO UPDATE SET ' +
			platformAppColumns
				.filter((column) => column !== 'slug' && column !== 'created_at')
				.map((column) => `${column} = excluded.${column}`)
				.join(', ')
	const statement = input.db
		.prepare(
			`INSERT INTO platform_oauth_apps (${platformAppSelectColumns})
			SELECT ${snapshotPlaceholders} WHERE ${unchanged}
			${update} RETURNING ${platformAppSelectColumns}`,
		)
		.bind(
			slug,
			input.app.provider === undefined
				? (existing?.provider ?? providerFromSlug(slug))
				: input.app.provider?.trim() || providerFromSlug(slug),
			input.app.label === undefined
				? (existing?.label ?? null)
				: input.app.label?.trim() || null,
			input.app.description === undefined
				? (existing?.description ?? null)
				: input.app.description?.trim() || null,
			clientId,
			clientSecretEncrypted,
			tokenUrl,
			authorizeUrl,
			deviceAuthorizationUrl,
			apiBaseUrl,
			input.app.flow,
			usePkce,
			tokenExchangeStyle,
			input.app.scopeSeparator === undefined
				? (existing?.scope_separator ?? null)
				: (input.app.scopeSeparator ?? null),
			input.app.extraAuthorizeParams === undefined
				? (existing?.extra_authorize_params_json ?? '{}')
				: preserveEquivalentJson(
						existing?.extra_authorize_params_json,
						JSON.stringify(input.app.extraAuthorizeParams),
					),
			JSON.stringify(allowedScopes),
			JSON.stringify(defaultScopes),
			requiredHostsJson,
			preserveEquivalentJson(
				existing?.auth_failure_detection_json,
				authFailureDetectionJson,
			),
			preserveEquivalentJson(existing?.token_options_json, tokenOptionsJson),
			enabled,
			visibility,
			preview?.orgId.trim() ?? null,
			preview ? new Date(preview.expiresAt).toISOString() : null,
			crypto.randomUUID(),
			logo === undefined ? (existing?.logo_key ?? null) : logo.logoKey,
			logo === undefined
				? (existing?.logo_content_type ?? null)
				: logo.logoContentType,
			existing?.created_at ?? now,
			now,
			...previous,
		)
	// Keep the source row until the last statement so all three operations
	// can use the same guard, including when there are zero connections.
	const saved = renaming
		? (
				await input.db.batch<PlatformOauthAppRow>([
					statement,
					input.db
						.prepare(`UPDATE user_integrations SET platform_app_slug = ?
			WHERE platform_app_slug = ?${andLiveDeletedAtSql()} AND ${unchanged}`)
						.bind(slug, previousSlug, ...previous),
					input.db
						.prepare(
							`DELETE FROM platform_oauth_apps WHERE slug = ? AND ${unchanged}`,
						)
						.bind(previousSlug, ...previous),
				])
			)[0]?.results[0]
		: await statement.first<PlatformOauthAppRow>()
	if (!saved)
		throw new PlatformOauthAppValidationError(
			'The platform app changed while saving. Reload the registration and retry.',
		)
	return mapPlatformOauthAppRow(saved)
}

/**
 * Renames a platform app slug and applies its edit atomically. The secret
 * and logo carry over unless replaced. As with ordinary saves, an existing
 * preview closes unless explicitly renewed. Connection *names* stay
 * untouched: only the `platform_app_slug` reference moves, so tokens keep
 * working without any user action. The insert → move children → delete-old
 * sequence keeps the `user_integrations.platform_app_slug` foreign key
 * satisfied at every statement, and `db.batch` makes it atomic.
 */
export async function renamePlatformOauthApp(input: {
	db: D1Database
	env: Pick<Env, 'SECRET_STORE_KEY'>
	slug: string
	newSlug: string
	edit?: PlatformOauthAppSaveInput
	prepareLogo?: PlatformLogoEdit
}): Promise<PlatformOauthApp> {
	const slug = canonicalIntegrationName(input.slug)
	const newSlug = canonicalIntegrationName(input.newSlug)
	if (!slug || !newSlug) {
		throw new PlatformOauthAppValidationError(
			'Platform app slugs must contain letters or numbers.',
		)
	}
	if (slug === newSlug) {
		throw new PlatformOauthAppValidationError(
			'New slug matches the current slug.',
		)
	}
	const existing = await getPlatformOauthAppRowBySlug({ db: input.db, slug })
	if (!existing) {
		throw new PlatformOauthAppValidationError(
			`Platform OAuth app "${slug}" was not found.`,
		)
	}
	const collision = await getPlatformOauthAppBySlug({
		db: input.db,
		slug: newSlug,
		includeDisabled: true,
	})
	if (collision) {
		throw new PlatformOauthAppValidationError(
			`Platform OAuth app "${newSlug}" already exists.`,
		)
	}
	return savePlatformRegistration(
		{
			db: input.db,
			env: input.env,
			prepareLogo: input.prepareLogo,
			app: input.edit ?? {
				slug: newSlug,
				clientId: existing.client_id,
				tokenUrl: existing.token_url,
				authorizeUrl: existing.authorize_url,
				flow: existing.flow,
			},
		},
		newSlug,
		existing,
	)
}

export async function deletePlatformOauthApp(input: {
	db: D1Database
	slug: string
}): Promise<boolean> {
	const slug = canonicalIntegrationName(input.slug)
	if (!slug) return false
	const connectionCount = await countConnectionsForPlatformApp({
		db: input.db,
		slug,
	})
	if (connectionCount > 0) {
		throw new Error(
			`Platform OAuth app "${slug}" still has ${connectionCount} user connection${connectionCount === 1 ? '' : 's'}. Disable it instead of deleting.`,
		)
	}
	const result = await input.db
		.prepare(`DELETE FROM platform_oauth_apps WHERE slug = ?`)
		.bind(slug)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function countConnectionsForPlatformApp(input: {
	db: D1Database
	slug: string
}): Promise<number> {
	const row = await input.db
		.prepare(
			`SELECT count(*) AS count
			FROM user_integrations
			WHERE platform_app_slug = ?${andLiveDeletedAtSql()}`,
		)
		.bind(input.slug)
		.first<{ count: number }>()
	return Number(row?.count ?? 0)
}

/**
 * Decrypts the secret for host-side exchange, refresh and configured revocation.
 * Never place the value in a response, capability output or log.
 */
export async function getPlatformOauthAppClientSecret(input: {
	db: D1Database
	env: Pick<Env, 'SECRET_STORE_KEY'>
	slug: string
	/** Browser exchanges recheck enrollment on the same row as the secret. */
	connectOrgId?: string
	/** Recheck server-verified grants against the registration before renewal. */
	renewalScopes?: ReadonlyArray<string>
	/** Refuse a replaced app if the caller already selected a destination. */
	expectedApp?: Pick<
		PlatformOauthApp,
		| 'provider'
		| 'clientId'
		| 'tokenUrl'
		| 'authorizeUrl'
		| 'flow'
		| 'tokenExchangeStyle'
		| 'tokenOptions'
		| 'registrationRevision'
	>
}): Promise<string | null> {
	const slug = canonicalIntegrationName(input.slug)
	if (!slug) return null
	const row = await getPlatformOauthAppRowBySlug({ db: input.db, slug })
	if (!row?.client_secret_encrypted || hasUnknownTokenOptions(row)) return null
	const expected = input.expectedApp
	if (input.renewalScopes && needsServerExchange(expected?.tokenOptions)) {
		const allowed = new Set(parseJsonStringArray(row.allowed_scopes_json))
		if (
			!row.enabled ||
			!input.renewalScopes.every((scope) => allowed.has(scope))
		)
			return null
	}
	if (input.connectOrgId !== undefined) {
		const current = mapPlatformOauthAppRow(row)
		if (
			!canConnect(current, input.connectOrgId) ||
			(expected &&
				current.registrationRevision !== expected.registrationRevision)
		)
			return null
	}
	if (
		expected &&
		(row.provider !== expected.provider ||
			row.client_id !== expected.clientId ||
			row.token_url !== expected.tokenUrl ||
			row.authorize_url !== expected.authorizeUrl ||
			row.flow !== expected.flow ||
			row.token_exchange_style !== expected.tokenExchangeStyle ||
			JSON.stringify(parsePlatformTokenOptions(row.token_options_json)) !==
				JSON.stringify(expected.tokenOptions ?? null))
	)
		return null
	return readRegistrationSecret(input.env, row)
}

function readRegistrationSecret(
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	row: PlatformOauthAppRow,
) {
	return row.client_secret_encrypted
		? decryptPlatformOauthClientSecret(
				env,
				row.client_secret_encrypted,
				platformOauthAppContext(row.slug),
			)
		: null
}

/** Host only. Keep the stored settings, including ciphertext, out of the app projection. */
export type PlatformDeviceRegistration = {
	app: PlatformOauthApp
	policy: ReadonlyArray<string | number | null>
}

/** Check the sealed session's secret and capture the SQL guard from the same row. */
export async function getPublishedDeviceRegistration(input: {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	slug: string
	clientSecret: string | null
}): Promise<PlatformDeviceRegistration | null> {
	const row = await getPlatformOauthAppRowBySlug({
		db: input.env.APP_DB,
		slug: input.slug,
	})
	if (
		!row ||
		!row.enabled ||
		hasUnknownTokenOptions(row) ||
		row.visibility !== 'published' ||
		(await readRegistrationSecret(input.env, row)) !== input.clientSecret
	)
		return null
	return {
		app: mapPlatformOauthAppRow(row),
		policy: devicePolicyColumns.map((column) => row[column] ?? null),
	}
}

async function getPlatformOauthAppRowBySlug(input: {
	db: D1Database
	slug: string
}): Promise<PlatformOauthAppRow | null> {
	const row = await input.db
		.prepare(
			`SELECT ${platformAppSelectColumns}
			FROM platform_oauth_apps
			WHERE slug = ?
			LIMIT 1`,
		)
		.bind(input.slug)
		.first<PlatformOauthAppRow>()
	return row ?? null
}

export function mapPlatformOauthAppRow(
	row: PlatformOauthAppRow,
): PlatformOauthApp {
	return {
		slug: row.slug,
		provider: row.provider,
		label: row.label,
		description: row.description ?? null,
		clientId: row.client_id,
		hasClientSecret: Boolean(row.client_secret_encrypted),
		tokenUrl: row.token_url,
		authorizeUrl: row.authorize_url,
		deviceAuthorizationUrl: row.device_authorization_url ?? null,
		apiBaseUrl: row.api_base_url,
		flow: row.flow,
		usePkce: row.use_pkce == null ? null : row.use_pkce === 1,
		tokenExchangeStyle: row.token_exchange_style,
		tokenOptions: parsePlatformTokenOptions(row.token_options_json),
		scopeSeparator: row.scope_separator,
		extraAuthorizeParams: parseJsonRecord(row.extra_authorize_params_json),
		allowedScopes: parseJsonStringArray(row.allowed_scopes_json),
		defaultScopes: parseJsonStringArray(row.default_scopes_json),
		requiredHosts: parseJsonStringArray(row.required_hosts_json),
		authFailureDetection: parseAuthFailureDetectionJson(
			row.auth_failure_detection_json,
		),
		enabled: row.enabled === 1,
		visibility: row.visibility === 'published' ? 'published' : 'draft',
		...(row.preview_org_id && row.preview_until
			? { preview: { orgId: row.preview_org_id, expiresAt: row.preview_until } }
			: {}),
		registrationRevision: row.registration_revision ?? null,
		logoKey: row.logo_key ?? null,
		logoContentType: row.logo_content_type ?? null,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}
}

function normalizeScopes(scopes: Array<string>) {
	return Array.from(
		new Set(scopes.map((scope) => scope.trim()).filter(Boolean)),
	).sort((left, right) => left.localeCompare(right))
}

function parseJsonRecord(raw: string): Record<string, string> {
	try {
		const parsed: unknown = JSON.parse(raw)
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return {}
		}
		const result: Record<string, string> = {}
		for (const [key, value] of Object.entries(parsed)) {
			if (typeof value === 'string') result[key] = value
		}
		return result
	} catch {
		return {}
	}
}
