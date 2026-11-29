import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { AdminCommunityReportsLoaderData } from '#universal/loader-data.ts'
import { listCommunityReports } from '#worker/community/service.ts'
import type { CommunityReportRecord } from '#worker/community/types.ts'

type AdminCommunityReportListItem = {
	id: string
	listingId: string
	listingName: string
	listingOwnerUserId: string
	reporterUserId: string
	reason: string
	status: CommunityReportRecord['status']
	createdAt: string
	resolvedAt: string | null
	resolutionNote: string | null
}

export const loadAdminCommunityReportsData = Effect.fn(
	'admin-community-reports-data.loadAdminCommunityReportsData',
)(function* (
	env: Env,
	requestUrl: string,
): Effect.fn.Return<AdminCommunityReportsLoaderData, unknown> {
	const url = new URL(requestUrl, 'http://localhost')
	const rawStatusFilter = url.searchParams.get('status') ?? 'open'
	return yield* readAdminCommunityReportsData(env, { status: rawStatusFilter })
})
export const readAdminCommunityReportsData = Effect.fn(
	'admin-community-reports-data.readAdminCommunityReportsData',
)(function* (
	env: Env,
	input: { status: string | null },
): Effect.fn.Return<AdminCommunityReportsLoaderData, unknown> {
	const statusFilter = normalizeReportStatusFilter(input.status ?? 'open')
	const reports = yield* loadAdminCommunityReports(env, statusFilter)
	return {
		ok: true,
		reports,
		statusFilter,
	}
})

const loadAdminCommunityReports = Effect.fn(
	'admin-community-reports-data.loadAdminCommunityReports',
)(function* (
	env: Env,
	statusFilter: string,
): Effect.fn.Return<Array<AdminCommunityReportListItem>, unknown> {
	if (statusFilter === 'all') {
		const reports = yield* legacy(
			'admin-community-reports-data.listCommunityReports',
			() => listCommunityReports({ env }),
		)
		return reports.map(toAdminCommunityReportListItem)
	}

	const status = readReportStatusFilter(statusFilter)
	const reports = yield* legacy(
		'admin-community-reports-data.listCommunityReports',
		() =>
			listCommunityReports({
				env,
				status,
			}),
	)
	return reports.map(toAdminCommunityReportListItem)
})

function normalizeReportStatusFilter(statusFilter: string): string {
	if (statusFilter === 'all') return 'all'
	return readReportStatusFilter(statusFilter)
}

function readReportStatusFilter(
	statusFilter: string,
): CommunityReportRecord['status'] {
	switch (statusFilter) {
		case 'open':
		case 'resolved':
		case 'dismissed':
			return statusFilter
		default:
			return 'open'
	}
}

function toAdminCommunityReportListItem(
	report: CommunityReportRecord,
): AdminCommunityReportListItem {
	return {
		id: report.id,
		listingId: report.listingId,
		listingName: report.listingName,
		listingOwnerUserId: report.listingOwnerUserId,
		reporterUserId: report.reporterUserId,
		reason: report.reason,
		status: report.status,
		createdAt: report.createdAt,
		resolvedAt: report.resolvedAt,
		resolutionNote: report.resolutionNote,
	}
}
