import { css } from '@tokenami/css'
import { useState } from 'react'
import { spacing } from '#universal/styles/tokens.ts'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
	changeAppPreview,
	readAppPreviews,
} from '#start/server/package-previews'
import { Alert } from '../components/alert.tsx'
import { Button } from '../components/button.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { TextLink } from '../components/text-link.tsx'

type Action = Parameters<typeof changeAppPreview>[0]['data']
type Preview = Awaited<ReturnType<typeof readAppPreviews>>[number]
const stack = { '--display': 'grid', '--gap': spacing.sm }
const [rowClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': 'var(--space_xs)',
})()

function expiry(value: string) {
	return (
		<time dateTime={value}>
			{new Date(value).toLocaleString(undefined, {
				dateStyle: 'medium',
				timeStyle: 'short',
			})}
		</time>
	)
}

export function PackagePreviews({
	orgSlug,
	packageId,
	canPublish,
}: {
	orgSlug: string
	packageId: string
	canPublish: boolean
}) {
	const scope = { orgSlug, packageId }
	const query = useQuery({
		queryKey: ['package-previews', orgSlug, packageId],
		queryFn: () => readAppPreviews({ data: scope }),
	})
	return (
		<section {...css(stack)} aria-label="Hosted previews">
			<h2>Hosted previews</h2>
			<p>
				Review an isolated build before publishing it. Create a preview with{' '}
				<code>kody preview create</code>.
			</p>
			{query.isPending ? <p role="status">Loading previews…</p> : null}
			{query.isError ? (
				<Alert tone="error">Could not load previews.</Alert>
			) : null}
			{query.data?.length === 0 ? <p>No active previews.</p> : null}
			{query.data?.map((preview) => (
				<PreviewCard
					key={`${preview.id}:${preview.digest ?? ''}`}
					preview={preview}
					scope={scope}
					canPublish={canPublish}
					reload={async () => {
						await query.refetch()
					}}
				/>
			))}
		</section>
	)
}

function PreviewCard({
	preview,
	scope,
	canPublish,
	reload,
}: {
	preview: Preview
	scope: { orgSlug: string; packageId: string }
	canPublish: boolean
	reload: () => Promise<void>
}) {
	const [created, setCreated] = useState<{ url: string; id: string } | null>(
		null,
	)
	const [confirm, setConfirm] = useState<
		'delete' | 'promote' | { shareId: string } | null
	>(null)
	const mutation = useMutation({
		mutationFn: async (data: Action) => {
			const result = await changeAppPreview({ data })
			if ('error' in result && result.error) throw new Error(result.error)
			if ('url' in result && typeof result.url === 'string')
				setCreated({ url: result.url, id: result.id })
			if (data.operation === 'revoke' && data.shareId === created?.id)
				setCreated(null)
			return result
		},
		onSettled: reload,
	})
	const submit = (
		action: Pick<Action, 'operation'> & {
			artifactDigest?: string
			shareId?: string
		},
	) => {
		setConfirm(null)
		mutation.mutate({ ...scope, ...action, id: preview.id } as Action)
	}
	const finishing = preview.status === 'finish_publishing'
	const digest = preview.digest
	const canShare = Boolean(
		digest &&
		(preview.target === 'mock' ||
			preview.status === 'approved' ||
			finishing ||
			preview.status === 'published'),
	)
	return (
		<article
			{...css(stack, {
				'--border-top': '1px solid var(--border)',
				'--padding-block': spacing.sm,
			})}
		>
			<h3>
				{preview.target === 'mock' ? 'Mock preview' : 'Connected preview'}
			</h3>
			<div className={rowClass}>
				{preview.url ? (
					<TextLink href={preview.url}>Open preview</TextLink>
				) : null}
				<span>Expires {expiry(preview.expiresAt)}</span>
				{digest ? (
					<code title={digest}>{digest.slice(0, 12)}</code>
				) : (
					<span>Building</span>
				)}
				{finishing ? (
					<strong>Finishing publish</strong>
				) : preview.status === 'published' ? (
					<strong>Published</strong>
				) : preview.status === 'pending' ? (
					<span>Owner approval pending</span>
				) : preview.status === 'rejected' ? (
					<span>Owner approval rejected</span>
				) : null}
			</div>
			<div className={rowClass}>
				<Button
					type="button"
					disabled={!canShare || mutation.isPending}
					onClick={() =>
						digest && submit({ operation: 'create', artifactDigest: digest })
					}
				>
					Create share link
				</Button>
				{canPublish && digest && preview.status !== 'published' ? (
					<Button
						type="button"
						disabled={!canShare || mutation.isPending}
						onClick={() =>
							finishing
								? submit({ operation: 'promote', artifactDigest: digest })
								: setConfirm('promote')
						}
					>
						{finishing ? 'Retry publish' : 'Promote'}
					</Button>
				) : null}
				<Button
					type="button"
					disabled={finishing || mutation.isPending}
					onClick={() => setConfirm('delete')}
				>
					Delete preview
				</Button>
			</div>
			{typeof confirm === 'string' ? (
				<div className={rowClass}>
					<span>
						{confirm === 'delete'
							? 'Delete this preview and revoke its share links?'
							: 'Advance Git main and publish this exact revision to production?'}
					</span>
					<Button
						type="button"
						onClick={() =>
							submit({
								operation: confirm,
								...(digest ? { artifactDigest: digest } : {}),
							})
						}
					>
						{confirm === 'delete' ? 'Confirm delete' : 'Confirm promotion'}
					</Button>
					<Button type="button" onClick={() => setConfirm(null)}>
						Cancel
					</Button>
				</div>
			) : null}
			{created ? (
				<p className={rowClass}>
					Copy this anonymous link now.{' '}
					<CopyTextButton value={created.url} idleLabel="Copy share link" />
				</p>
			) : null}
			{preview.shares.length ? (
				<ul aria-label="Active share links">
					{preview.shares.map((share) => (
						<li key={share.id}>
							<span>
								Link {share.id.slice(0, 8)} expires{' '}
								{expiry(share.expires_at)}{' '}
							</span>
							<Button
								type="button"
								disabled={mutation.isPending}
								onClick={() => setConfirm({ shareId: share.id })}
							>
								Revoke link
							</Button>
							{typeof confirm === 'object' && confirm?.shareId === share.id ? (
								<div className={rowClass}>
									<span>
										Revoke this share link? Anyone using it will lose access.
									</span>
									<Button
										type="button"
										onClick={() =>
											submit({ operation: 'revoke', shareId: share.id })
										}
									>
										Confirm revoke
									</Button>
									<Button type="button" onClick={() => setConfirm(null)}>
										Cancel
									</Button>
								</div>
							) : null}
						</li>
					))}
				</ul>
			) : null}
			{mutation.isError ? (
				<Alert tone="error">{mutation.error.message}</Alert>
			) : null}
		</article>
	)
}
