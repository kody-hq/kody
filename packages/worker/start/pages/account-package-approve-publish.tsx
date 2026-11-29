/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import {
	approvePackagePublish,
	checkPackagePublishCommit,
} from '#start/server/package-mutations'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { ErrorAgentPromptButton } from '../components/error-agent-prompt-button.tsx'
import { buildHumanApprovalErrorAgentPrompt } from '#universal/error-agent-prompt-presets.ts'
import { usePackageMutation } from '../package-mutation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import type { CSSObject } from '@emotion/react'
import { useState, useRef, type ReactNode } from 'react'
import { shortCommunityCommit } from '#universal/community-display.ts'
import { useRouter } from '@tanstack/react-router'

import {
	AccountManagementMessage,
	AccountManagementShell,
	AccountPageHeader,
	IdValue,
	MetadataGrid,
	accountDisclosureCss,
} from './account-management-components.tsx'
import { getAccentCalloutCss } from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import type {
	AccountPackageListingBehindHint,
	AccountPackageApprovePublishLoaderData,
	AccountPackagePublishDiffBinary,
} from '#universal/loader-data.ts'
import {
	PublishChecksPanel,
	usePublishCommitChecks,
} from './account-package-publish-checks.tsx'
function approvePublishDetailItems(
	payload: AccountPackageApprovePublishLoaderData,
) {
	const items: Array<{ label: string; value: ReactNode }> = []
	// Title already names the short public commit when nothing is pending,
	// do not repeat it in the metadata grid.
	if (payload.alreadyPublished || !payload.pendingCommit) {
		return items
	}
	items.push(
		{
			label: 'Current published commit',
			value: payload.publishedCommit ? (
				<IdValue value={payload.publishedCommit} label="published commit" />
			) : (
				'None'
			),
		},
		{
			label: payload.package.lockedAt ? 'Commit to promote' : 'HEAD to publish',
			value: <IdValue value={payload.pendingCommit} label="pending commit" />,
		},
	)
	return items
}

function renderListingBehindPrompt(input: {
	listing?: AccountPackageListingBehindHint | null
}) {
	if (!input.listing?.behind) return null
	return (
		<div
			data-testid="approve-publish-listing-syncing"
			css={{
				display: 'grid',
				gap: spacing.xs,
				padding: spacing.sm,
				borderRadius: '0.55rem',
				border: `1px solid ${colors.border}`,
				backgroundColor: colors.surface,
			}}
		>
			<p css={{ margin: 0, color: colors.text }}>
				The community listing is catching up to this published version. No extra
				republish step is required.
			</p>
		</div>
	)
}

export function AccountPackageApprovePublishRoute({
	payload,
}: {
	payload: AccountPackageApprovePublishLoaderData
	username: string
	kodyId: string
}) {
	const mutation = usePackageMutation(
		payload.package.id,
		approvePackagePublish,
		'approve-publish',
	)
	const capture = useSubmitterScope()
	const router = useRouter(),
		currentHref = useMatchedPageScope().pageLocation.href
	const [busy, setBusy] = useState(false),
		[message, setMessage] = useState<string | null>(null)
	const [promotedListing, setPromotedListing] =
		useState<AccountPackageListingBehindHint | null>(null)
	const busyRef = useRef(false)
	async function promoteCommit() {
		if (!payload.pendingCommit || busyRef.current) return
		await submit(
			{
				packageId: payload.package.id,
				commit: payload.pendingCommit,
			},
			payload.packageHref,
		)
	}
	async function submit(
		body: Parameters<typeof approvePackagePublish>[0]['data'],
		destination: string,
	) {
		if (busyRef.current) return
		busyRef.current = true
		setBusy(true)
		setMessage(null)
		const isCurrent = capture()
		try {
			const accepted = await mutation.submit(body)
			if (isCurrent()) {
				if (accepted.listing?.behind) setPromotedListing(accepted.listing)
				else await router.navigate({ to: destination })
			}
		} catch (error) {
			if (isCurrent())
				setMessage(
					error instanceof Error
						? error.message
						: 'Unable to approve these changes.',
				)
		} finally {
			busyRef.current = false
			setBusy(false)
		}
	}
	const nothingToPublish =
		payload != null && (payload.alreadyPublished || !payload.pendingCommit)
	const upToDateShort =
		payload?.alreadyPublished && payload.publishedCommit
			? shortCommunityCommit(payload.publishedCommit)
			: null
	const headUpToDate =
		Boolean(payload?.alreadyPublished) &&
		Boolean(payload?.pendingIsDefaultHead) &&
		upToDateShort != null
	const pinnedCommitAlreadyPublished =
		Boolean(payload?.alreadyPublished) &&
		payload?.pendingIsDefaultHead === false &&
		upToDateShort != null
	const detailItems = approvePublishDetailItems(payload)
	const checks = usePublishCommitChecks({
		packageId: payload.package.id,
		commit: nothingToPublish || promotedListing ? null : payload.pendingCommit,
		check: checkPackagePublishCommit,
	})
	// Promote waits for the preview and stays off while it reports failures.
	// A preview that could not run leaves Promote on: Promote runs the same
	// checks again before it publishes anything.
	const promoteBlocked =
		checks.status === 'running' || checks.status === 'failed'
	return (
		<AccountManagementShell
			layout="detail"
			currentHref={currentHref}
			busy={busy}
		>
			<AccountPageHeader
				title={
					promotedListing
						? 'Published'
						: headUpToDate
							? `Nothing to publish: the public version is up to date at ${upToDateShort}`
							: pinnedCommitAlreadyPublished
								? `This commit is already published at ${upToDateShort}`
								: nothingToPublish
									? 'Nothing to publish'
									: payload?.package.lockedAt
										? 'Approve package publish'
										: 'Publish HEAD'
				}
				description={
					promotedListing
						? 'This version is live. The community listing follows automatically when the package is public.'
						: headUpToDate
							? 'No unpublished commit is waiting. Nothing was approved or changed.'
							: pinnedCommitAlreadyPublished
								? 'The commit in this link matches the live version. Open Approve without a commit pin to review default-branch HEAD if it has moved.'
								: nothingToPublish
									? 'No commit is available to publish from this page.'
									: payload?.package.lockedAt
										? 'Review the files that changed since the last publish, then promote this commit. The package stays locked.'
										: 'Review the files that changed since the last publish, then publish default-branch HEAD. Runtime keeps using the published commit until you do.'
				}
				currentHref={currentHref}
			/>
			{message ? (
				<>
					<AccountManagementMessage tone="error">
						{message}
					</AccountManagementMessage>
					<ErrorAgentPromptButton
						prompt={buildHumanApprovalErrorAgentPrompt({
							activity:
								'Approving a package publish from the browser approval page.',
							errorMessage: message,
							ids: {
								packageName: payload?.package.name,
								packageKodyId: payload?.package.kodyId,
								path: currentHref,
							},
						})}
					/>
				</>
			) : null}

			{promotedListing ? (
				<section
					data-testid="package-approve-publish-success"
					css={getAccentCalloutCss()}
				>
					<p>
						{payload.package.name} is published at{' '}
						<code>{shortCommunityCommit(payload.pendingCommit ?? '')}</code>.
					</p>
					{renderListingBehindPrompt({ listing: promotedListing })}
					<Button href={payload.packageHref} variant="primary">
						Back to package
					</Button>
				</section>
			) : null}
			{payload && !promotedListing ? (
				<section
					data-testid="package-approve-publish-card"
					css={getAccentCalloutCss()}
				>
					<div css={{ display: 'grid', gap: spacing.xs }}>
						<h2
							css={{
								margin: 0,
								fontSize: typography.fontSize.lg,
								fontWeight: typography.fontWeight.semibold,
								color: colors.text,
							}}
						>
							{payload.package.name}
						</h2>
						<p css={{ margin: 0, color: colors.textMuted }}>
							{payload.package.lockedAt
								? 'This package is locked. Promoting a commit does not unlock it.'
								: 'This package is not locked. Lock it from the package page if you want later publishes to require approval.'}
						</p>
					</div>
					{renderListingBehindPrompt({ listing: payload.listing })}
					{payload.secretMountCompatNotice ? (
						<p
							data-testid="secret-mount-compat-notice"
							css={{
								margin: 0,
								color: colors.text,
								padding: spacing.sm,
								borderRadius: '0.55rem',
								border: `1px solid ${colors.warning}`,
							}}
						>
							{payload.secretMountCompatNotice}
						</p>
					) : null}
					{payload.allowedPackagesPublishNotice ? (
						<p
							data-testid="allowed-packages-publish-notice"
							css={{
								margin: 0,
								color: colors.text,
								padding: spacing.sm,
								borderRadius: '0.55rem',
								border: `1px solid ${colors.warning}`,
								whiteSpace: 'pre-wrap',
							}}
						>
							{payload.allowedPackagesPublishNotice}
						</p>
					) : null}
					<PublishChecksPanel
						state={checks}
						locked={Boolean(payload.package.lockedAt)}
					/>
					{nothingToPublish && headUpToDate ? (
						<p
							data-testid="approve-publish-empty-state"
							css={{ margin: 0, color: colors.textMuted }}
						>
							You are all caught up. Come back here when HEAD moves, or when an
							agent asks you to approve a locked publish.
						</p>
					) : null}
					{detailItems.length > 0 ? (
						<details
							data-testid="package-approve-publish-details"
							css={accountDisclosureCss}
						>
							<summary>Details</summary>
							<MetadataGrid items={detailItems} />
						</details>
					) : null}
					<div
						css={{
							display: 'flex',
							flexWrap: 'wrap',
							gap: spacing.xs,
						}}
					>
						{payload.alreadyPublished || !payload.pendingCommit ? (
							<Button
								href={payload.packageHref}
								variant="primary"
								css={{ display: 'inline-flex', textDecoration: 'none' }}
							>
								Back to package
							</Button>
						) : (
							<>
								<Button
									type="button"
									data-testid="approve-package-publish"
									disabled={busy || promoteBlocked}
									variant="primary"
									onClick={() => void promoteCommit()}
								>
									{busy
										? payload.package.lockedAt
											? 'Promoting…'
											: 'Publishing…'
										: payload.package.lockedAt
											? 'Promote this commit'
											: 'Publish HEAD'}
								</Button>
								<Button
									href={payload.packageHref}
									variant="secondary"
									css={{ display: 'inline-flex', textDecoration: 'none' }}
								>
									Cancel
								</Button>
							</>
						)}
						<Button
							href={payload.filesHref}
							variant="secondary"
							css={{ display: 'inline-flex', textDecoration: 'none' }}
						>
							Browse published files
						</Button>
					</div>
					<section
						data-testid="package-publish-diff"
						css={{ display: 'grid', gap: spacing.sm }}
					>
						<h3
							css={{
								margin: 0,
								fontSize: typography.fontSize.base,
								fontWeight: typography.fontWeight.semibold,
								color: colors.text,
							}}
						>
							{payload.alreadyPublished
								? 'No unpublished changes'
								: payload.diff.files.length === 0
									? 'Could not load a file diff for these commits'
									: `${payload.diff.files.length} file${payload.diff.files.length === 1 ? '' : 's'} changed`}
						</h3>
						{payload.diff.omittedCount > 0 ? (
							<p css={{ margin: 0, color: colors.textMuted }}>
								{payload.diff.omittedCount} more file
								{payload.diff.omittedCount === 1 ? '' : 's'} omitted.
							</p>
						) : null}
						{payload.diff.files.map((file) => (
							<details
								key={file.path}
								data-testid="package-publish-diff-file"
								data-status={file.status}
								css={diffFileCss}
							>
								<summary css={diffSummaryCss}>
									<span css={diffStatusCss}>{file.status}</span>
									<code>{file.path}</code>
								</summary>
								{file.binary ? (
									<PublishDiffBinaryChange binary={file.binary} />
								) : file.patch ? (
									<pre css={diffPatchCss}>{file.patch}</pre>
								) : (
									<p css={{ margin: 0, color: colors.textMuted }}>
										Preview unavailable for this file.
									</p>
								)}
							</details>
						))}
					</section>
				</section>
			) : null}
		</AccountManagementShell>
	)
}

function shortBinaryHash(binary: AccountPackagePublishDiffBinary | null) {
	return binary ? binary.sha256.slice(0, 12) : 'none'
}

function PublishDiffBinaryChange({
	binary,
}: {
	binary: NonNullable<
		AccountPackageApprovePublishLoaderData['diff']['files'][number]['binary']
	>
}) {
	const current = binary.after ?? binary.before
	const wasm = binary.after?.wasm ?? null
	return (
		<div data-testid="package-publish-diff-binary" css={diffBinaryCss}>
			<p css={{ margin: 0 }}>
				Binary changed (<code>{shortBinaryHash(binary.before)}</code> to{' '}
				<code>{shortBinaryHash(binary.after)}</code>)
				{current ? `, ${current.byteSize.toLocaleString()} bytes` : ''}
			</p>
			{binary.after ? (
				<p css={{ margin: 0, color: colors.textMuted }}>
					SHA-256 <code>{binary.after.sha256}</code>
				</p>
			) : null}
			{wasm ? (
				<p css={{ margin: 0, color: colors.textMuted }}>
					WebAssembly imports:{' '}
					{wasm.imports.length > 0 ? wasm.imports.join(', ') : 'none'}. Exports:{' '}
					{wasm.exports.length > 0 ? wasm.exports.join(', ') : 'none'}.
				</p>
			) : null}
		</div>
	)
}

const diffBinaryCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	padding: spacing.sm,
	borderTop: `1px solid ${colors.border}`,
	fontSize: typography.fontSize.sm,
	color: colors.text,
	'& code': {
		font: `500 0.8rem/1.3 ${typography.fontFamilyMono}`,
		wordBreak: 'break-all' as const,
	},
}

const diffFileCss: CSSObject = {
	margin: 0,
	borderRadius: '0.55rem',
	border: `1px solid ${colors.border}`,
	backgroundColor: colors.background,
}

const diffSummaryCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.xs,
	padding: `${spacing.xs} ${spacing.sm}`,
	cursor: 'pointer',
	color: colors.text,
	'& code': {
		font: `500 0.85rem/1.3 ${typography.fontFamilyMono}`,
	},
}

const diffStatusCss: CSSObject = {
	flexShrink: 0,
	fontSize: typography.fontSize.xs,
	fontWeight: typography.fontWeight.semibold,
	textTransform: 'uppercase' as const,
	letterSpacing: '0.04em',
	color: colors.textMuted,
}

const diffPatchCss: CSSObject = {
	margin: 0,
	padding: spacing.sm,
	overflowX: 'auto' as const,
	borderTop: `1px solid ${colors.border}`,
	font: `400 0.78rem/1.45 ${typography.fontFamilyMono}`,
	whiteSpace: 'pre-wrap' as const,
	color: colors.text,
}
