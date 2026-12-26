import { fnv1a32 } from '@kody-internal/shared/fnv1a.ts'
import {
	defaultFeatureFlagAudience,
	isFeatureFlagAudience,
	type FeatureFlagAudience,
} from '#universal/feature-flags/audiences.ts'
import {
	featureFlagDefinitions,
	featureFlagKeys,
	getFeatureFlagDefaultAudience,
	getFeatureFlagDefinition,
	isFeatureFlagKey,
	isGlobalOnlyFeatureFlag,
	isOptInOnlyFeatureFlag,
	type FeatureFlagKey,
} from '#universal/feature-flags/registry.ts'
import type { AdminFeatureFlag } from '#universal/feature-flags/types.ts'
import { memoizeForFeatureFlagExecution } from '#worker/feature-flags/execution-scope.ts'
import { memoizeReadPerRequest } from '#worker/request-context.ts'
import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'

export type { AdminFeatureFlag } from '#universal/feature-flags/types.ts'
export type { FeatureFlagAudience } from '#universal/feature-flags/audiences.ts'

const maxFeatureFlagNoteLength = 500

type GlobalFlagRow = {
	key: string
	enabled: number
	rollout_percent: number | null
	audience: string
	note: string
	updated_by_stable_user_id: string | null
	updated_at: string
}

type OverrideFlagRow = {
	flag_key: string
	user_id: number
	enabled: number
	updated_at: string
	username: string
	stable_user_id: string
}

type OverrideEnabledRow = {
	flag_key: string
	enabled: number
}

/**
 * Deterministic 0–99 bucket for percentage rollouts.
 */
function computeRolloutBucket(key: string, subject: number | string): number {
	return fnv1a32(`${key}:${subject}`) % 100
}

/**
 * How a flag's evaluated value was assigned. Recorded with success-metric
 * exposures so readouts can compare only fairly assigned cohorts: `override`
 * users are hand-picked (selection bias) and are excluded from on/off
 * comparisons, while `rollout` users are deterministically bucketed. `org`
 * users got the value from a per-org row (hand-picked team) and are likewise
 * excluded from on/off and aggregated into their own cohort.
 */
type FeatureFlagAssignmentSource =
	| 'override'
	| 'org'
	| 'global'
	| 'rollout'
	| 'default'

export type FeatureFlagEvaluation = {
	enabled: boolean
	source: FeatureFlagAssignmentSource
}

function normalizeAudience(
	value: string | null | undefined,
): FeatureFlagAudience {
	if (isFeatureFlagAudience(value)) return value
	return defaultFeatureFlagAudience
}

/**
 * After override / global / rollout / default, optionally require the account
 * Experiments opt-in. Overrides skip this gate so operators can still dogfood
 * a specific account without that user visiting `/account/experiments`, and
 * so do org rows: turning a flag on for a team reaches every member.
 */
function applyAudienceGate(input: {
	evaluation: FeatureFlagEvaluation
	audience: FeatureFlagAudience
	experimentsOptIn: boolean
}): FeatureFlagEvaluation {
	if (input.evaluation.source === 'override') return input.evaluation
	if (input.evaluation.source === 'org') return input.evaluation
	if (!input.evaluation.enabled) return input.evaluation
	switch (input.audience) {
		case 'everyone':
			return input.evaluation
		case 'experiments_opt_in':
			if (input.experimentsOptIn) return input.evaluation
			return { enabled: false, source: input.evaluation.source }
		default: {
			const exhaustive: never = input.audience
			return exhaustive
		}
	}
}

export function evaluateFlagState(input: {
	key: string
	/** User id for user flags, source id for repo flags; null skips rollout. */
	rolloutSubject: number | string | null
	overrideEnabled: boolean | null
	/**
	 * Per-org row for the evaluation's org context (already filtered to an org
	 * the subject belongs to). Omitted or null when there is no org context or
	 * no row.
	 */
	orgEnabled?: boolean | null
	global: {
		enabled: boolean
		rolloutPercent: number | null
		audience: FeatureFlagAudience
	} | null
	defaultEnabled: boolean
	defaultAudience: FeatureFlagAudience
	experimentsOptIn: boolean
}): FeatureFlagEvaluation {
	if (isGlobalOnlyFeatureFlag(input.key)) {
		return input.global
			? { enabled: input.global.enabled, source: 'global' }
			: { enabled: input.defaultEnabled, source: 'default' }
	}
	const optInOnly = isOptInOnlyFeatureFlag(input.key)
	if (optInOnly && input.global && !input.global.enabled) {
		return { enabled: false, source: 'global' }
	}
	const audience = input.global?.audience ?? input.defaultAudience
	if (input.overrideEnabled !== null) {
		return applyAudienceGate({
			evaluation: { enabled: input.overrideEnabled, source: 'override' },
			audience,
			experimentsOptIn: input.experimentsOptIn,
		})
	}
	if (input.orgEnabled !== undefined && input.orgEnabled !== null) {
		return { enabled: input.orgEnabled, source: 'org' }
	}
	if (optInOnly) return { enabled: false, source: 'default' }
	if (input.global) {
		if (!input.global.enabled) {
			return applyAudienceGate({
				evaluation: { enabled: false, source: 'global' },
				audience,
				experimentsOptIn: input.experimentsOptIn,
			})
		}
		if (input.global.rolloutPercent === null) {
			return applyAudienceGate({
				evaluation: { enabled: true, source: 'global' },
				audience,
				experimentsOptIn: input.experimentsOptIn,
			})
		}
		if (input.rolloutSubject === null) {
			return applyAudienceGate({
				evaluation: { enabled: false, source: 'rollout' },
				audience,
				experimentsOptIn: input.experimentsOptIn,
			})
		}
		return applyAudienceGate({
			evaluation: {
				enabled:
					computeRolloutBucket(input.key, input.rolloutSubject) <
					input.global.rolloutPercent,
				source: 'rollout',
			},
			audience,
			experimentsOptIn: input.experimentsOptIn,
		})
	}
	return applyAudienceGate({
		evaluation: { enabled: input.defaultEnabled, source: 'default' },
		audience,
		experimentsOptIn: input.experimentsOptIn,
	})
}

type AnonymousOrgFlagRow = {
	enabled: number | null
	rollout_percent: number | null
	audience: string | null
	org_enabled: number | null
}

/** The global row and one org's row for a flag, in one D1 read. */
async function readAnonymousOrgFlagRow(
	db: D1Database,
	key: FeatureFlagKey,
	orgId: string,
) {
	return await db
		.prepare(
			`SELECT f.enabled, f.rollout_percent, f.audience, o.enabled AS org_enabled
		 FROM (SELECT ? AS key) k
		 LEFT JOIN feature_flags f ON f.key = k.key
		 LEFT JOIN feature_flag_org_overrides o ON o.flag_key = k.key AND o.org_id = ?`,
		)
		.bind(key, orgId)
		.first<AnonymousOrgFlagRow>()
}

/** Evaluate a link with no user identity or personal experiment opt-in. */
export async function isFeatureEnabledForAnonymousOrg(
	db: D1Database,
	key: FeatureFlagKey,
	orgId: string,
) {
	const row = await readAnonymousOrgFlagRow(db, key, orgId)
	const definition = getFeatureFlagDefinition(key)
	return evaluateFlagState({
		key,
		rolloutSubject: orgId,
		overrideEnabled: null,
		orgEnabled: row?.org_enabled == null ? null : row.org_enabled === 1,
		global:
			row?.enabled == null
				? null
				: {
						enabled: row.enabled === 1,
						rolloutPercent: row.rollout_percent,
						audience: isFeatureFlagAudience(row.audience)
							? row.audience
							: getFeatureFlagDefaultAudience(key),
					},
		defaultEnabled: definition.defaultEnabled,
		defaultAudience: getFeatureFlagDefaultAudience(key),
		experimentsOptIn: false,
	}).enabled
}

/**
 * Evaluate an org-level switch that routes server work and has no user: a
 * global row that is off turns it off for every org, org rows included, so
 * the global off action is a complete rollback. Otherwise the org row wins,
 * then the rollout percent (bucketed by org), then the registry default.
 * Audience is ignored, because there is no user to have opted in.
 */
export async function isOrgRoutingFeatureEnabled(
	db: D1Database,
	key: FeatureFlagKey,
	orgId: string,
) {
	const row = await readAnonymousOrgFlagRow(db, key, orgId)
	const global = row?.enabled == null ? null : row.enabled === 1
	if (global === false) return false
	return evaluateFlagState({
		key,
		rolloutSubject: orgId,
		overrideEnabled: null,
		orgEnabled: row?.org_enabled == null ? null : row.org_enabled === 1,
		global:
			global === null
				? null
				: {
						enabled: true,
						rolloutPercent: row?.rollout_percent ?? null,
						audience: defaultFeatureFlagAudience,
					},
		defaultEnabled: getFeatureFlagDefinition(key).defaultEnabled,
		defaultAudience: defaultFeatureFlagAudience,
		experimentsOptIn: false,
	}).enabled
}

function assertValidRolloutPercent(rolloutPercent: number | null) {
	if (rolloutPercent === null) return
	if (
		!Number.isInteger(rolloutPercent) ||
		rolloutPercent < 0 ||
		rolloutPercent > 100
	) {
		throw new Error('rolloutPercent must be an integer between 0 and 100.')
	}
}

function normalizeFeatureFlagNote(note: unknown): string | null {
	if (note === undefined) {
		return null
	}
	if (typeof note !== 'string') {
		throw new Error('note must be a string.')
	}
	const trimmed = note.trim()
	if (trimmed.length > maxFeatureFlagNoteLength) {
		throw new Error(
			`note must be at most ${maxFeatureFlagNoteLength} characters.`,
		)
	}
	return trimmed
}

/**
 * null = leave unchanged on update (default `everyone` on first insert).
 */
function normalizeFeatureFlagAudience(
	audience: unknown,
): FeatureFlagAudience | null {
	if (audience === undefined) {
		return null
	}
	if (!isFeatureFlagAudience(audience)) {
		throw new Error('audience must be one of: everyone, experiments_opt_in.')
	}
	return audience
}

/**
 * Org context for flag evaluation: the org that owns the request or run (the
 * package, execute, or page being used). Null means no org context, and then
 * no org row applies. A user in several orgs is never evaluated against "any
 * of my orgs"; only the context org counts, and only while they are a live
 * member of it (or it is their personal org).
 */
export type FeatureFlagOrgContext = { orgId: string } | null

function orgOverrideStatement(
	db: D1Database,
	input: { key?: FeatureFlagKey } & (
		| { userId: number }
		| { stableUserId: string }
	) &
		({ orgId: string } | { orgSlug: string }),
) {
	const byStableId = 'stableUserId' in input
	const person = byStableId ? input.stableUserId : input.userId
	const bySlug = 'orgSlug' in input
	const org = bySlug ? input.orgSlug : input.orgId
	return db
		.prepare(
			`SELECT f.flag_key, f.enabled
			 FROM feature_flag_org_overrides f
			 JOIN users u ON ${byStableId ? 'u.stable_user_id' : 'u.id'} = ?${andLiveDeletedAtSql('u')}
			 JOIN orgs o ON o.id = f.org_id${andActiveOrgSql('o')}
			 WHERE ${bySlug ? 'o.slug' : 'f.org_id'} = ?${input.key ? ' AND f.flag_key = ?' : ''}
			 AND (
				u.personal_org_id = f.org_id
				OR EXISTS (
					SELECT 1 FROM org_memberships m
					WHERE m.org_id = f.org_id
						AND m.user_id = u.stable_user_id${andLiveDeletedAtSql('m')}
				)
			 )`,
		)
		.bind(...(input.key ? [person, org, input.key] : [person, org]))
}

/**
 * One flag for one user in one D1 round trip: the experiments opt-in, user
 * override, org override, and global row are read in a single batch, then
 * resolved by precedence. A GET request evaluates each flag once however many
 * layers ask (page handler, capability gates).
 */
export async function evaluateFeatureFlag(
	db: D1Database,
	key: FeatureFlagKey,
	userId: number | null,
	orgContext: FeatureFlagOrgContext = null,
	read?: (
		load: () => Promise<FeatureFlagEvaluation>,
	) => Promise<FeatureFlagEvaluation>,
): Promise<FeatureFlagEvaluation> {
	const memoKey = `evaluate:${key}:${userId ?? ''}:${orgContext?.orgId ?? ''}`
	const load = () => readFeatureFlagEvaluation(db, key, userId, orgContext)
	return await memoizeForFeatureFlagExecution(memoKey, () =>
		memoizeReadPerRequest({
			key: `feature-flag:${memoKey}`,
			load: () => (read ? read(load) : load()),
		}),
	)
}

/**
 * {@link evaluateFeatureFlag} for a caller that holds only the person's
 * stable id: the same rows in the same single batch, with the numeric id read
 * alongside instead of in a round trip before it. Null means no live person,
 * which is not the same as signed out: the global row may be on for everyone,
 * so the caller decides. Never memoized, so a person deleted during a run is
 * seen by the next check.
 */
export async function evaluateFeatureFlagForPerson(
	db: D1Database,
	key: FeatureFlagKey,
	stableUserId: string,
	orgContext: FeatureFlagOrgContext = null,
): Promise<FeatureFlagEvaluation | null> {
	const [globalResult, overrideResult, personResult, orgResult] =
		await db.batch([
			globalFlagStatement(db, key),
			db
				.prepare(
					`SELECT v.enabled
					 FROM feature_flag_user_overrides v
					 JOIN users u ON u.id = v.user_id${andLiveDeletedAtSql('u')}
					 WHERE v.flag_key = ? AND u.stable_user_id = ?`,
				)
				.bind(key, stableUserId),
			db
				.prepare(
					`SELECT id, experiments_opt_in FROM users
					 WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(stableUserId),
			...(orgContext
				? [
						orgOverrideStatement(db, {
							stableUserId,
							orgId: orgContext.orgId,
							key,
						}),
					]
				: []),
		])
	const person = d1ResultRows<{ id: number; experiments_opt_in: number }>(
		personResult as
			| D1Result<{ id: number; experiments_opt_in: number }>
			| undefined,
	)[0]
	if (!person) return null
	return evaluateFlagResults({
		key,
		// Rollout buckets are keyed by the numeric id everywhere.
		userId: person.id,
		experimentsOptIn: person.experiments_opt_in === 1,
		globalResult,
		overrideResult,
		orgResult,
	})
}

function globalFlagStatement(db: D1Database, key: FeatureFlagKey) {
	return db
		.prepare(
			`SELECT enabled, rollout_percent, audience
			 FROM feature_flags
			 WHERE key = ?`,
		)
		.bind(key)
}

async function readFeatureFlagEvaluation(
	db: D1Database,
	key: FeatureFlagKey,
	userId: number | null,
	orgContext: FeatureFlagOrgContext,
): Promise<FeatureFlagEvaluation> {
	const globalStatement = globalFlagStatement(db, key)
	// Without a user only the global row applies.
	const [globalResult, overrideResult, optInResult, orgResult] =
		userId === null
			? [await globalStatement.all()]
			: await db.batch([
					globalStatement,
					db
						.prepare(
							`SELECT enabled
							 FROM feature_flag_user_overrides
							 WHERE flag_key = ? AND user_id = ?`,
						)
						.bind(key, userId),
					db
						.prepare(
							`SELECT experiments_opt_in FROM users WHERE id = ?${andLiveDeletedAtSql()}`,
						)
						.bind(userId),
					...(orgContext
						? [
								orgOverrideStatement(db, {
									userId,
									orgId: orgContext.orgId,
									key,
								}),
							]
						: []),
				])
	const optIn = d1ResultRows<{ experiments_opt_in: number }>(
		optInResult as D1Result<{ experiments_opt_in: number }> | undefined,
	)[0]
	return evaluateFlagResults({
		key,
		userId,
		experimentsOptIn: optIn?.experiments_opt_in === 1,
		globalResult,
		overrideResult,
		orgResult,
	})
}

/** Resolve one flag from its batch results, however the person was looked up. */
function evaluateFlagResults(input: {
	key: FeatureFlagKey
	userId: number | null
	experimentsOptIn: boolean
	globalResult: D1Result | undefined
	overrideResult: D1Result | undefined
	orgResult: D1Result | undefined
}): FeatureFlagEvaluation {
	const { key, userId, experimentsOptIn } = input
	const global = d1ResultRows<{
		enabled: number
		rollout_percent: number | null
		audience: string | null
	}>(input.globalResult as D1Result<GlobalEvaluationRow>)[0]
	const override = d1ResultRows<{ enabled: number }>(
		input.overrideResult as D1Result<{ enabled: number }> | undefined,
	)[0]
	const orgRow = d1ResultRows<OverrideEnabledRow>(
		input.orgResult as D1Result<OverrideEnabledRow> | undefined,
	)[0]
	return evaluateFlagState({
		key,
		rolloutSubject: userId,
		overrideEnabled: override ? override.enabled === 1 : null,
		orgEnabled: orgRow ? orgRow.enabled === 1 : null,
		global: global
			? {
					enabled: global.enabled === 1,
					rolloutPercent: global.rollout_percent,
					audience: normalizeAudience(global.audience),
				}
			: null,
		defaultEnabled: getFeatureFlagDefinition(key).defaultEnabled,
		defaultAudience: getFeatureFlagDefaultAudience(key),
		experimentsOptIn,
	})
}

export async function isFeatureEnabled(
	db: D1Database,
	key: FeatureFlagKey,
	userId: number | null,
	orgContext: FeatureFlagOrgContext = null,
	read?: (
		load: () => Promise<FeatureFlagEvaluation>,
	) => Promise<FeatureFlagEvaluation>,
): Promise<boolean> {
	return (await evaluateFeatureFlag(db, key, userId, orgContext, read)).enabled
}

/**
 * Re-evaluate a delivery audience in one D1 read. Long-lived connections and
 * delayed notifications must not reuse the initiating request's flag memo.
 * Use the same numeric rollout subject and org membership rules as the
 * single-user path. An outside grantee cannot inherit a team's override.
 */
export async function enabledPeopleForFeature(
	db: D1Database,
	key: FeatureFlagKey,
	orgId: string,
	people: ReadonlyArray<string>,
) {
	const enabled = new Set<string>()
	if (!people.length) return enabled
	const rows = await db
		.prepare(
			`SELECT u.id, u.stable_user_id, u.experiments_opt_in,
			f.enabled, f.rollout_percent, f.audience,
			v.enabled AS user_enabled, g.enabled AS org_enabled
		FROM users u
		LEFT JOIN feature_flags f ON f.key = ?1
		LEFT JOIN feature_flag_user_overrides v ON v.flag_key = ?1 AND v.user_id = u.id
		LEFT JOIN orgs o ON o.id = ?2${andActiveOrgSql('o')}
		LEFT JOIN feature_flag_org_overrides g ON g.org_id = o.id AND g.flag_key = ?1
			AND (u.personal_org_id = o.id OR EXISTS (
				SELECT 1 FROM org_memberships m WHERE m.org_id = o.id
				AND m.user_id = u.stable_user_id${andLiveDeletedAtSql('m')}
			))
		WHERE u.stable_user_id IN (SELECT value FROM json_each(?3))
		AND u.deleted_at IS NULL AND u.deleting_at IS NULL AND u.suspended_at IS NULL`,
		)
		.bind(key, orgId, JSON.stringify(people))
		.all<{
			id: number
			stable_user_id: string
			experiments_opt_in: number
			enabled: number | null
			rollout_percent: number | null
			audience: string | null
			user_enabled: number | null
			org_enabled: number | null
		}>()
	const { defaultEnabled } = getFeatureFlagDefinition(key)
	const defaultAudience = getFeatureFlagDefaultAudience(key)
	for (const row of rows.results) {
		const evaluation = evaluateFlagState({
			key,
			rolloutSubject: row.id,
			overrideEnabled:
				row.user_enabled === null ? null : row.user_enabled === 1,
			orgEnabled: row.org_enabled === null ? null : row.org_enabled === 1,
			global:
				row.enabled === null
					? null
					: {
							enabled: row.enabled === 1,
							rolloutPercent: row.rollout_percent,
							audience: normalizeAudience(row.audience),
						},
			defaultEnabled,
			defaultAudience,
			experimentsOptIn: row.experiments_opt_in === 1,
		})
		if (evaluation.enabled) enabled.add(row.stable_user_id)
	}
	return enabled
}

type GlobalEvaluationRow = {
	key: string
	enabled: number
	rollout_percent: number | null
	audience: string | null
}

function d1ResultRows<T>(result: D1Result<T> | undefined): Array<T> {
	return result?.results ?? []
}

export async function getFeatureFlagEvaluationsForUser(
	db: D1Database,
	userId: number | null,
	orgContext: FeatureFlagOrgContext | { orgSlug: string } = null,
): Promise<Record<FeatureFlagKey, FeatureFlagEvaluation>> {
	const globalStatement = db.prepare(
		`SELECT key, enabled, rollout_percent, audience
			 FROM feature_flags`,
	)
	let globalRows: Array<GlobalEvaluationRow>
	let overrideRows: Array<OverrideEnabledRow> = []
	let orgRows: Array<OverrideEnabledRow> = []
	let experimentsOptIn = false
	if (userId === null) {
		const globalResult = await globalStatement.all<GlobalEvaluationRow>()
		globalRows = globalResult.results ?? []
	} else {
		const [globalResult, overrideResult, optInResult, orgResult] =
			await db.batch([
				globalStatement,
				db
					.prepare(
						`SELECT flag_key, enabled
				 FROM feature_flag_user_overrides
				 WHERE user_id = ?`,
					)
					.bind(userId),
				db
					.prepare(
						`SELECT experiments_opt_in FROM users WHERE id = ?${andLiveDeletedAtSql()}`,
					)
					.bind(userId),
				...(orgContext
					? [orgOverrideStatement(db, { userId, ...orgContext })]
					: []),
			])
		orgRows = d1ResultRows<OverrideEnabledRow>(
			orgResult as D1Result<OverrideEnabledRow> | undefined,
		)
		globalRows = d1ResultRows<GlobalEvaluationRow>(
			globalResult as D1Result<GlobalEvaluationRow>,
		)
		overrideRows = d1ResultRows<OverrideEnabledRow>(
			overrideResult as D1Result<OverrideEnabledRow>,
		)
		const optInRows = d1ResultRows<{ experiments_opt_in: number }>(
			optInResult as D1Result<{ experiments_opt_in: number }>,
		)
		experimentsOptIn = optInRows[0]?.experiments_opt_in === 1
	}
	const globalByKey = new Map(globalRows.map((row) => [row.key, row]))

	const overrideByKey = new Map<string, boolean>()
	for (const row of overrideRows) {
		overrideByKey.set(row.flag_key, row.enabled === 1)
	}

	const orgByKey = new Map<string, boolean>()
	for (const row of orgRows) {
		orgByKey.set(row.flag_key, row.enabled === 1)
	}

	const evaluations = {} as Record<FeatureFlagKey, FeatureFlagEvaluation>
	for (const key of featureFlagKeys) {
		const global = globalByKey.get(key)
		const overrideEnabled = overrideByKey.has(key)
			? (overrideByKey.get(key) ?? false)
			: null
		evaluations[key] = evaluateFlagState({
			key,
			rolloutSubject: userId,
			overrideEnabled,
			orgEnabled: orgByKey.get(key) ?? null,
			global: global
				? {
						enabled: global.enabled === 1,
						rolloutPercent: global.rollout_percent,
						audience: normalizeAudience(global.audience),
					}
				: null,
			defaultEnabled: getFeatureFlagDefinition(key).defaultEnabled,
			defaultAudience: getFeatureFlagDefaultAudience(key),
			experimentsOptIn,
		})
	}
	return evaluations
}

export async function getFeatureFlagsForUser(
	db: D1Database,
	userId: number | null,
	orgContext: FeatureFlagOrgContext = null,
): Promise<Record<FeatureFlagKey, boolean>> {
	const evaluations = await getFeatureFlagEvaluationsForUser(
		db,
		userId,
		orgContext,
	)
	const flags = {} as Record<FeatureFlagKey, boolean>
	for (const key of featureFlagKeys) {
		flags[key] = evaluations[key].enabled
	}
	return flags
}

export async function setFeatureFlagGlobalState(
	db: D1Database,
	input: {
		key: FeatureFlagKey
		enabled: boolean
		rolloutPercent: number | null
		audience?: unknown
		note?: unknown
		updatedBy: number
	},
): Promise<void> {
	assertValidRolloutPercent(input.rolloutPercent)
	if (input.rolloutPercent !== null && isGlobalOnlyFeatureFlag(input.key)) {
		throw new Error(
			'This flag only supports global on or off, not a percentage rollout.',
		)
	}
	// null note/audience = "leave unchanged" on update (defaults on first insert);
	// callers omit the field to preserve an existing operator value.
	const note = normalizeFeatureFlagNote(input.note)
	const audience = normalizeFeatureFlagAudience(input.audience)
	const insertAudience = audience ?? getFeatureFlagDefaultAudience(input.key)
	await db
		.prepare(
			`INSERT INTO feature_flags (key, enabled, rollout_percent, note, audience, updated_by, updated_at)
			 VALUES (?, ?, ?, COALESCE(?, ''), ?, ?, CURRENT_TIMESTAMP)
			 ON CONFLICT(key) DO UPDATE SET
				enabled = excluded.enabled,
				rollout_percent = excluded.rollout_percent,
				note = COALESCE(?, feature_flags.note),
				audience = COALESCE(?, feature_flags.audience),
				updated_by = excluded.updated_by,
				updated_at = CURRENT_TIMESTAMP`,
		)
		.bind(
			input.key,
			input.enabled ? 1 : 0,
			input.rolloutPercent,
			note,
			insertAudience,
			input.updatedBy,
			note,
			audience,
		)
		.run()
}

const featureFlagUserOverrideUpsertSql = `INSERT INTO feature_flag_user_overrides (flag_key, user_id, enabled, updated_by, updated_at)
			 VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
			 ON CONFLICT(flag_key, user_id) DO UPDATE SET
				enabled = excluded.enabled,
				updated_by = excluded.updated_by,
				updated_at = CURRENT_TIMESTAMP`

export async function setFeatureFlagUserOverride(
	db: D1Database,
	input: {
		key: FeatureFlagKey
		userId: number
		enabled: boolean
		updatedBy: number
	},
): Promise<void> {
	await db
		.prepare(featureFlagUserOverrideUpsertSql)
		.bind(input.key, input.userId, input.enabled ? 1 : 0, input.updatedBy)
		.run()
}

/**
 * Apply several per-user overrides in one D1 batch so related opt-ins commit
 * together or not at all.
 */
export async function setFeatureFlagUserOverrides(
	db: D1Database,
	overrides: ReadonlyArray<{
		key: FeatureFlagKey
		userId: number
		enabled: boolean
		updatedBy: number
	}>,
): Promise<void> {
	if (overrides.length === 0) return
	if (overrides.length === 1) {
		const [only] = overrides
		if (!only) return
		await setFeatureFlagUserOverride(db, only)
		return
	}
	await db.batch(
		overrides.map((override) =>
			db
				.prepare(featureFlagUserOverrideUpsertSql)
				.bind(
					override.key,
					override.userId,
					override.enabled ? 1 : 0,
					override.updatedBy,
				),
		),
	)
}

export async function clearFeatureFlagUserOverride(
	db: D1Database,
	input: { key: FeatureFlagKey; userId: number },
): Promise<boolean> {
	const result = await db
		.prepare(
			`DELETE FROM feature_flag_user_overrides
			 WHERE flag_key = ? AND user_id = ?`,
		)
		.bind(input.key, input.userId)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function setFeatureFlagOrgOverride(
	db: D1Database,
	input: {
		key: FeatureFlagKey
		orgId: string
		enabled: boolean
		note?: unknown
		updatedByStableUserId: string | null
	},
): Promise<void> {
	// null note = "leave unchanged" on update, like the global row.
	const note = normalizeFeatureFlagNote(input.note)
	await db
		.prepare(
			`INSERT INTO feature_flag_org_overrides
				(flag_key, org_id, enabled, note, updated_by, updated_at)
			 VALUES (?, ?, ?, COALESCE(?, ''), ?, CURRENT_TIMESTAMP)
			 ON CONFLICT(flag_key, org_id) DO UPDATE SET
				enabled = excluded.enabled,
				note = COALESCE(?, feature_flag_org_overrides.note),
				updated_by = excluded.updated_by,
				updated_at = CURRENT_TIMESTAMP`,
		)
		.bind(
			input.key,
			input.orgId,
			input.enabled ? 1 : 0,
			note,
			input.updatedByStableUserId,
			note,
		)
		.run()
}

export async function clearFeatureFlagOrgOverride(
	db: D1Database,
	input: { key: FeatureFlagKey; orgId: string },
): Promise<boolean> {
	const result = await db
		.prepare(
			`DELETE FROM feature_flag_org_overrides
			 WHERE flag_key = ? AND org_id = ?`,
		)
		.bind(input.key, input.orgId)
		.run()
	return (result.meta.changes ?? 0) > 0
}

type OrgOverrideFlagRow = {
	flag_key: string
	org_id: string
	slug: string
	display_name: string | null
	personal: number
	enabled: number
	note: string
	updated_by: string | null
	updated_at: string
}

export async function listFeatureFlagsForAdmin(
	db: D1Database,
): Promise<Array<AdminFeatureFlag>> {
	const globalResult = await db
		.prepare(
			`SELECT f.key, f.enabled, f.rollout_percent, f.audience, f.note,
				u.stable_user_id AS updated_by_stable_user_id, f.updated_at
			 FROM feature_flags f
			 LEFT JOIN users u ON u.id = f.updated_by AND u.deleted_at IS NULL`,
		)
		.all<GlobalFlagRow>()
	const globalByKey = new Map(
		(globalResult.results ?? []).map((row) => [row.key, row]),
	)

	const overrideResult = await db
		.prepare(
			`SELECT o.flag_key, o.user_id, o.enabled, o.updated_at, u.username,
				u.stable_user_id
			 FROM feature_flag_user_overrides o
			 JOIN users u ON u.id = o.user_id
			 WHERE u.deleted_at IS NULL
			 ORDER BY o.flag_key ASC, u.username ASC`,
		)
		.all<OverrideFlagRow>()
	const overridesByKey = new Map<
		string,
		Array<AdminFeatureFlag['overrides'][number]>
	>()
	for (const row of overrideResult.results ?? []) {
		const list = overridesByKey.get(row.flag_key) ?? []
		list.push({
			stableUserId: row.stable_user_id,
			username: row.username,
			enabled: row.enabled === 1,
			updatedAt: row.updated_at,
		})
		overridesByKey.set(row.flag_key, list)
	}

	const orgOverrideResult = await db
		.prepare(
			`SELECT f.flag_key, f.org_id, o.slug, o.display_name,
				EXISTS (
					SELECT 1 FROM users pu WHERE pu.personal_org_id = o.id
				) AS personal,
				f.enabled, f.note, f.updated_by, f.updated_at
			 FROM feature_flag_org_overrides f
			 JOIN orgs o ON o.id = f.org_id${andLiveDeletedAtSql('o')}
			 ORDER BY f.flag_key ASC, o.slug ASC`,
		)
		.all<OrgOverrideFlagRow>()
	const orgOverridesByKey = new Map<
		string,
		Array<AdminFeatureFlag['orgOverrides'][number]>
	>()
	for (const row of orgOverrideResult.results ?? []) {
		const list = orgOverridesByKey.get(row.flag_key) ?? []
		list.push({
			orgId: row.org_id,
			slug: row.slug,
			displayName: row.display_name,
			personal: row.personal === 1,
			enabled: row.enabled === 1,
			note: row.note,
			updatedByStableUserId: row.updated_by,
			updatedAt: row.updated_at,
		})
		orgOverridesByKey.set(row.flag_key, list)
	}

	const repoOverrideKeyResult = await db
		.prepare(`SELECT DISTINCT flag_key FROM feature_flag_repo_overrides`)
		.all<{ flag_key: string }>()

	const flags: Array<AdminFeatureFlag> = []
	const seenKeys = new Set<string>()

	for (const definition of featureFlagDefinitions) {
		seenKeys.add(definition.key)
		const global = globalByKey.get(definition.key)
		flags.push({
			key: definition.key,
			description: definition.description,
			defaultEnabled: definition.defaultEnabled,
			defaultAudience: getFeatureFlagDefaultAudience(definition.key),
			stale: false,
			successMetric:
				getFeatureFlagDefinition(definition.key).successMetric ?? null,
			global: global
				? {
						enabled: global.enabled === 1,
						rolloutPercent: isGlobalOnlyFeatureFlag(definition.key)
							? null
							: global.rollout_percent,
						audience: isGlobalOnlyFeatureFlag(definition.key)
							? 'everyone'
							: normalizeAudience(global.audience),
						note: global.note,
						updatedByStableUserId: global.updated_by_stable_user_id,
						updatedAt: global.updated_at,
					}
				: null,
			overrides: overridesByKey.get(definition.key) ?? [],
			orgOverrides: orgOverridesByKey.get(definition.key) ?? [],
		})
	}

	const staleKeys = new Set<string>()
	for (const key of globalByKey.keys()) {
		if (!seenKeys.has(key)) staleKeys.add(key)
	}
	for (const key of overridesByKey.keys()) {
		if (!seenKeys.has(key)) staleKeys.add(key)
	}
	for (const key of orgOverridesByKey.keys()) {
		if (!seenKeys.has(key)) staleKeys.add(key)
	}
	for (const row of repoOverrideKeyResult.results ?? []) {
		if (!seenKeys.has(row.flag_key)) staleKeys.add(row.flag_key)
	}

	for (const key of [...staleKeys].sort()) {
		const global = globalByKey.get(key)
		flags.push({
			key,
			description: null,
			defaultEnabled: null,
			defaultAudience: null,
			stale: true,
			successMetric: null,
			global: global
				? {
						enabled: global.enabled === 1,
						rolloutPercent: global.rollout_percent,
						audience: normalizeAudience(global.audience),
						note: global.note,
						updatedByStableUserId: global.updated_by_stable_user_id,
						updatedAt: global.updated_at,
					}
				: null,
			overrides: overridesByKey.get(key) ?? [],
			orgOverrides: orgOverridesByKey.get(key) ?? [],
		})
	}

	return flags
}

export type StaleFeatureFlagRowCounts = {
	global: number
	userOverrides: number
	orgOverrides: number
	repoOverrides: number
}

function assertStaleFeatureFlagKey(key: string) {
	if (isFeatureFlagKey(key)) {
		throw new Error(
			`Cannot delete registry feature flag "${key}". Remove it from the code registry first.`,
		)
	}
}

export function totalStaleFeatureFlagRows(counts: StaleFeatureFlagRowCounts) {
	return (
		counts.global +
		counts.userOverrides +
		counts.orgOverrides +
		counts.repoOverrides
	)
}

export async function countStaleFeatureFlagRows(
	db: D1Database,
	key: string,
): Promise<StaleFeatureFlagRowCounts> {
	assertStaleFeatureFlagKey(key)
	const row = await db
		.prepare(
			`SELECT
				(SELECT COUNT(*) FROM feature_flags WHERE key = ?1) AS global,
				(SELECT COUNT(*) FROM feature_flag_user_overrides WHERE flag_key = ?1) AS user_overrides,
				(SELECT COUNT(*) FROM feature_flag_org_overrides WHERE flag_key = ?1) AS org_overrides,
				(SELECT COUNT(*) FROM feature_flag_repo_overrides WHERE flag_key = ?1) AS repo_overrides`,
		)
		.bind(key)
		.first<{
			global: number
			user_overrides: number
			org_overrides: number
			repo_overrides: number
		}>()
	return {
		global: row?.global ?? 0,
		userOverrides: row?.user_overrides ?? 0,
		orgOverrides: row?.org_overrides ?? 0,
		repoOverrides: row?.repo_overrides ?? 0,
	}
}

export async function deleteStaleFeatureFlag(
	db: D1Database,
	key: string,
): Promise<StaleFeatureFlagRowCounts> {
	assertStaleFeatureFlagKey(key)

	const [userOverrides, repoOverrides, orgOverrides, global] = await db.batch([
		db
			.prepare(`DELETE FROM feature_flag_user_overrides WHERE flag_key = ?`)
			.bind(key),
		db
			.prepare(`DELETE FROM feature_flag_repo_overrides WHERE flag_key = ?`)
			.bind(key),
		db
			.prepare(`DELETE FROM feature_flag_org_overrides WHERE flag_key = ?`)
			.bind(key),
		db.prepare(`DELETE FROM feature_flags WHERE key = ?`).bind(key),
	])
	const changes = (result: D1Result | undefined) => result?.meta.changes ?? 0
	return {
		global: changes(global),
		userOverrides: changes(userOverrides),
		orgOverrides: changes(orgOverrides),
		repoOverrides: changes(repoOverrides),
	}
}
