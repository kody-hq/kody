/** @jsxImportSource @emotion/react */
import { routes } from '#universal/routes.ts'
import { proseCss } from '#universal/styles/style-primitives.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import type {
	PlatformFeedbackSubmitterListItem,
	PlatformFeedbackSubmitterRecord,
} from '#worker/platform-feedback/types.ts'
import { Badge } from '../components/badge.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import { renderMarkdownNodes } from '../components/markdown-view.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { TextLink } from '../components/text-link.tsx'
import {
	accountActionsCss,
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'

const dateFormat = new Intl.DateTimeFormat('en-US', {
	dateStyle: 'medium',
	timeZone: 'UTC',
})
const plainFeedbackTextCss = {
	margin: 0,
	whiteSpace: 'pre-wrap',
	overflowWrap: 'anywhere',
} as const

function FeedbackMetadata({
	feedback,
}: {
	feedback: PlatformFeedbackSubmitterListItem
}) {
	return (
		<Inline gap="sm" align="center" css={{ color: colors.textMuted }}>
			<span css={{ textTransform: 'capitalize' }}>{feedback.category}</span>
			<Badge css={{ textTransform: 'capitalize' }}>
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
				<AccountManagementPanel
					title="No feedback yet"
					description="Tell your agent what you think of Kody. It sends your feedback, and you can follow its status here."
				>
					<div css={accountActionsCss} data-testid="account-feedback-empty">
						<CopyTextButton
							value="I want to share feedback with Kody. Ask me what is working and what is not, then send it."
							variant="pill"
							size="sm"
							idleLabel="Copy a prompt for my agent"
							copiedLabel="Copied"
						/>
					</div>
				</AccountManagementPanel>
			) : (
				<Stack gap="lg">
					<Stack
						as="ul"
						gap="sm"
						css={{ listStyle: 'none', margin: 0, padding: 0 }}
					>
						{items.map((feedback) => (
							<li key={feedback.id}>
								<AccountManagementPanel
									title={
										<TextLink
											tone="inherit"
											href={routes.accountFeedbackDetail.href({
												feedbackId: feedback.id,
											})}
											css={{ overflowWrap: 'anywhere' }}
										>
											{feedback.summary}
										</TextLink>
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
									<TextLink href={feedbackListHref(page - 1)}>
										Previous page
									</TextLink>
								) : null}
								<span>
									Page {page} of {pageCount}
								</span>
								{page < pageCount ? (
									<TextLink href={feedbackListHref(page + 1)}>
										Next page
									</TextLink>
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
			<div css={{ overflowWrap: 'anywhere' }}>
				<AccountPageHeader
					eyebrow="Feedback"
					title={feedback.summary}
					currentHref={currentHref}
				/>
			</div>
			<Stack gap="lg">
				<div>
					<TextLink href={routes.accountFeedback.href()}>All feedback</TextLink>
				</div>
				<FeedbackMetadata feedback={feedback} />
				<AccountManagementPanel title="Details" headingId="feedback-details">
					<div css={[proseCss, { overflowWrap: 'anywhere', minWidth: 0 }]}>
						{details.length > 0 ? (
							details
						) : (
							<p css={plainFeedbackTextCss}>{feedback.details}</p>
						)}
					</div>
				</AccountManagementPanel>
				{feedback.resolutionNote || prUrls.length > 0 ? (
					<AccountManagementPanel
						title="Resolution"
						headingId="feedback-resolution"
					>
						{feedback.resolutionNote ? (
							<p css={plainFeedbackTextCss}>{feedback.resolutionNote}</p>
						) : null}
						{prUrls.length > 0 ? (
							<Stack
								as="ul"
								gap="xs"
								css={{
									margin: 0,
									paddingInlineStart: spacing.lg,
									overflowWrap: 'anywhere',
								}}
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
