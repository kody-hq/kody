/** @jsxImportSource @emotion/react */
import { Badge, type BadgeTone } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import { Inline, Stack, inlineCss, stackCss } from '../components/layout.tsx'
import { TextLink } from '../components/text-link.tsx'
import {
	IdValue,
	MetadataGrid,
	accountDisclosureCss,
} from './account-management-components.tsx'
import { auditedLabel } from './package-security-audit-field.tsx'
import { packageSecurityAuditAnchor } from '#universal/package-security-audit-prompt.ts'
import { packageSecurityAuditVerdictLabels } from '#universal/package-security-audit-rubric.ts'
import { routes } from '#universal/routes.ts'
import { Component, useState, useRef, type ReactNode } from 'react'
import type { CSSObject } from '@emotion/react'
import {
	useMutation,
	useQueryClient,
	type QueryKey,
} from '@tanstack/react-query'
import {
	approveAllApprovalBundle,
	decideApprovalBundle,
} from '#start/server/approval-bundles'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { permissionsMutationOptions } from '../permissions-mutation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	approvalItemsAwaitingDecision,
	approvalOverloadedMessage,
	approvalItemsReadyToApprove,
	approvalItemStatusLabel,
	approveAllLabel,
	approveAllProgress,
	approveAllSummary,
	approvingAllLabel,
	type ApprovalBundleLoaderData,
	type ApprovalBundlePackageGroup,
	type ApprovalBundleView,
	type ApprovalGrantLine,
	type ApprovalItemStatus,
	type ApprovalItemView,
} from '#universal/approval-bundles.ts'
import {
	cardCss,
	cardTitleCss,
	pageDescriptionCss,
	pageEyebrowCss,
	pageHeaderCss,
	pageTitleCss,
	stackedPageCss,
} from '#universal/styles/style-primitives.ts'
import {
	colors,
	mq,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
const smallMutedCss: CSSObject = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}
const listCss: CSSObject = { margin: 0, padding: 0, listStyle: 'none' }
/** Text on the left, actions on the right; actions drop under the text on phones. */
const rowCss: CSSObject = {
	...inlineCss('md', 'start', 'between', false),
	[mq.mobile]: { flexDirection: 'column', alignItems: 'stretch' },
}

type BundlePath = { orgSlug: string; bundleId: string }

/** Where an item stands inside a running Approve all. */
type BatchItemState = 'queued' | 'approving'

function replaceItem(
	old: ApprovalBundleLoaderData | undefined,
	item: ApprovalItemView,
): ApprovalBundleLoaderData | undefined {
	return old?.ok
		? {
				...old,
				view: {
					...old.view,
					groups: old.view.groups.map((group) => ({
						...group,
						items: group.items.map((previous) =>
							previous.key === item.key ? item : previous,
						),
					})),
				},
			}
		: old
}

function statusTone(status: ApprovalItemStatus): BadgeTone {
	switch (status) {
		case 'pending':
			return 'warning'
		case 'approved':
			return 'accent'
		case 'denied':
			return 'danger'
		case 'resolved':
		case 'unavailable':
			return 'neutral'
		default: {
			const exhaustive: never = status
			throw new Error(`Unknown approval status: ${String(exhaustive)}`)
		}
	}
}

function changeLabel(change: ApprovalGrantLine['change']) {
	switch (change) {
		case 'added':
			return 'New'
		case 'changed':
			return 'Changed'
		case 'removed':
			return 'Removed'
		default: {
			const exhaustive: never = change
			throw new Error(`Unknown grant change: ${String(exhaustive)}`)
		}
	}
}

function plural(count: number, one: string, many: string) {
	return `${count} ${count === 1 ? one : many}`
}

/** The collapsed grant line, such as "1 new grant: GitHub". */
function grantDisclosureLabel(grants: ReadonlyArray<ApprovalGrantLine>) {
	if (grants.length === 0) return 'Details'
	const count = grants.every((grant) => grant.change === 'added')
		? plural(grants.length, 'new grant', 'new grants')
		: grants.every((grant) => grant.change === 'removed')
			? plural(grants.length, 'removed grant', 'removed grants')
			: plural(grants.length, 'change', 'changes')
	const shown = grants.slice(0, 3).map((grant) => grant.label)
	const more = grants.length - shown.length
	return `${count}: ${shown.join(', ')}${more > 0 ? `, and ${more} more` : ''}`
}

function renderGrant(grant: ApprovalGrantLine, index: number) {
	const facts = [
		grant.kind,
		grant.provider ? `provider ${grant.provider}` : null,
		grant.hosts.length > 0 ? `reaches ${grant.hosts.join(', ')}` : null,
	].filter(Boolean)
	return (
		<Stack as="div" key={index} gap="xs" data-testid="approval-bundle-grant">
			<Inline gap="sm" align="baseline">
				<span
					css={{
						fontSize: typography.fontSize.xs,
						fontWeight: typography.fontWeight.semibold,
						textTransform: 'uppercase',
						letterSpacing: '0.04em',
						color:
							grant.change === 'removed'
								? colors.textMuted
								: colors.warningText,
					}}
				>
					{changeLabel(grant.change)}
				</span>
				<strong>{grant.label}</strong>
				{grant.where ? <span css={smallMutedCss}>{grant.where}</span> : null}
			</Inline>
			{facts.length > 0 ? <p css={smallMutedCss}>{facts.join(' · ')}</p> : null}
			{grant.before || grant.after ? (
				<dl
					css={{
						margin: 0,
						display: 'grid',
						gridTemplateColumns: 'max-content 1fr',
						columnGap: spacing.sm,
						rowGap: spacing.xs,
						fontSize: typography.fontSize.sm,
						'& dt': { color: colors.textMuted },
						'& dd': { margin: 0 },
					}}
				>
					<dt>Approved before</dt>
					<dd>{grant.before ?? 'Nothing'}</dd>
					<dt>After</dt>
					<dd>
						<strong>{grant.after ?? 'Removed'}</strong>
					</dd>
				</dl>
			) : null}
			{grant.match ? <p css={smallMutedCss}>{grant.match}</p> : null}
		</Stack>
	)
}

function RetryApproval() {
	return (
		<Button
			type="button"
			variant="secondary"
			size="sm"
			onClick={() => window.location.reload()}
		>
			Try again
		</Button>
	)
}

export function ApprovalBundleFailure({ orgSlug }: { orgSlug: string }) {
	return (
		<section css={stackedPageCss} data-testid="approval-bundle">
			<header css={pageHeaderCss}>
				<h1 css={pageTitleCss}>We couldn’t load these approvals</h1>
				<p css={pageDescriptionCss}>
					The service may be busy or the approval link may contain unreadable
					details. Try again in a moment or review pending approvals separately.
				</p>
			</header>
			<Inline gap="md">
				<RetryApproval />
				<TextLink href={routes.orgWaiting.href({ orgSlug })}>
					View pending approvals
				</TextLink>
			</Inline>
		</section>
	)
}

function UnavailableItem({ href }: { href: string | null }) {
	return (
		<li
			data-testid="approval-bundle-item"
			data-status="unavailable"
			css={{
				...stackCss('sm'),
				padding: spacing.md,
				borderTop: `1px solid ${colors.borderSubtle}`,
			}}
		>
			<strong>Approval unavailable</strong>
			<p css={smallMutedCss}>
				We couldn’t show the details, so this item is excluded from approval.
			</p>
			<Inline gap="sm">
				<RetryApproval />
				{href ? <TextLink href={href}>Review individually</TextLink> : null}
			</Inline>
		</li>
	)
}

class ApprovalItemBoundary extends Component<
	{
		renderItem: () => ReactNode
		onFailure: () => void
		href: string | null
	},
	{ failed: boolean }
> {
	state = { failed: false }
	static getDerivedStateFromError() {
		return { failed: true }
	}
	componentDidCatch() {
		console.warn('approval-bundle-item-render-failed')
		this.props.onFailure()
	}
	render() {
		return this.state.failed ? (
			<UnavailableItem href={this.props.href} />
		) : (
			<ItemContent renderItem={this.props.renderItem} />
		)
	}
}

// Invoke the render function below the boundary so it catches formatting errors too.
function ItemContent({ renderItem }: { renderItem: () => ReactNode }) {
	return renderItem()
}

export function ApprovalBundleRoute({
	payload,
	orgSlug,
	bundleId,
	queryKey,
}: {
	payload: ApprovalBundleLoaderData
	orgSlug: string
	bundleId: string
	queryKey: QueryKey
}) {
	const path = { orgSlug, bundleId }
	const client = useQueryClient()
	const { actorKey } = useMatchedPageScope()
	const capture = useSubmitterScope()
	const failedItems = useRef(new Set<string>())
	const [unrendered, setUnrendered] = useState(new Set<string>())
	const claims = useRef(new Set<string>())
	const batch = useRef(false)
	const [busy, setBusy] = useState(new Set<string>())
	const [errors, setErrors] = useState(new Map<string, string>())
	const [confirmingDeny, setConfirmingDeny] = useState<string | null>(null)
	const [approveAll, setApproveAll] = useState<{
		approved: number
		failed: number
		total: number
	} | null>(null)
	const [batchItems, setBatchItems] = useState(
		new Map<string, BatchItemState>(),
	)
	const [summary, setSummary] = useState<string | null>(null)
	const permissions = permissionsMutationOptions(client, actorKey)
	const mutation = useMutation({
		...permissions,
		onMutate: async () => ({ ...(await permissions.onMutate()), queryKey }),
		retry: false,
		gcTime: 0,
		mutationFn: decideApprovalBundle,
		onSuccess: async (result, _input, submitted) => {
			const queryKey = submitted.queryKey
			if (!result.item) return
			const item = result.item
			await client.cancelQueries({ queryKey, exact: true })
			client.setQueryData<ApprovalBundleLoaderData>(queryKey, (old) =>
				replaceItem(old, item),
			)
		},
	})
	const approveAllMutation = useMutation({
		...permissions,
		retry: false,
		gcTime: 0,
		mutationFn: async (input: {
			path: BundlePath
			queue: Array<ApprovalItemView>
			isCurrent: () => boolean
		}) => {
			const response = await approveAllApprovalBundle({
				data: {
					...input.path,
					items: input.queue.map((item) => ({
						item: item.key,
						fingerprint: item.fingerprint!,
					})),
				},
			})
			if (!response.ok) throw new Error(response.error)
			let approved = 0
			let failed = 0
			let overloaded = false
			const settled = new Set<string>()
			for await (const event of response.events) {
				if (!input.isCurrent()) continue
				if (event.phase === 'approving') {
					setBatchItems((previous) =>
						new Map(previous).set(event.item, 'approving'),
					)
					continue
				}
				settled.add(event.item)
				const { result } = event
				if (result.ok) approved += 1
				else {
					failed += 1
					overloaded ||= result.error === approvalOverloadedMessage
				}
				setBatchItems((previous) => {
					const next = new Map(previous)
					next.delete(event.item)
					return next
				})
				if (!result.ok)
					setErrors((previous) =>
						new Map(previous).set(event.item, result.error),
					)
				const item = result.item
				if (item) {
					await client.cancelQueries({ queryKey, exact: true })
					client.setQueryData<ApprovalBundleLoaderData>(queryKey, (old) =>
						replaceItem(old, item),
					)
				}
				setApproveAll({ approved, failed, total: input.queue.length })
			}
			return { approved, settled, overloaded }
		},
	})
	async function decide(
		path: BundlePath,
		item: ApprovalItemView,
		action: 'approve' | 'deny',
	): Promise<boolean> {
		if (batch.current || failedItems.current.has(item.key)) return false
		if (claims.current.has(item.key) || !item.fingerprint) return false
		claims.current.add(item.key)
		setBusy(new Set(claims.current))
		setErrors((previous) => {
			const next = new Map(previous)
			next.delete(item.key)
			return next
		})
		const isCurrent = capture()
		try {
			const result = await mutation.mutateAsync({
				data: {
					...path,
					action,
					item: item.key,
					fingerprint: item.fingerprint,
				},
			})
			if (!result.ok && isCurrent())
				setErrors((previous) => new Map(previous).set(item.key, result.error))
			return result.ok
		} catch (error) {
			if (isCurrent())
				setErrors((previous) =>
					new Map(previous).set(
						item.key,
						error instanceof Error
							? error.message
							: 'Kody could not be reached. Try again.',
					),
				)
			return false
		} finally {
			claims.current.delete(item.key)
			if (isCurrent()) setBusy(new Set(claims.current))
			if (claims.current.size === 0 && !batch.current)
				void client.invalidateQueries({
					queryKey,
					exact: true,
				})
		}
	}
	async function runApproveAll(path: BundlePath, view: ApprovalBundleView) {
		if (batch.current) return
		const queue = approvalItemsReadyToApprove(view, failedItems.current).filter(
			(item) => !claims.current.has(item.key) && item.fingerprint,
		)
		if (queue.length === 0) return
		batch.current = true
		setApproveAll({ approved: 0, failed: 0, total: queue.length })
		setBatchItems(new Map(queue.map((item) => [item.key, 'queued'])))
		setSummary(null)
		setErrors((previous) => {
			const next = new Map(previous)
			for (const item of queue) next.delete(item.key)
			return next
		})
		const isCurrent = capture()
		try {
			const { approved, settled, overloaded } =
				await approveAllMutation.mutateAsync({
					path,
					queue,
					isCurrent,
				})
			if (!isCurrent()) return
			const lost = queue.filter((item) => !settled.has(item.key))
			if (lost.length > 0)
				setErrors((previous) => {
					const next = new Map(previous)
					for (const item of lost)
						next.set(
							item.key,
							'Kody stopped reporting on this approval. Reload to see whether it finished.',
						)
					return next
				})
			setSummary(
				overloaded
					? approvalOverloadedMessage
					: approveAllSummary({ approved, total: queue.length }),
			)
		} catch (error) {
			if (isCurrent())
				setSummary(
					error instanceof Error
						? error.message
						: 'Kody could not be reached. Try again.',
				)
		} finally {
			batch.current = false
			if (isCurrent()) {
				setApproveAll(null)
				setBatchItems(new Map())
			}
			void client.invalidateQueries({
				queryKey,
				exact: true,
			})
		}
	}

	function renderActions(path: BundlePath, item: ApprovalItemView) {
		const batchState = batchItems.get(item.key) ?? null
		const isBusy = busy.has(item.key) || batchState === 'approving'
		const locked = isBusy || approveAll !== null
		if (item.status !== 'pending' || (!item.canApprove && !item.canDeny))
			return null
		return (
			<Inline gap="sm" css={{ flex: 'none' }}>
				{item.canApprove ? (
					<Button
						type="button"
						data-testid="approval-bundle-approve"
						disabled={locked}
						variant="primary"
						size="sm"
						onClick={() => void decide(path, item, 'approve')}
						pending={isBusy}
						pendingLabel="Working…"
					>
						Approve
					</Button>
				) : null}
				{item.canDeny ? (
					confirmingDeny === item.key ? (
						<>
							<Button
								type="button"
								data-testid="approval-bundle-deny-confirm"
								disabled={locked}
								variant="danger"
								size="sm"
								onClick={() => {
									setConfirmingDeny(null)
									void decide(path, item, 'deny')
								}}
							>
								{item.type === 'publish' ? 'Deny and drop it' : 'Deny'}
							</Button>
							<Button
								type="button"
								disabled={locked}
								variant="secondary"
								size="sm"
								onClick={() => {
									setConfirmingDeny(null)
								}}
							>
								Keep
							</Button>
						</>
					) : (
						<Button
							type="button"
							data-testid="approval-bundle-deny"
							disabled={locked}
							variant="secondary"
							size="sm"
							onClick={() => {
								setConfirmingDeny(item.key)
							}}
						>
							Deny
						</Button>
					)
				) : null}
			</Inline>
		)
	}

	function renderItem(path: BundlePath, item: ApprovalItemView): ReactNode {
		const batchState = batchItems.get(item.key) ?? null
		const error = errors.get(item.key) ?? null
		const hasDetails =
			item.grants.length > 0 ||
			Boolean(item.fingerprint && item.detailLabel) ||
			Boolean(item.reviewHref)
		return (
			<li
				key={item.key}
				data-testid="approval-bundle-item"
				data-item={item.key}
				data-status={item.status}
				data-progress={batchState ?? undefined}
				css={{
					...stackCss('sm'),
					padding: spacing.md,
					borderTop: `1px solid ${colors.borderSubtle}`,
				}}
			>
				<div css={rowCss}>
					<Stack gap="xs" css={{ flex: 1 }}>
						<Inline gap="sm">
							<h3
								css={{
									margin: 0,
									fontSize: typography.fontSize.base,
									fontWeight: typography.fontWeight.semibold,
								}}
							>
								{item.title}
							</h3>
							<Badge
								data-testid="approval-bundle-item-status"
								tone={batchState ? 'neutral' : statusTone(item.status)}
							>
								{batchState === 'approving'
									? 'Approving…'
									: batchState === 'queued'
										? 'Queued'
										: approvalItemStatusLabel(item.status)}
							</Badge>
						</Inline>
						<p css={smallMutedCss}>{item.summary}</p>
						{item.statusMessage ? (
							<p css={smallMutedCss}>{item.statusMessage}</p>
						) : null}
						{hasDetails ? (
							<details
								data-testid="approval-bundle-item-details"
								css={accountDisclosureCss}
							>
								<summary>{grantDisclosureLabel(item.grants)}</summary>
								<Stack gap="md">
									{item.grants.map(renderGrant)}
									{item.fingerprint && item.detailLabel ? (
										<MetadataGrid
											items={[
												{
													key: 'id',
													label: item.detailLabel,
													value: (
														<IdValue
															value={item.fingerprint}
															label={item.detailLabel.toLowerCase()}
														/>
													),
												},
											]}
										/>
									) : null}
									{item.securityAudit && item.reviewHref ? (
										<p
											data-testid="approval-bundle-security-audit"
											css={smallMutedCss}
										>
											Security audit:{' '}
											<TextLink
												href={`${item.reviewHref}#${packageSecurityAuditAnchor}`}
											>
												{item.securityAudit.status === 'not_audited' ? (
													'No security audit performed'
												) : (
													<>
														{auditedLabel(item.securityAudit)} ·{' '}
														{
															packageSecurityAuditVerdictLabels[
																item.securityAudit.verdict
															]
														}
													</>
												)}
											</TextLink>
										</p>
									) : null}
									{item.reviewHref ? (
										<TextLink tone="muted" href={item.reviewHref}>
											Open its own approval page
										</TextLink>
									) : null}
								</Stack>
							</details>
						) : null}
					</Stack>
					{renderActions(path, item)}
				</div>
				{error ? (
					<p
						role="alert"
						data-testid="approval-bundle-item-error"
						css={{ margin: 0, color: colors.danger }}
					>
						{error}
					</p>
				) : null}
			</li>
		)
	}

	function renderGroup(
		path: BundlePath,
		group: ApprovalBundlePackageGroup,
		index: number,
	) {
		return (
			<section
				key={group.package?.id ?? `unavailable-${index}`}
				aria-label={group.package?.name ?? 'Unavailable items'}
				data-testid="approval-bundle-group"
				css={{ ...cardCss, gap: 0, padding: 0, overflow: 'hidden' }}
			>
				<Stack gap="xs" css={{ padding: spacing.md }}>
					<h2 css={{ ...cardTitleCss, margin: 0 }}>
						{group.package ? (
							<TextLink tone="inherit" href={group.package.href}>
								<code>{group.package.name}</code>
							</TextLink>
						) : (
							'Unavailable items'
						)}
					</h2>
					<p css={smallMutedCss}>
						{plural(group.items.length, 'change', 'changes')}
					</p>
				</Stack>
				<ul css={listCss}>
					{group.items.map((item) =>
						item.retryable ? (
							<UnavailableItem key={item.key} href={item.reviewHref} />
						) : (
							<ApprovalItemBoundary
								key={item.key}
								href={item.reviewHref ?? item.package?.href ?? null}
								onFailure={() => {
									failedItems.current.add(item.key)
									setUnrendered(new Set(failedItems.current))
								}}
								renderItem={() => renderItem(path, item)}
							/>
						),
					)}
				</ul>
			</section>
		)
	}

	if (!payload.ok) {
		if (payload.reason === 'failed')
			return <ApprovalBundleFailure orgSlug={orgSlug} />
		if (payload.reason === 'unavailable') {
			return (
				<section css={stackedPageCss} data-testid="approval-bundle">
					<header css={pageHeaderCss}>
						<span css={pageEyebrowCss}>Review approvals</span>
						<h1 css={pageTitleCss}>Nothing here for you to approve</h1>
						<p css={pageDescriptionCss}>
							This approval link is not waiting on you in @{orgSlug}. It may be
							meant for someone else, already approved or denied, or withdrawn
							by the agent. Ask your agent for a new link to review whatever
							still waits.
						</p>
					</header>
				</section>
			)
		}

		return (
			<section css={stackedPageCss} data-testid="approval-bundle">
				<header css={pageHeaderCss}>
					<span css={pageEyebrowCss}>Review approvals</span>
					<h1 css={pageTitleCss}>This link expired</h1>
					<p css={pageDescriptionCss}>
						Approval links stop working after 30 days. Anything you already
						approved or denied from this link stays in effect. Ask your agent
						for a new link to review whatever still waits.
					</p>
				</header>
			</section>
		)
	}
	const view = payload.view
	const groups = view.groups
	const remaining = approvalItemsAwaitingDecision(view).length
	const ready = approvalItemsReadyToApprove(view, unrendered).length

	const items = groups.flatMap((group) => group.items)
	const degraded = unrendered.size > 0 || items.some((item) => item.retryable)
	const allDecided =
		items.length > 0 && items.every((item) => item.decision !== null)

	return (
		<section
			css={stackedPageCss}
			data-testid="approval-bundle"
			aria-busy={busy.size > 0 || approveAll ? 'true' : undefined}
		>
			<header css={pageHeaderCss}>
				<div css={rowCss}>
					<Stack gap="sm" css={{ flex: 1 }}>
						<span css={pageEyebrowCss}>Review approvals</span>
						<h1 css={{ ...pageTitleCss, margin: 0 }}>
							{remaining > 0
								? remaining === 1
									? '1 change waits for you'
									: `${remaining} changes wait for you`
								: degraded
									? 'Some approvals are unavailable'
									: allDecided
										? `All ${items.length} ${items.length === 1 ? 'change is' : 'changes are'} decided`
										: 'Nothing here waits for you'}
						</h1>
						<p css={{ ...pageDescriptionCss, margin: 0 }}>
							An agent
							{view.bundle.createdVia
								? ` using ${view.bundle.createdVia}`
								: ''}{' '}
							made this link for <code>@{path.orgSlug}</code>. Nothing is
							granted until you approve. Credential values are never shown.
						</p>
					</Stack>
					<Stack gap="xs" css={{ flex: 'none', maxWidth: '100%' }}>
						<Button
							type="button"
							data-testid="approval-bundle-approve-all"
							disabled={ready === 0 || approveAll !== null}
							variant="primary"
							size="md"
							onClick={() => void runApproveAll(path, view)}
						>
							{approveAll
								? approvingAllLabel(approveAll.total)
								: approveAllLabel(
										ready,
										degraded ? Math.max(1, remaining) : remaining,
									)}
						</Button>
						{approveAll ? (
							<p
								role="status"
								data-testid="approval-bundle-progress"
								css={smallMutedCss}
							>
								{approveAllProgress(approveAll)}
							</p>
						) : null}
						{summary ? (
							<p
								role="status"
								data-testid="approval-bundle-summary"
								css={{ ...smallMutedCss, color: colors.text }}
							>
								{summary}
							</p>
						) : null}
					</Stack>
				</div>
			</header>

			{view.bundle.note ? (
				<aside
					aria-label="Note from your agent"
					data-testid="approval-bundle-note"
					css={{
						...stackCss('xs'),
						padding: `${spacing.sm} ${spacing.md}`,
						borderRadius: radius.md,
						border: `1px solid ${colors.border}`,
						background: colors.surface,
					}}
				>
					<p
						css={{
							...smallMutedCss,
							fontWeight: typography.fontWeight.semibold,
						}}
					>
						Note from the agent (Kody did not write this)
					</p>
					<p css={{ margin: 0, whiteSpace: 'pre-wrap' }}>{view.bundle.note}</p>
				</aside>
			) : null}

			{groups.map((group, index) => renderGroup(path, group, index))}
		</section>
	)
}
