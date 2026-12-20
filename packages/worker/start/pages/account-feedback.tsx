import { proseCss } from '../components/prose.ts'
import { css } from '@tokenami/css'
import { routes } from '#universal/routes.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import type {
	PlatformFeedbackSubmitterListItem,
	PlatformFeedbackSubmitterRecord,
} from '#worker/platform-feedback/types.ts'
import { Badge } from '../components/badge.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import { renderMarkdownNodes } from '../components/markdown-view.tsx'
import { SiteLink } from '../components/site-link.tsx'
import {
	AccountManagementMessage,
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'

const dateFormat = new Intl.DateTimeFormat('en-US', {
	dateStyle: 'medium',
	timeZone: 'UTC',
})
const [plainFeedbackTextClass] = css.compose({
	'--margin': 0,
	'--white-space': 'pre-wrap',
	'--overflow-wrap': 'anywhere',
})()

function FeedbackMetadata({
	feedback,
}: {
	feedback: PlatformFeedbackSubmitterListItem
}) {
	return (
		<Inline gap="sm" align="center" {...css({ '--color': colors.textMuted })}>
			<span {...css({ '--text-transform': 'capitalize' })}>
				{feedback.category}
			</span>
			<Badge {...css({ '--text-transform': 'capitalize' })}>
				{feedback.status.replace('_', ' ')}
			</Badge>
			<span>
				Submitted{' '}
				<time dateTime={feedback.createdAt}>
					{dateFormat.format(new Date(feedback.createdAt))}
				</time>
			</span>
		</Inline>
	)
}

function feedbackListHref(page: number) {
	return page === 1
		? routes.accountFeedback.href()
		: routes.accountFeedback.href({ searchParams: { page: String(page) } })
}

export function AccountFeedbackList({
	data: { items, total, page, pageSize },
}: {
	data: {
		items: Array<PlatformFeedbackSubmitterListItem>
		total: number
		page: number
		pageSize: number
	}
}) {
	const pageCount = Math.ceil(total / pageSize)
	const currentHref = feedbackListHref(page)
	return (
		<AccountManagementShell currentHref={currentHref}>
			<AccountPageHeader
				title="Feedback"
				description="Review the feedback you submitted to Kody and check its status."
				currentHref={currentHref}
			/>
			{items.length === 0 ? (
				<AccountManagementMessage>
					You haven’t submitted any feedback yet. To send feedback, tell your
					agent you want to share feedback with Kody.
				</AccountManagementMessage>
			) : (
				<Stack gap="lg">
					<Stack
						as="ul"
						gap="sm"
						{...css({ '--list-style': 'none', '--margin': 0, '--padding': 0 })}
					>
						{items.map((feedback) => (
							<li key={feedback.id}>
								<AccountManagementPanel
									title={
										<SiteLink
											href={routes.accountFeedbackDetail.href({
												feedbackId: feedback.id,
											})}
											{...css({ '--overflow-wrap': 'anywhere' })}
										>
											{feedback.summary}
										</SiteLink>
									}
								>
									<FeedbackMetadata feedback={feedback} />
								</AccountManagementPanel>
							</li>
						))}
					</Stack>
					{pageCount > 1 ? (
						<nav aria-label="Feedback pages">
							<Inline gap="md">
								{page > 1 ? (
									<SiteLink href={feedbackListHref(page - 1)}>
										Previous page
									</SiteLink>
								) : null}
								<span>
									Page {page} of {pageCount}
								</span>
								{page < pageCount ? (
									<SiteLink href={feedbackListHref(page + 1)}>
										Next page
									</SiteLink>
								) : null}
							</Inline>
						</nav>
					) : null}
				</Stack>
			)}
		</AccountManagementShell>
	)
}

export function AccountFeedbackDetail({
	feedback,
}: {
	feedback: PlatformFeedbackSubmitterRecord
}) {
	const currentHref = routes.accountFeedbackDetail.href({
		feedbackId: feedback.id,
	})
	const prUrls = feedback.resolutionPrUrls.filter(
		(url) => URL.canParse(url) && new URL(url).protocol === 'https:',
	)
	const details = renderMarkdownNodes(feedback.details, {
		rawHtml: 'text',
	}).filter(Boolean)
	return (
		<AccountManagementShell currentHref={currentHref}>
			<div {...css({ '--overflow-wrap': 'anywhere' })}>
				<AccountPageHeader
					eyebrow="Feedback"
					title={feedback.summary}
					currentHref={currentHref}
				/>
			</div>
			<Stack gap="lg">
				<div>
					<SiteLink href={routes.accountFeedback.href()}>All feedback</SiteLink>
				</div>
				<FeedbackMetadata feedback={feedback} />
				<AccountManagementPanel title="Details" headingId="feedback-details">
					<div {...css(proseCss)}>
						{details.length > 0 ? (
							details
						) : (
							<p className={plainFeedbackTextClass}>{feedback.details}</p>
						)}
					</div>
				</AccountManagementPanel>
				{feedback.resolutionNote || prUrls.length > 0 ? (
					<AccountManagementPanel
						title="Resolution"
						headingId="feedback-resolution"
					>
						{feedback.resolutionNote ? (
							<p className={plainFeedbackTextClass}>
								{feedback.resolutionNote}
							</p>
						) : null}
						{prUrls.length > 0 ? (
							<Stack
								as="ul"
								gap="xs"
								{...css({
									'--margin': 0,
									'--padding-inline-start': spacing.lg,
									'--overflow-wrap': 'anywhere',
								})}
							>
								{prUrls.map((url) => (
									<li key={url}>
										<a href={url}>{url}</a>
									</li>
								))}
							</Stack>
						) : null}
					</AccountManagementPanel>
				) : null}
			</Stack>
		</AccountManagementShell>
	)
}
