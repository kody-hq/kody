/** @jsxImportSource @emotion/react */
import { useActorRef } from '@xstate/react'
import { Alert } from '../components/alert.tsx'
import { TextLink } from '../components/text-link.tsx'
import { routes } from '#universal/routes.ts'
import { submissionGateState } from '#client/routes/submission-gate-state.ts'
import type { FormFlowState } from '#client/ui-actor.ts'
import {
	featureCommunityPackage,
	reportCommunityPackage,
} from '#start/server/community-mutations'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { usePageInvalidation } from '../page-invalidation.ts'
import { useMemo, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import type { CommunityDetailApiPayload } from '../community-types.ts'
import { getPackageTreeHref } from '#universal/package-files.ts'
import { withInstallOrg } from '#universal/community-search.ts'
import {
	type CommunityDetailContentProps,
	CommunityDetailContent,
} from '../components/community-detail-content.tsx'
import { usePackageInstall } from '../use-package-install.ts'
import {
	PackageFollowProvider,
	PackageFollowPanel,
} from '../components/package-follow-panel.tsx'
import { PackageInstallContext } from '../components/package-title-actions.tsx'
import { renderMarkdownNodes } from '../components/markdown-view.tsx'
import { PublicPackageSecurityAuditSection } from '../components/package-security-audit-report.tsx'
import { Tab, TabList, TabPanel, Tabs } from '../components/tabs.tsx'
import { PackagePreviews } from './package-previews.tsx'
import { createReportDraft } from './community-report-draft.ts'
import {
	detailArticleCss,
	renderInstallStrip,
	renderReadmeSection,
	renderEmptyReadme,
	renderAdminFeatureSection as AdminFeatureSection,
	renderReportDisclosure as ReportDisclosure,
} from '../components/community-detail-sections.tsx'
export function CommunityDetailRoute({
	data,
	header,
}: {
	data: CommunityDetailApiPayload
	header: CommunityDetailContentProps
}) {
	const invalidatePages = usePageInvalidation(mutationResources)
	const invalidateReports = usePageInvalidation(reportResources)
	const capture = useSubmitterScope()
	const packageInstall = usePackageInstall(header.repoActions?.fork ?? null)
	const { installMessage, installOutcome } = packageInstall
	const runFeatureActor = useActorRef(submissionGateState)
	const runReportActor = useActorRef(submissionGateState)
	const [reportReason, setReportReason] = useState('')
	const [reportDraft] = useState(() => createReportDraft(setReportReason))
	const listing = data.listing
	const listingId = listing?.id
	const readme = useMemo(
		() =>
			renderMarkdownNodes(data.readmeContent ?? '', {
				headingOffset: 1,
				fences: data.readmeFences,
				imageBaseHref: data.imageBaseHref ?? undefined,
			}),
		[data.readmeContent, data.readmeFences, data.imageBaseHref],
	)
	const agentsDocsHref = data.hasAgentsDocs
		? withInstallOrg(
				getPackageTreeHref({
					username: data.username,
					kodyId: data.kodyId,
					listingId: listingId ?? undefined,
					relativePath: 'AGENTS.md',
				}),
				packageInstall.org,
			)
		: null

	// Capture reconciliation when submitted, so a later navigation cannot move
	// the write's cache work to another actor or organization. A lost response
	// still requires reconciliation because the server may have committed it.
	const lifecycle = {
		gcTime: 0,
		onMutate: () => ({ reconcile: invalidatePages }),
		onSettled: (
			_data: unknown,
			_error: Error | null,
			_variables: unknown,
			context: { reconcile: () => Promise<void> } | undefined,
		) => context?.reconcile(),
	}
	const featureMutation = useMutation({
		...lifecycle,
		mutationFn: (input: {
			id: string
			featured: boolean
			isCurrent: () => boolean
		}) =>
			featureCommunityPackage({
				data: { listingId: input.id, featured: input.featured },
			}).then(requireSuccess),
	})
	const reportMutation = useMutation({
		...lifecycle,
		onMutate: () => ({ reconcile: invalidateReports }),
		mutationFn: (input: {
			id: string
			reason: string
			isCurrent: () => boolean
		}) =>
			reportCommunityPackage({
				data: { listingId: input.id, reason: input.reason },
			}).then(requireSuccess),
	})
	const featureState: FormFlowState<'idle' | 'submitting' | 'error'> =
		featureMutation.isPending
			? { status: 'submitting' }
			: featureMutation.isError && featureMutation.variables?.isCurrent()
				? {
						status: 'error',
						message:
							featureMutation.error instanceof Error
								? featureMutation.error.message
								: 'Unable to update featured status.',
					}
				: { status: 'idle' }
	const reportState: FormFlowState<
		'idle' | 'submitting' | 'success' | 'error'
	> = reportMutation.isPending
		? { status: 'submitting' }
		: reportMutation.isError && reportMutation.variables?.isCurrent()
			? {
					status: 'error',
					message:
						reportMutation.error instanceof Error
							? reportMutation.error.message
							: 'Unable to submit report.',
				}
			: reportMutation.isSuccess && reportMutation.variables?.isCurrent()
				? { status: 'success', message: 'Report submitted. Thank you.' }
				: { status: 'idle' }
	async function feature() {
		if (!runFeatureActor.getSnapshot().can({ type: 'SUBMIT' })) return
		runFeatureActor.send({ type: 'SUBMIT' })
		try {
			return await (async () => {
				if (!listing || featureMutation.isPending) return
				const isCurrent = capture()
				try {
					await featureMutation.mutateAsync({
						id: listing.id,
						featured: !listing.featured,
						isCurrent,
					})
				} catch {}
			})()
		} finally {
			runFeatureActor.send({ type: 'SETTLED' })
		}
	}
	async function report() {
		if (!runReportActor.getSnapshot().can({ type: 'SUBMIT' })) return
		runReportActor.send({ type: 'SUBMIT' })
		try {
			return await (async () => {
				if (!listingId || reportMutation.isPending) return
				const submission = reportDraft.capture(capture())
				try {
					await reportMutation.mutateAsync({
						id: listingId,
						reason: reportReason,
						isCurrent: submission.isCurrent,
					})
					submission.clear()
				} catch {
					/* The mutation owns failure feedback. */
				}
			})()
		} finally {
			runReportActor.send({ type: 'SETTLED' })
		}
	}

	const [activeTab, setActiveTab] = useState('overview')
	const previewPackage =
		data.viewerCanManage && data.ownerPackage?.hasApp ? data.ownerPackage : null
	const overview = (
		<>
			<PackageFollowPanel />
			{listingId
				? renderInstallStrip({ installMessage, installOutcome })
				: null}
			{data.readmeContent
				? renderReadmeSection(readme, agentsDocsHref)
				: renderEmptyReadme(
						agentsDocsHref,
						data.hasPackage === false ? 'repository' : 'package',
					)}
			{data.securityAudit ? (
				<PublicPackageSecurityAuditSection audit={data.securityAudit} />
			) : null}
			{listingId && data.viewerIsAdmin ? (
				<AdminFeatureSection
					featured={listing?.featured ?? false}
					featureState={featureState}
					onToggleFeature={() => void feature()}
				/>
			) : null}
			{listingId ? (
				<ReportDisclosure
					loggedIn={data.loggedIn}
					reportReason={reportReason}
					reportState={reportState}
					onReasonInput={reportDraft.edit}
					onSubmitReport={() => void report()}
				/>
			) : null}
		</>
	)
	return (
		<PackageFollowProvider
			username={data.username}
			kodyId={data.kodyId}
			follow={header.repoActions?.follow ?? null}
		>
			<PackageInstallContext.Provider value={packageInstall.context}>
				<article css={detailArticleCss}>
					<CommunityDetailContent
						{...header}
						origin={data.invocationUrlOrigin}
						installOrg={packageInstall.org}
						listing={
							header.listing
								? {
										...header.listing,
										listingBehind:
											data.viewerCanManage &&
											data.ownerPackage?.listingNeedsRepublish === true,
									}
								: null
						}
					>
						{data.viewerCanManage && data.redirectsToApp ? (
							<Alert tone="info" data-testid="package-redirects-to-app-banner">
								Visitors to this page go straight to the app. You see it because
								you can manage this package.{' '}
								<TextLink
									tone="prose"
									href={routes.communityPackageSettings.href({
										username: data.username,
										kodyId: data.kodyId,
									})}
								>
									Change in settings
								</TextLink>
							</Alert>
						) : null}
						{previewPackage ? (
							<Tabs
								variant="underline"
								activeTab={activeTab}
								onActiveTabChange={setActiveTab}
							>
								<TabList aria-label="App views">
									<Tab name="overview">Overview</Tab>
									<Tab name="previews">Previews</Tab>
								</TabList>
								<TabPanel name="overview">{overview}</TabPanel>
								<TabPanel name="previews">
									{activeTab === 'previews' ? (
										<PackagePreviews
											orgSlug={data.username}
											packageId={previewPackage.id}
											canPublish={data.viewerCanPublish === true}
										/>
									) : null}
								</TabPanel>
							</Tabs>
						) : (
							overview
						)}
					</CommunityDetailContent>
				</article>
			</PackageInstallContext.Provider>
		</PackageFollowProvider>
	)
}

const mutationResources = [
	'loadPackage',
	'loadPackageFiles',
	'loadCommunity',
	'loadProfile',
	'loadOnboarding',
	'loadAccountPage',
	'loadUsagePage',
] as const

const reportResources = ['loadAdminCommunityReports'] as const

function requireSuccess<T extends { ok: boolean; error?: string }>(
	result: T | null | undefined,
) {
	if (!result || result.ok !== true)
		throw new Error(result?.error ?? 'Unable to complete this action.')
	return result
}
