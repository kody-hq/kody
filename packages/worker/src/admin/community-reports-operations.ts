import * as Effect from 'effect/Effect'
import { recoverThrown } from '#worker/admin/recover-thrown.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	adminOperationFailure,
	adminOperationResult,
} from './operation-result.ts'
import { z } from 'zod'
import { requireUserWithRole } from '#app/permissions-server.ts'
import { CommunityActionError } from '#worker/community/errors.ts'
import {
	banCommunityUser,
	resolveCommunityReport,
} from '#worker/community/service.ts'
import { getCommunityReportById } from '#worker/community/repo.ts'

type ReportInput = {
	env: Env
	request: Request
	reportId: string
	note?: string
}
const moderateReport = Effect.fn('community-reports-operations.moderateReport')(
	function* (
		input: ReportInput,
		write: (context: {
			adminUserId: Awaited<
				ReturnType<typeof requireUserWithRole>
			>['mcpUser']['userId']
			report: NonNullable<Awaited<ReturnType<typeof getCommunityReportById>>>
			note?: string
		}) => Effect.Effect<void, unknown>,
		errorMessage: string,
	) {
		const actor = yield* legacy('requireUserWithRole', () =>
			requireUserWithRole(input.request, input.env, 'admin'),
		)
		const parsed = z
			.object({ reportId: z.string().min(1), note: z.string().optional() })
			.safeParse(input)
		if (!parsed.success)
			return yield* adminOperationFailure(
				{
					ok: false,
					error: parsed.error.issues[0]?.message ?? 'Invalid request body.',
				},
				400,
			)
		const report = yield* legacy('getCommunityReportById', () =>
			getCommunityReportById(input.env.APP_DB, parsed.data.reportId),
		)
		if (!report)
			return yield* adminOperationFailure(
				{ ok: false, error: 'Report not found.' },
				404,
			)
		const tried = yield* Effect.gen(function* () {
			yield* write({
				adminUserId: actor.mcpUser.userId,
				report,
				note: parsed.data.note?.trim() || undefined,
			})
			return { done: false as const }
		}).pipe(
			recoverThrown((error) =>
				Effect.gen(function* () {
					if (error instanceof CommunityActionError)
						return {
							done: true as const,
							value: yield* adminOperationFailure(
								{ ok: false, error: error.message },
								400,
							),
						}
					console.error(errorMessage, error)
					return {
						done: true as const,
						value: yield* adminOperationFailure(
							{ ok: false, error: errorMessage },
							500,
						),
					}
				}),
			),
		)
		if (tried.done) return tried.value
		return adminOperationResult({ ok: true })
	},
)
export const dismissAdminCommunityReport = Effect.fn(
	'community-reports-operations.dismissAdminCommunityReport',
)(function* (input: ReportInput) {
	return yield* moderateReport(
		input,
		Effect.fnUntraced(function* ({ adminUserId, note }) {
			yield* legacy('resolveCommunityReport', () =>
				resolveCommunityReport({
					env: input.env,
					adminUserId,
					reportId: input.reportId,
					action: 'dismiss',
					resolutionNote: note,
				}),
			)
		}),
		'Unable to resolve report.',
	)
})
export const delistAdminCommunityReport = Effect.fn(
	'community-reports-operations.delistAdminCommunityReport',
)(function* (input: ReportInput) {
	return yield* moderateReport(
		input,
		Effect.fnUntraced(function* ({ adminUserId, note }) {
			yield* legacy('resolveCommunityReport', () =>
				resolveCommunityReport({
					env: input.env,
					adminUserId,
					reportId: input.reportId,
					action: 'delist',
					resolutionNote: note,
				}),
			)
		}),
		'Unable to resolve report.',
	)
})
export const deleteAdminCommunityReport = Effect.fn(
	'community-reports-operations.deleteAdminCommunityReport',
)(function* (input: ReportInput) {
	return yield* moderateReport(
		input,
		Effect.fnUntraced(function* ({ adminUserId, note }) {
			yield* legacy('resolveCommunityReport', () =>
				resolveCommunityReport({
					env: input.env,
					adminUserId,
					reportId: input.reportId,
					action: 'delete',
					resolutionNote: note,
				}),
			)
		}),
		'Unable to resolve report.',
	)
})
export const banAdminReportReporter = Effect.fn(
	'community-reports-operations.banAdminReportReporter',
)(function* (input: ReportInput) {
	return yield* moderateReport(
		input,
		Effect.fnUntraced(function* ({ adminUserId, note, report }) {
			yield* legacy('banCommunityUser', () =>
				banCommunityUser({
					env: input.env,
					adminUserId,
					userId: report.reporterUserId,
					reason:
						note ?? `Banned via community report moderation (${report.id}).`,
				}),
			)
		}),
		'Unable to ban user.',
	)
})
export const banAdminReportOwner = Effect.fn(
	'community-reports-operations.banAdminReportOwner',
)(function* (input: ReportInput) {
	return yield* moderateReport(
		input,
		Effect.fnUntraced(function* ({ adminUserId, note, report }) {
			yield* legacy('banCommunityUser', () =>
				banCommunityUser({
					env: input.env,
					adminUserId,
					userId: report.listingOwnerUserId,
					reason:
						note ?? `Banned via community report moderation (${report.id}).`,
				}),
			)
		}),
		'Unable to ban user.',
	)
})
