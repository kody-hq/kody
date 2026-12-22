/** @jsxImportSource @emotion/react */
import { createFileRoute, stripSearchParams } from '@tanstack/react-router'
import { AccountJobsPage } from '../pages/account-jobs.tsx'
import { documentHead } from '../components/document-head.ts'
import {
	jobsSearch,
	loadJobsQuery,
	useJobsList,
	useJobDetail,
} from '../jobs-query.ts'

export const Route = createFileRoute('/_app/@{$orgSlug}_/-/jobs_/$jobId')({
	staticData: {
		sessionVerification: 'page-data',
		workspaceSwitch: { section: 'jobs', suffix: [{ param: 'jobId' }] },
		navigation: { rail: 'workspace', item: 'jobs' },
		orgScope: { section: 'jobs' },
	},
	validateSearch: jobsSearch,
	search: { middlewares: [stripSearchParams({ view: 'active' })] },
	loaderDeps: ({ search }) => ({
		selected: search.selected,
		page: search.page,
		work: search.work,
	}),
	beforeLoad: ({ params, search }) => ({
		pageQueryInput: {
			orgSlug: params.orgSlug,
			jobId: params.jobId.trim() || search.selected?.trim() || null,
			page: search.page,
			work: search.work,
		},
	}),
	shouldReload: ({ context }) => !context.inPlaceNavigation,
	loader: ({ context, preload }) =>
		loadJobsQuery(
			context.queryClient,
			context.actorKey,
			context.pageQueryInput,
			preload,
		),
	head: ({ loaderData }) => documentHead(loaderData?.head),
	component: Page,
})
function Page() {
	const { actorKey, pageLocation, pageQueryInput } = Route.useRouteContext()
	const { orgSlug, jobId } = pageQueryInput
	const payload = useJobsList(actorKey, pageQueryInput)
	const selectedJob = useJobDetail(actorKey, orgSlug, jobId)
	return (
		<AccountJobsPage
			selectedId={jobId}
			payload={{ ...payload, selectedJob, selectedJobId: jobId }}
			currentHref={pageLocation.href}
		/>
	)
}
