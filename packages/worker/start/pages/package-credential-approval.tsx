import { css } from '@tokenami/css'
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import { Button } from '../components/button.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { useParams } from '@tanstack/react-router'
import {
	parseCredentialApprovalQuery,
	readCredentialProposalId,
	type CredentialApprovalChangeView,
	type CredentialApprovalEnableView,
	type CredentialApprovalView,
	type CredentialProposalSender,
} from '#universal/credential-contracts.ts'
import { approvePackageCredentials } from '#start/server/credential-approval-mutation'
import { SiteLink } from '../components/site-link.tsx'

import { type ReactNode, useState } from 'react'
import { useCredentialMutation } from '../credential-mutation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { NotFoundPage } from '../components/not-found-page.tsx'
import { credentialKindLabel } from '#universal/credentials-list.ts'
import {
	type CredentialApprovalGroup,
	type PackageCredentialApprovalLoaderData,
	approvalAfterLabel,
	approvalBeforeLabel,
	approvalChangeIsNoop,
	approvalDoneCopy,
	approvalEnableStatus,
	approvalProblems,
	approvalSummary,
	credentialApprovalAgentPrompt,
	groupApprovalChanges,
} from '#universal/package-credential-approval-page.ts'
import { describeTrigger } from '#universal/package-credentials-page.ts'
import { routes } from '#universal/routes.ts'
import {
	cardCss,
	cardTitleCss,
	getCardCss,
	getInsetCardCss,
	pageDescriptionCss,
	pageEyebrowCss,
	pageHeaderCss,
	pageTitleCss,
	stackedPageCss,
	type AccentEdge,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'

const dangerAccentEdge: AccentEdge = {
	side: 'left',
	tone: 'danger',
	width: 'lg',
}
const mutedCss = { '--margin': 0, '--color': colors.textMuted }
const [listClass] = css.compose({
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
})()
type ApprovalPath = {
	username: string
	kodyId: string
	search: string
}
function needSummary(change: CredentialApprovalChangeView) {
	if (!change.need) return null
	const parts = [
		change.need.kind ? credentialKindLabel(change.need.kind) : 'Any kind',
		change.need.provider,
	]
	if (change.need.multiple) parts.push('several allowed')
	return parts.join(' · ')
}
function renderChange(
	change: CredentialApprovalChangeView,
	index: number,
	approved: boolean,
) {
	const noop = !approved && approvalChangeIsNoop(change)
	return (
		<li
			key={index}
			data-testid={`approval-change-${index}`}
			{...css(
				getInsetCardCss({
					accentEdge: change.error ? dangerAccentEdge : null,
				}),
				{ '--display': 'grid', '--gap': spacing.xs },
			)}
		>
			<div
				{...css({
					'--display': 'flex',
					'--flex-wrap': 'wrap',
					'--gap': spacing.sm,
					'--align-items': 'baseline',
				})}
			>
				<strong>{change.needKey}</strong>
				{needSummary(change) ? (
					<span {...css(mutedCss, { '--font-size': typography.fontSize.sm })}>
						{needSummary(change)}
					</span>
				) : null}
			</div>
			{change.need?.description ? (
				<p {...css(mutedCss)}>{change.need.description}</p>
			) : null}
			<dl
				{...css({
					'--margin': 0,
					'--display': 'grid',
					'--grid-template-columns': 'max-content 1fr',
					'--column-gap': spacing.sm,
					'--row-gap': spacing.xs,
					'--{&_dt}_color': colors.textMuted,
					'--{&_dd}_margin': 0,
				})}
			>
				{approved ? (
					<>
						<dt>Saved</dt>
						<dd>
							<strong>{approvalAfterLabel(change)}</strong>
						</dd>
					</>
				) : (
					<>
						<dt>Now</dt>
						<dd>{approvalBeforeLabel(change)}</dd>
						<dt>After</dt>
						<dd>
							<strong>{approvalAfterLabel(change)}</strong>
							{noop ? <span {...css(mutedCss)}> (no change)</span> : null}
						</dd>
					</>
				)}
			</dl>
			{!approved && change.willEnable && change.target.type === 'trigger' ? (
				<p {...css({ '--margin': 0, '--color': colors.warningText })}>
					Approving turns on {describeTrigger(change.target.trigger)} for you.
				</p>
			) : null}
			{change.error ? (
				<p
					data-testid="approval-change-error"
					{...css({ '--margin': 0, '--color': colors.danger })}
				>
					{change.error.message}
					{change.error.createUrl ? (
						<>
							{' '}
							<SiteLink href={change.error.createUrl}>
								Add a credential
							</SiteLink>
						</>
					) : null}
				</p>
			) : null}
		</li>
	)
}
function describeProposalSender(sender: CredentialProposalSender) {
	switch (sender.kind) {
		case 'member':
			return 'one org member'
		case 'address':
			return sender.value ?? 'an address'
		case 'domain':
			return `senders at ${sender.value}`
		case 'any_authenticated':
			return 'any authenticated sender'
		default: {
			const exhaustive: never = sender.kind
			throw new Error(`Unhandled sender kind: ${String(exhaustive)}`)
		}
	}
}

function renderEnable(
	entry: CredentialApprovalEnableView,
	index: number,
	approved: boolean,
	turnedOn: boolean,
) {
	const label = describeTrigger(entry.trigger)
	const status = approvalEnableStatus(entry, { approved, turnedOn })
	return (
		<li
			key={`${entry.trigger.kind}:${entry.trigger.name}`}
			data-testid={`approval-enable-${index}`}
			{...css(
				getInsetCardCss({
					accentEdge: entry.error ? dangerAccentEdge : null,
				}),
				{ '--display': 'grid', '--gap': spacing.xs },
			)}
		>
			<strong>{label}</strong>
			{status ? (
				<p
					{...css(
						entry.willEnable || turnedOn
							? { '--margin': 0, '--color': colors.warningText }
							: mutedCss,
					)}
				>
					{status}
				</p>
			) : null}
			{entry.error ? (
				<p
					data-testid="approval-enable-error"
					{...css({ '--margin': 0, '--color': colors.danger })}
				>
					{entry.error.message}
				</p>
			) : null}
		</li>
	)
}
function renderGroup(
	group: CredentialApprovalGroup,
	approved: boolean,
): ReactNode {
	return (
		<section
			key={group.key}
			aria-label={group.title}
			{...css({ '--display': 'grid', '--gap': spacing.sm })}
		>
			<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				<h2 {...css(cardTitleCss)}>{group.title}</h2>
				<p {...css(mutedCss)}>{group.description}</p>
			</div>
			<ul className={listClass}>
				{group.changes.map(({ change, index }) =>
					renderChange(change, index, approved),
				)}
			</ul>
		</section>
	)
}
export function PackageCredentialApprovalRoute({
	payload,
	currentHref,
}: {
	payload: PackageCredentialApprovalLoaderData
	currentHref: string
}) {
	const params = useParams({ strict: false })
	const path: ApprovalPath | null =
		params.username && params.kodyId
			? {
					username: params.username,
					kodyId: params.kodyId,
					search: new URL(currentHref, 'http://localhost').search,
				}
			: null
	const [latest, setLatest] = useState<{
		base: CredentialApprovalView
		view: CredentialApprovalView
		submitted: CredentialApprovalView
	} | null>(null)
	const baseView = payload.ok ? payload.view : null
	const [approving, setApproving] = useState(false)
	const [approved, setApproved] = useState(false)
	const [message, setMessage] = useState<string | null>(null)
	const capture = useSubmitterScope()
	const mutation = useCredentialMutation(
		{ orgSlug: path?.username ?? null },
		({ path, view }: { path: ApprovalPath; view: CredentialApprovalView }) =>
			approvePackageCredentials({
				data: {
					username: path.username,
					kodyId: path.kodyId,
					proposal: parseCredentialApprovalQuery(
						new URLSearchParams(path.search),
					),
					proposalId: readCredentialProposalId(
						new URLSearchParams(path.search),
					),
					fingerprint: view.fingerprint,
				},
			}),
	)
	async function approve(path: ApprovalPath, view: CredentialApprovalView) {
		if (approving || mutation.isPending || !view.canApprove || !baseView) return
		const base = baseView
		setApproving(true)
		setMessage(null)
		const isCurrent = capture()
		const response = await mutation
			.mutateAsync({ path, view })
			.catch(() => null)
		if (!isCurrent()) return
		setApproving(false)
		if (!response) {
			setMessage('Kody could not be reached. Try again.')
			return
		}
		const payload = response
		if (!isCurrent()) return
		if (payload && 'view' in payload) {
			setLatest({ base, view: payload.view, submitted: view })
		}
		if (payload?.ok) {
			setApproved(true)
		} else {
			setMessage(
				(payload && !payload.ok ? payload.error : null) ||
					'Kody could not approve these mappings.',
			)
		}
	}
	if (!path || !payload.ok) return <NotFoundPage />
	const loaded = payload.view
	const snapshot: {
		kind: string
		error?: Error
	} = { kind: 'ready' }
	const current = loaded && latest?.base === loaded ? latest : null
	const view = current ? current.view : loaded
	const reviewed = current ? current.submitted : loaded
	const pageUrl =
		typeof window === 'undefined'
			? currentHref
			: new URL(currentHref, window.location.origin).href
	const packageName = `@${path.username}/${path.kodyId}`
	const credentialsHref = routes.communityPackageCredentials.href({
		username: path.username,
		kodyId: path.kodyId,
	})
	const problems = view ? approvalProblems(view) : []
	const promptProblems = message ? [message, ...problems] : problems
	return (
		<section
			{...css(stackedPageCss)}
			data-testid="credential-approval"
			aria-busy={snapshot.kind === 'pending' ? 'true' : undefined}
		>
			<header {...css(pageHeaderCss)}>
				<span {...css(pageEyebrowCss)}>Approve credential mappings</span>
				<h1 {...css(pageTitleCss)}>
					Choose credentials for <code>{packageName}</code>
				</h1>
				<p {...css(pageDescriptionCss)}>
					Review which credential each need of this package will use. Nothing
					changes until you approve, and approving saves every change below at
					once. Credential values are never shown.
				</p>
			</header>

			{snapshot.kind === 'error' ? (
				<section
					role="alert"
					{...css(getCardCss({ accentEdge: dangerAccentEdge }), {
						'--justify-items': 'start',
					})}
				>
					<p {...css({ '--margin': 0 })}>
						{snapshot.error?.message ?? 'Kody could not load this approval.'}
					</p>
					<CopyTextButton
						value={orgScopedAgentPrompt(
							credentialApprovalAgentPrompt({
								pageUrl,
								problems: [
									snapshot.error?.message ?? 'The approval did not load.',
								],
							}),
							path?.username,
						)}
						idleLabel="Copy prompt for your agent"
					/>
				</section>
			) : null}
			{!view && snapshot.kind !== 'error' ? (
				<LoadingIndicator label="Loading the proposed mappings…" />
			) : null}

			{view?.reason ? (
				<section
					aria-label="Note from your agent"
					data-testid="credential-approval-reason"
					{...css(
						getCardCss({
							accentEdge: { side: 'left', tone: 'neutral', width: 'lg' },
						}),
					)}
				>
					<p {...css(mutedCss, { '--font-size': typography.fontSize.sm })}>
						Note from the agent that made this link (Kody did not write this):
					</p>
					<p {...css({ '--margin': 0, '--white-space': 'pre-wrap' })}>
						{view.reason}
					</p>
				</section>
			) : null}

			{approved && view && reviewed ? (
				<section
					role="status"
					data-testid="credential-approval-done"
					{...css(
						getCardCss({
							accentEdge: { side: 'left', tone: 'accent', width: 'lg' },
						}),
					)}
				>
					<h2 {...css(cardTitleCss)}>Approved</h2>
					<p {...css({ '--margin': 0 })}>
						{approvalDoneCopy(reviewed)}
						{view.changes.length > 0 ? (
							<>
								{' '}
								Runs of <code>{packageName}</code> use them from now on.
							</>
						) : null}
					</p>
					<SiteLink href={credentialsHref}>
						See this package’s credentials
					</SiteLink>
				</section>
			) : null}

			{view && view.errors.length > 0 ? (
				<section
					role="alert"
					data-testid="credential-approval-errors"
					{...css(getCardCss({ accentEdge: dangerAccentEdge }))}
				>
					<h2 {...css(cardTitleCss)}>This link has problems</h2>
					<ul {...css({ '--margin': 0, '--padding-left': spacing.lg })}>
						{view.errors.map((error) => (
							<li key={error}>{error}</li>
						))}
					</ul>
				</section>
			) : null}

			{view &&
			view.changes.length === 0 &&
			view.enable.length === 0 &&
			view.errors.length === 0 ? (
				<section {...css(cardCss)}>
					<p {...css({ '--margin': 0 })}>
						This link proposes no mappings or triggers to turn on. Ask your
						agent for a new link.
					</p>
				</section>
			) : null}

			{view && view.changes.length > 0 ? (
				<section {...css(cardCss, { '--gap': spacing.lg })}>
					{groupApprovalChanges(view.changes).map((group) =>
						renderGroup(group, approved),
					)}
				</section>
			) : null}

			{view && view.enable.length > 0 ? (
				<section
					aria-label="Triggers to turn on"
					{...css(cardCss, { '--gap': spacing.sm })}
				>
					<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
						<h2 {...css(cardTitleCss)}>Turn on</h2>
						<p {...css(mutedCss)}>
							Triggers this link turns on for you. Their credentials are not
							changed.
							{view.sender
								? ` Inbound email runs for ${describeProposalSender(view.sender)}.`
								: ''}
						</p>
						{view.sender?.kind === 'member' ? (
							<details data-testid="credential-approval-sender-details">
								<summary {...css(mutedCss)}>Details</summary>
								<p {...css(mutedCss)}>
									Member person id: <code>{view.sender.value}</code>
								</p>
							</details>
						) : null}
					</div>
					<ul className={listClass}>
						{view.enable.map((entry, index) =>
							renderEnable(
								entry,
								index,
								approved,
								approved &&
									(reviewed?.enable.some(
										(candidate) =>
											candidate.willEnable &&
											candidate.trigger.kind === entry.trigger.kind &&
											candidate.trigger.name === entry.trigger.name,
									) ??
										false),
							),
						)}
					</ul>
				</section>
			) : null}

			{view &&
			!approved &&
			(view.changes.length > 0 ||
				view.enable.length > 0 ||
				problems.length > 0) ? (
				<section
					{...css({
						'--display': 'grid',
						'--gap': spacing.sm,
						'--justify-items': 'start',
					})}
				>
					{message ? (
						<p
							role="alert"
							data-testid="credential-approval-message"
							{...css({ '--margin': 0, '--color': colors.danger })}
						>
							{message}
						</p>
					) : null}
					{!view.canApprove ? (
						<p {...css(mutedCss)}>
							Fix the problems above before approving. Your agent can make a
							corrected link.
						</p>
					) : null}
					{promptProblems.length > 0 ? (
						<CopyTextButton
							value={orgScopedAgentPrompt(
								credentialApprovalAgentPrompt({
									pageUrl,
									problems: promptProblems,
								}),
								path?.username,
							)}
							idleLabel="Copy prompt for your agent"
						/>
					) : null}
					<div
						{...css({
							'--display': 'flex',
							'--flex-wrap': 'wrap',
							'--gap': spacing.sm,
						})}
					>
						<Button
							type="button"
							data-testid="credential-approval-approve"
							disabled={!view.canApprove || approving}
							variant="primary"
							size="md"
							onClick={() => void approve(path, view)}
						>
							{approving ? 'Approving…' : approvalSummary(view)}
						</Button>
						<Button
							href={credentialsHref}
							variant="secondary"
							size="md"
							{...css({
								'--display': 'inline-flex',
								'--text-decoration': 'none',
							})}
						>
							Cancel
						</Button>
					</div>
				</section>
			) : null}
		</section>
	)
}
