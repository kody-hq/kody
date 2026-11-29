import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { McpCallerError } from '#mcp/caller-error.ts'
import { getCommunityListingByOwnerAndPackage } from '#worker/community/repo.ts'
import { getOrgBySlug } from '#worker/orgs/repo.ts'
import {
	getSavedPackageByName,
	listSavedPackagesByIds,
	listSavedPackagesByUserId,
} from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { loadPublishedEntitySource } from '#worker/repo/published-source.ts'
import {
	type AppStarterFieldError,
	type AppStarterManifest,
	validateAppStarterManifest,
} from './manifest.ts'
import {
	type AppStarterRow,
	deleteAppStarterRow,
	insertAppStarterRow,
	listAppStarterRows,
	saveAppStarterRows,
} from './repo.ts'
import { readSharedTokenUsage } from './shared-tokens.ts'

/** Starters are ordinary packages owned by this org. */
export const appStarterOrgSlug = 'kody'

export const maxAppStarterNoteLength = 500

export type AppStarterCheck = {
	id: string
	label: string
	ok: boolean
	detail: string
}

export type AppStarterInspection = {
	packageId: string
	packageName: string
	updatedAt: string
	listingId: string | null
	starter: AppStarterManifest | null
	checks: Array<AppStarterCheck>
	problems: Array<AppStarterFieldError>
}

export type AppStarterEntry = AppStarterInspection & {
	rank: number
	enabled: boolean
	note: string | null
}

/**
 * A starter request the admin can fix from the message (bad ref, unknown
 * package, duplicate, failed fields). Web admin maps `status` to the response;
 * MCP keeps it off Sentry as a caller error.
 */
export class AppStarterError extends McpCallerError {
	readonly status: 400 | 404 | 409
	readonly fieldErrors: Array<AppStarterFieldError>
	constructor(
		message: string,
		status: 400 | 404 | 409,
		fieldErrors: Array<AppStarterFieldError> = [],
	) {
		super(message)
		this.name = 'AppStarterError'
		this.status = status
		this.fieldErrors = fieldErrors
	}
}

const manifestFields = [
	'name',
	'description',
	'whenToUse',
	'tags',
	'preview',
	'capabilities',
	'customize.themeTokens',
	'customize.routes',
	'customize.content',
] as const

const missingFieldDetail = 'Missing from the kody.starter key in package.json.'

const loadStarterOrg = Effect.fn('app-starters.service.loadStarterOrg')(
	function* (env: Env) {
		const org = yield* legacy('orgs.getOrgBySlug', () =>
			getOrgBySlug(env.APP_DB, appStarterOrgSlug),
		)
		if (!org) {
			return yield* Effect.fail(
				new AppStarterError(
					`The @${appStarterOrgSlug} org was not found.`,
					404,
				),
			)
		}
		return org
	},
)

function parseStarterPackageName(
	packageRef: string,
): Effect.Effect<string, AppStarterError> {
	const match = /^(?:@([^/\s]+)\/)?([^/\s@]+)$/.exec(packageRef.trim())
	if (!match) {
		return Effect.fail(
			new AppStarterError(
				`Enter a package as @${appStarterOrgSlug}/package-name.`,
				400,
			),
		)
	}
	const scope = (match[1] ?? appStarterOrgSlug).toLowerCase()
	if (scope !== appStarterOrgSlug) {
		return Effect.fail(
			new AppStarterError(
				`Starters are packages in the @${appStarterOrgSlug} org. Enter @${appStarterOrgSlug}/${match[2]}.`,
				400,
			),
		)
	}
	return Effect.succeed(`@${appStarterOrgSlug}/${match[2]!.toLowerCase()}`)
}

function readPath(value: unknown, path: string) {
	let current = value
	for (const key of path.split('.')) {
		if (!current || typeof current !== 'object') return undefined
		current = (current as Record<string, unknown>)[key]
	}
	return current
}

function describeValue(value: unknown) {
	return Array.isArray(value) ? value.join(', ') : String(value)
}

function hasPackagePath(files: Record<string, string>, path: string) {
	const normalized = path.replace(/^\.\//, '').replace(/\/+$/, '')
	return (
		Object.hasOwn(files, normalized) ||
		Object.keys(files).some((file) => file.startsWith(`${normalized}/`))
	)
}

function manifestChecks(input: {
	packageJson: unknown
	files: Record<string, string> | null
}) {
	const result = validateAppStarterManifest(input.packageJson)
	const starterValue = readPath(input.packageJson, 'kody.starter')
	const errors = result.ok ? [] : result.fieldErrors
	const checks: Array<AppStarterCheck> = manifestFields.map((field) => {
		const value = readPath(starterValue, field)
		const error = errors.find(
			(entry) =>
				entry.field === `kody.starter.${field}` ||
				entry.field.startsWith(`kody.starter.${field}.`),
		)
		if (value === undefined) {
			return { id: field, label: field, ok: false, detail: missingFieldDetail }
		}
		if (error) {
			return { id: field, label: field, ok: false, detail: error.message }
		}
		return { id: field, label: field, ok: true, detail: describeValue(value) }
	})
	const extraKeys = errors.filter(
		(entry) =>
			!manifestFields.some(
				(field) =>
					entry.field === `kody.starter.${field}` ||
					entry.field.startsWith(`kody.starter.${field}.`),
			) && entry.field !== 'kody.starter',
	)
	for (const extra of extraKeys) {
		checks.push({
			id: extra.field,
			label: extra.field.replace(/^kody\.starter\./, ''),
			ok: false,
			detail: extra.message,
		})
	}
	if (input.files) {
		for (const check of checks) {
			if (!check.ok) continue
			if (check.id === 'preview' || check.id.startsWith('customize.')) {
				if (!hasPackagePath(input.files, check.detail)) {
					check.ok = false
					check.detail = `${check.detail} was not found in the package.`
				}
			}
		}
	}
	return { starter: result.ok ? result.starter : null, checks }
}

/** Reads the published package and checks it against the starter contract. */
const inspectStarterPackage = Effect.fn(
	'app-starters.service.inspectStarterPackage',
)(function* (
	env: Env,
	savedPackage: SavedPackageRecord,
	options: { checkFiles: boolean } = { checkFiles: true },
) {
	const { files, packageJson } = yield* Effect.gen(function* () {
		const published = yield* legacy('repo.loadPublishedEntitySource', () =>
			loadPublishedEntitySource({
				env,
				userId: savedPackage.userId,
				sourceId: savedPackage.sourceId,
			}),
		)
		const parsed = yield* Effect.try({
			try: () =>
				JSON.parse(published.files['package.json'] ?? 'null') as unknown,
			catch: (cause) => cause,
		})
		return {
			files: published.files as Record<string, string> | null,
			packageJson: parsed,
		}
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.error('app-starter-source-read-failed', {
					packageId: savedPackage.id,
					error,
				})
				return {
					files: null as Record<string, string> | null,
					packageJson: null as unknown,
				}
			}),
		),
	)
	const { starter, checks } = manifestChecks({
		packageJson,
		files: options.checkFiles ? files : null,
	})
	checks.push(
		savedPackage.hasApp
			? {
					id: 'appEntry',
					label: 'Package app entry',
					ok: true,
					detail: 'This is a package app with an app entry.',
				}
			: {
					id: 'appEntry',
					label: 'Package app entry',
					ok: false,
					detail: 'Add kody.app.entry so this package serves an app.',
				},
	)
	if (options.checkFiles) {
		const themePath = starter?.customize.themeTokens.replace(/^\.\//, '')
		const css = themePath && files ? files[themePath] : undefined
		const usage = css === undefined ? null : readSharedTokenUsage(css)
		const tokensOk =
			usage !== null && usage.missing.length === 0 && usage.hasDark
		checks.push({
			id: 'tokens',
			label: 'Shared CSS tokens',
			ok: tokensOk,
			detail: tokensOk
				? 'Uses the shared CSS custom property names.'
				: usage && usage.missing.length > 0
					? `The theme file does not use the shared token names. Add ${usage.missing.join(', ')}.`
					: usage
						? 'The theme file does not set dark values for the shared token names.'
						: 'The theme file does not use the shared token names.',
		})
		const themeCheck = checks.find(
			(check) => check.id === 'customize.themeTokens',
		)
		if (themeCheck?.ok && !tokensOk) {
			themeCheck.ok = false
			themeCheck.detail = `${themeCheck.detail} does not use the shared CSS custom property names.`
		}
	}
	const listing = yield* legacy(
		'community.getCommunityListingByOwnerAndPackage',
		() =>
			getCommunityListingByOwnerAndPackage(env.APP_DB, {
				ownerUserId: savedPackage.userId,
				packageId: savedPackage.id,
			}),
	)
	const listingId = listing?.status === 'active' ? listing.id : null
	checks.push({
		id: 'listing',
		label: 'Public listing',
		ok: listingId !== null,
		detail: listingId
			? 'Listed publicly, so agents can fork it.'
			: 'List the package publicly so agents can fork it.',
	})
	const inspection: AppStarterInspection = {
		packageId: savedPackage.id,
		packageName: savedPackage.name,
		updatedAt: savedPackage.updatedAt,
		listingId,
		starter,
		checks,
		problems: checks
			.filter((check) => !check.ok)
			.map((check) => ({ field: check.label, message: check.detail })),
	}
	return inspection
})

const loadEntries = Effect.fn('app-starters.service.loadEntries')(function* (
	env: Env,
	rows: Array<AppStarterRow>,
	options: { checkFiles: boolean },
) {
	if (rows.length === 0) return [] as Array<AppStarterEntry>
	const org = yield* loadStarterOrg(env)
	const packages = yield* legacy(
		'package-registry.listSavedPackagesByIds',
		() =>
			listSavedPackagesByIds(env.APP_DB, {
				userId: org.id,
				packageIds: rows.map((row) => row.packageId),
			}),
	)
	const packagesById = new Map(packages.map((pkg) => [pkg.id, pkg]))
	return yield* Effect.forEach(
		rows,
		(row) =>
			Effect.gen(function* () {
				const savedPackage = packagesById.get(row.packageId)
				if (savedPackage) {
					const inspected = yield* inspectStarterPackage(
						env,
						savedPackage,
						options,
					)
					const entry: AppStarterEntry = {
						...row,
						...inspected,
					}
					return entry
				}
				const check = {
					id: 'package',
					label: 'package',
					ok: false,
					detail: `The package is no longer in the @${appStarterOrgSlug} org.`,
				}
				const missingEntry: AppStarterEntry = {
					...row,
					packageName: row.packageId,
					updatedAt: '',
					listingId: null,
					starter: null,
					checks: [check],
					problems: [{ field: check.label, message: check.detail }],
				}
				return missingEntry
			}),
		{ concurrency: 'unbounded' },
	)
})

/** Every starter on the list. A starter that stops passing stays, marked failed. */
export const listAdminAppStarters = Effect.fn(
	'app-starters.service.listAdminAppStarters',
)(function* (env: Env) {
	const rows = yield* listAppStarterRows(env.APP_DB)
	return yield* loadEntries(env, rows, {
		checkFiles: true,
	})
})

/** Enabled starters in rank order whose package still meets the starter contract. */
export const listRecommendedAppStarters = Effect.fn(
	'app-starters.service.listRecommendedAppStarters',
)(function* (env: Env, input: { limit?: number; budgetMs?: number } = {}) {
	const limit = input.limit ?? 5
	const startedAt = yield* Clock.currentTimeMillis
	const deadline = startedAt + (input.budgetMs ?? Infinity)
	const rows = yield* withinMs(
		listAppStarterRows(env.APP_DB, { enabledOnly: true }),
		deadline - (yield* Clock.currentTimeMillis),
	)
	if (!rows) return []
	const recommended: Array<AppStarterEntry & { starter: AppStarterManifest }> =
		[]
	for (
		let start = 0;
		start < rows.length && recommended.length < limit;
		start += limit
	) {
		const entries = yield* withinMs(
			loadEntries(env, rows.slice(start, start + limit), {
				checkFiles: true,
			}).pipe(
				Effect.catch((error: unknown) =>
					Effect.sync(() => {
						console.error('app-starters-recommendation-batch-failed', error)
						return null
					}),
				),
			),
			deadline - (yield* Clock.currentTimeMillis),
		)
		// Out of time or failed: keep the starters already validated.
		// Permanent: starter packages can fail to load and search must still answer.
		if (!entries) break
		recommended.push(
			...entries.filter(
				(entry): entry is AppStarterEntry & { starter: AppStarterManifest } =>
					entry.starter !== null && entry.problems.length === 0,
			),
		)
	}
	return recommended.slice(0, limit)
})

/** @kody packages an admin can still add, newest first. */
export const listAppStarterCandidates = Effect.fn(
	'app-starters.service.listAppStarterCandidates',
)(function* (env: Env) {
	const org = yield* loadStarterOrg(env)
	const [packages, rows] = yield* Effect.all(
		[
			legacy('package-registry.listSavedPackagesByUserId', () =>
				listSavedPackagesByUserId(env.APP_DB, { userId: org.id }),
			),
			listAppStarterRows(env.APP_DB),
		],
		{ concurrency: 'unbounded' },
	)
	const listed = new Set(rows.map((row) => row.packageId))
	return packages
		.filter((pkg) => !listed.has(pkg.id))
		.map((pkg) => ({ packageName: pkg.name, kodyId: pkg.kodyId }))
})

const findStarterPackage = Effect.fn('app-starters.service.findStarterPackage')(
	function* (env: Env, packageRef: string) {
		const packageName = yield* parseStarterPackageName(packageRef)
		const org = yield* loadStarterOrg(env)
		const savedPackage = yield* legacy(
			'package-registry.getSavedPackageByName',
			() =>
				getSavedPackageByName(env.APP_DB, {
					userId: org.id,
					name: packageName,
				}),
		)
		if (!savedPackage) {
			return yield* Effect.fail(
				new AppStarterError(`${packageName} was not found.`, 404),
			)
		}
		return savedPackage
	},
)

/** The add form's checklist for one candidate package. */
export const inspectAppStarterCandidate = Effect.fn(
	'app-starters.service.inspectAppStarterCandidate',
)(function* (env: Env, packageRef: string) {
	const savedPackage = yield* findStarterPackage(env, packageRef)
	return yield* inspectStarterPackage(env, savedPackage)
})

function normalizeNote(
	note: string | null | undefined,
): Effect.Effect<string | null, AppStarterError> {
	const trimmed = note?.trim() ?? ''
	if (trimmed.length > maxAppStarterNoteLength) {
		return Effect.fail(
			new AppStarterError(
				`Keep the note under ${String(maxAppStarterNoteLength)} characters.`,
				400,
			),
		)
	}
	return Effect.succeed(trimmed || null)
}

/** Only rows whose settings changed, so a save never rewrites another admin's edit. */
function changedRows(
	before: Array<AppStarterRow>,
	after: Array<AppStarterRow>,
) {
	const previous = new Map(before.map((row) => [row.packageId, row]))
	return after.filter((row) => {
		const prior = previous.get(row.packageId)
		return (
			!prior ||
			prior.rank !== row.rank ||
			prior.enabled !== row.enabled ||
			prior.note !== row.note
		)
	})
}

function placeAtRank(
	rows: Array<AppStarterRow>,
	packageId: string,
	rank: number | undefined,
) {
	const ordered = [...rows]
	if (rank !== undefined) {
		const from = ordered.findIndex((row) => row.packageId === packageId)
		const [moved] = ordered.splice(from, 1)
		const to = Math.min(Math.max(Math.trunc(rank), 1), ordered.length + 1) - 1
		ordered.splice(to, 0, moved!)
	}
	return ordered.map((row, index) => ({ ...row, rank: index + 1 }))
}

/** Adds a published @kody package after every starter check passes. */
export const addAppStarter = Effect.fn('app-starters.service.addAppStarter')(
	function* (input: {
		env: Env
		packageRef: string
		note?: string | null
		enabled?: boolean
		rank?: number
	}) {
		const note = yield* normalizeNote(input.note)
		const savedPackage = yield* findStarterPackage(input.env, input.packageRef)
		const rows = yield* listAppStarterRows(input.env.APP_DB)
		if (rows.some((row) => row.packageId === savedPackage.id)) {
			return yield* Effect.fail(
				new AppStarterError(
					`${savedPackage.name} is already a starter. To change its rank, note, or enabled state, update the existing starter (package id ${savedPackage.id}) instead of adding it again.`,
					409,
				),
			)
		}
		const { problems } = yield* inspectStarterPackage(input.env, savedPackage)
		if (problems.length > 0) {
			return yield* Effect.fail(
				new AppStarterError(
					`${savedPackage.name} is not a valid starter. Fix these fields:\n${problems
						.map((problem) => `${problem.field}: ${problem.message}`)
						.join('\n')}`,
					400,
					problems,
				),
			)
		}
		const row: AppStarterRow = {
			packageId: savedPackage.id,
			rank: (rows.at(-1)?.rank ?? 0) + 1,
			enabled: input.enabled ?? true,
			note,
		}
		yield* insertAppStarterRow(input.env.APP_DB, row)
		if (input.rank !== undefined && input.rank < row.rank) {
			yield* saveAppStarterRows(
				input.env.APP_DB,
				changedRows(
					[...rows, row],
					placeAtRank([...rows, row], row.packageId, input.rank),
				),
			)
		}
		return yield* listAdminAppStarters(input.env)
	},
)

/** Moves, enables, disables, or re-notes a starter. Ranks stay 1..n. */
export const updateAppStarter = Effect.fn(
	'app-starters.service.updateAppStarter',
)(function* (input: {
	env: Env
	packageId: string
	rank?: number
	enabled?: boolean
	note?: string | null
}) {
	const rows = yield* listAppStarterRows(input.env.APP_DB)
	const current = rows.find((row) => row.packageId === input.packageId)
	if (!current) {
		return yield* Effect.fail(
			new AppStarterError('That starter is not on the list.', 404),
		)
	}
	const note =
		input.note === undefined ? current.note : yield* normalizeNote(input.note)
	const updated = rows.map((row) =>
		row.packageId === input.packageId
			? { ...row, enabled: input.enabled ?? row.enabled, note }
			: row,
	)
	yield* saveAppStarterRows(
		input.env.APP_DB,
		changedRows(rows, placeAtRank(updated, input.packageId, input.rank)),
	)
	return yield* listAdminAppStarters(input.env)
})

/** Saves a full new order. Every listed starter must appear exactly once. */
export const reorderAppStarters = Effect.fn(
	'app-starters.service.reorderAppStarters',
)(function* (input: { env: Env; packageIds: Array<string> }) {
	const rows = yield* listAppStarterRows(input.env.APP_DB)
	const byId = new Map(rows.map((row) => [row.packageId, row]))
	const unique = new Set(input.packageIds)
	if (
		unique.size !== input.packageIds.length ||
		unique.size !== rows.length ||
		input.packageIds.some((id) => !byId.has(id))
	) {
		return yield* Effect.fail(
			new AppStarterError(
				'The starter list changed. Reload and try again.',
				409,
			),
		)
	}
	yield* saveAppStarterRows(
		input.env.APP_DB,
		changedRows(
			rows,
			input.packageIds.map((id, index) => ({
				...byId.get(id)!,
				rank: index + 1,
			})),
		),
	)
	return yield* listAdminAppStarters(input.env)
})

/** Takes a package off the list. The package itself is untouched. */
export const removeAppStarter = Effect.fn(
	'app-starters.service.removeAppStarter',
)(function* (input: { env: Env; packageId: string }) {
	const rows = yield* listAppStarterRows(input.env.APP_DB)
	if (!rows.some((row) => row.packageId === input.packageId)) {
		return yield* Effect.fail(
			new AppStarterError('That starter is not on the list.', 404),
		)
	}
	yield* deleteAppStarterRow(input.env.APP_DB, input.packageId)
	const remaining = rows.filter((row) => row.packageId !== input.packageId)
	yield* saveAppStarterRows(
		input.env.APP_DB,
		changedRows(remaining, placeAtRank(remaining, input.packageId, undefined)),
	)
	return yield* listAdminAppStarters(input.env)
})

function withinMs<T, E, R>(
	effect: Effect.Effect<T, E, R>,
	ms: number,
): Effect.Effect<T | null, E, R> {
	if (ms === Infinity) return effect
	return effect.pipe(
		Effect.timeoutOrElse({
			duration: Duration.millis(Math.max(0, ms)),
			orElse: () => Effect.succeed(null),
		}),
	)
}
