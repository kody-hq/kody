import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Cause from 'effect/Cause'
import {
	AppStarterError,
	type AppStarterInspection,
	inspectAppStarterCandidate,
	listAdminAppStarters,
	listAppStarterCandidates,
} from '#worker/app-starters/service.ts'
import type { AdminStarterTemplatesLoaderData } from '#universal/loader-data.ts'

function previewUrlFor(inspection: AppStarterInspection) {
	const preview = inspection.checks.find((check) => check.id === 'preview')
	if (!preview?.ok || !inspection.listingId) return null
	const path = preview.detail
		.replace(/^\.\//, '')
		.split('/')
		.map(encodeURIComponent)
		.join('/')
	return `/community/${encodeURIComponent(inspection.listingId)}/raw/${path}`
}

export const loadAdminStarterTemplatesData = Effect.fn(
	'admin-starter-templates-data.loadAdminStarterTemplatesData',
)(function* (
	env: Env,
	input: { candidatePackage?: string | null } = {},
): Effect.fn.Return<AdminStarterTemplatesLoaderData, unknown> {
	const [entries, candidates] = yield* Effect.all(
		[
			legacy('admin-starter-templates-data.listAdminAppStarters', () =>
				listAdminAppStarters(env),
			),
			legacy('admin-starter-templates-data.listAppStarterCandidates', () =>
				listAppStarterCandidates(env),
			).pipe(
				Effect.catch((error: unknown) =>
					Effect.sync(() => {
						// The picker shows no candidates; the starter list still loads.
						console.error('app-starter-candidates-load-failed', error)
						return []
					}),
				),
			),
		],
		{ concurrency: 'unbounded' },
	)
	let candidate: AdminStarterTemplatesLoaderData['candidate'] = null
	let candidateError: string | null = null
	const { candidatePackage } = input
	if (candidatePackage) {
		yield* Effect.gen(function* () {
			const inspection = yield* legacy(
				'admin-starter-templates-data.inspectAppStarterCandidate',
				() => inspectAppStarterCandidate(env, candidatePackage),
			)
			candidate = {
				packageName: inspection.packageName,
				checks: inspection.checks,
				previewPath: inspection.starter?.preview ?? null,
				previewUrl: previewUrlFor(inspection),
				canAdd: inspection.problems.length === 0,
			}
		}).pipe(
			Effect.catchCause((caughtCause) =>
				Effect.gen(function* () {
					const error = Cause.squash(caughtCause)

					if (!(error instanceof AppStarterError))
						return yield* Effect.fail(error)
					candidateError = error.message
				}),
			),
		)
	}
	return {
		ok: true,
		starters: entries.map((entry) => ({
			packageId: entry.packageId,
			packageName: entry.packageName,
			rank: entry.rank,
			enabled: entry.enabled,
			note: entry.note,
			updatedAt: entry.updatedAt,
			name: entry.starter?.name ?? entry.packageName,
			description: entry.starter?.description ?? '',
			tags: entry.starter?.tags ?? [],
			previewUrl: previewUrlFor(entry),
			status: entry.problems.length === 0 ? 'ready' : 'failed',
		})),
		candidates,
		candidate,
		candidateError,
	}
})
