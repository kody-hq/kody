/** @jsxImportSource @emotion/react */
import { inlineCss, stackCss } from '../components/layout.tsx'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { StoragePlan } from './file-storage-plan.tsx'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { filesAccessResources } from '../files-query.ts'
import { usePageInvalidation } from '../page-invalidation.ts'
import { useRef, useState } from 'react'
import { useExternalInstanceSync } from '../lib/primitives.ts'
import type { z } from 'zod'
import type { fileStorageStatusSchema } from '#universal/file-storage.ts'
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import {
	readFileStorage,
	readFileStoragePlan,
	updateFileRetention,
	readFileStorageCredentials,
	setFileStorage,
	startFileStorageMigration,
} from '#start/server/file-storage'
import { readFilesStorageUsage } from '#start/server/files'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { Input, Select } from '../components/input.tsx'
import { Button } from '../components/button.tsx'
import { Field } from '../components/field.tsx'
import { Badge } from '../components/badge.tsx'
import { TextLink } from '../components/text-link.tsx'
import {
	describeStorageUsage,
	formatStorageSize,
} from './workspace-storage-controls.tsx'

const bucketSetupPrompts = {
	'Cloudflare R2':
		'Help me create a private Cloudflare R2 bucket for Kody Files. Show me how to create an Object Read & Write key scoped to that bucket and find its S3 API endpoint. Use region auto.',
	'Amazon S3':
		'Help me create a private Amazon S3 bucket for Kody Files. Show me how to create a dedicated access key with permission to read, write, and delete objects in that bucket and find its regional HTTPS S3 endpoint and region.',
	'Backblaze B2':
		'Help me connect a private Backblaze B2 bucket to Kody Files. Show me how to create a dedicated application key scoped to this bucket for reading, writing and deleting files. Use the application key ID as accessKeyId, the application key as secretAccessKey, and the bucket’s regional S3 HTTPS endpoint and region.',
	'DigitalOcean Spaces':
		'Help me connect a private DigitalOcean Spaces bucket to Kody Files. Show me how to create a dedicated key scoped to read, write and delete objects in this bucket. Use the regional HTTPS origin endpoint without the bucket name or CDN and the region of the Space.',
} as const

const sectionTitleCss = {
	margin: 0,
	fontSize: typography.fontSize.sm,
	fontWeight: typography.fontWeight.semibold,
} as const
const mutedCss = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
	lineHeight: 1.5,
	overflowWrap: 'anywhere',
} as const
const sectionCss = {
	...stackCss('sm'),
	borderTop: `1px solid ${colors.borderSubtle}`,
	paddingTop: spacing.md,
} as const

export default function FileStorageSettings({
	orgSlug,
	onClose,
	storageReturn,
	action,
	setAction,
}: {
	action: 'plan' | 'cleanup' | null
	setAction: (action: 'plan' | 'cleanup' | null) => void
	orgSlug: string
	storageReturn?: 'complete' | 'cancelled'
	onClose: () => void
}) {
	const refreshFiles = usePageInvalidation([
		...filesAccessResources,
		'loadBillingPage',
	])
	const queryClient = useQueryClient()
	const { actorKey } = useMatchedPageScope()
	const storageQueryKey = ['file-storage', actorKey, orgSlug]
	const [advanced, setAdvanced] = useState(false)
	const planBusy = action === 'plan'
	const [reviewCleanup, setReviewCleanup] = useState(false)
	const cleanupPending = action === 'cleanup'
	const [updated, setUpdated] = useState(false)
	// Checkout opens in another tab so a queued upload keeps its File object.
	// Confirm with the server when this tab becomes visible again.
	const [checkUntil, setCheckUntil] = useState(0)
	const checkoutReturn = storageReturn === 'complete'
	const plan = useQuery({
		queryKey: ['file-storage-plan', actorKey, orgSlug],
		meta: { actorKey },
		queryFn: ({ signal }) => readFileStoragePlan({ data: { orgSlug }, signal }),
		retry: false,
		refetchOnWindowFocus: Boolean(checkUntil || checkoutReturn),
		refetchInterval: (query) =>
			!query.state.data?.paid && checkUntil > Date.now() ? 4000 : false,
	})
	const setStatus = (status: z.infer<typeof fileStorageStatusSchema>) =>
		queryClient.setQueryData(storageQueryKey, status)
	const [endpoint, setEndpoint] = useState(''),
		[bucket, setBucket] = useState(''),
		[region, setRegion] = useState('auto'),
		[credentialName, setCredentialName] = useState(''),
		[busy, setBusy] = useState(false),
		[actionError, setError] = useState('')
	const credentials = useQuery({
		queryKey: ['file-storage-credentials', actorKey, orgSlug],
		meta: { actorKey },
		enabled: advanced,
		queryFn: () => readFileStorageCredentials({ data: { orgSlug } }),
	})
	const usage = useQuery({
		queryKey: ['file-storage-settings-usage', actorKey, orgSlug],
		meta: { actorKey },
		queryFn: ({ signal }) =>
			readFilesStorageUsage({ data: { orgSlug }, signal }),
		retry: false,
		refetchOnWindowFocus: false,
		staleTime: 0,
	})
	const paymentRefreshed = useRef(false)
	const paid = plan.data?.paid && !plan.isFetching && !plan.isError
	const refreshUsage = usage.refetch
	useExternalInstanceSync(() => {
		if (!paid || !(checkoutReturn || checkUntil) || paymentRefreshed.current)
			return
		paymentRefreshed.current = true
		void Promise.all([refreshUsage(), refreshFiles()]).then(() =>
			setUpdated(true),
		)
	}, [paid, checkoutReturn, checkUntil, refreshUsage, refreshFiles])
	const [copyStatus, setCopyStatus] = useState('')
	async function copySetup(provider: keyof typeof bucketSetupPrompts) {
		try {
			await navigator.clipboard.writeText(
				orgScopedAgentPrompt(
					`${bucketSetupPrompts[provider]} Have me save the accessKeyId and secretAccessKey as JSON directly in Kody Credentials and approve the bucket endpoint host. Then walk me through entering the endpoint, bucket and region in Files → Storage settings and selecting that credential. Keep the key out of chat.`,
					orgSlug,
				),
			)
			setCopyStatus(`${provider} setup prompt copied.`)
		} catch {
			setCopyStatus('Could not copy the setup prompt.')
		}
	}
	const operation = useRef<string>(crypto.randomUUID())
	const [reconnecting, setReconnecting] = useState(false)
	const storage = useQuery({
		queryKey: storageQueryKey,
		meta: { actorKey },
		queryFn: () => readFileStorage({ data: { orgSlug } }),
		retry: false,
		refetchOnWindowFocus: false,
		refetchInterval: (query) =>
			query.state.data?.migration?.state === 'running' ? 2000 : false,
	})
	const status = storage.data
	const migration = status?.migration
	const completedAt =
		migration?.state === 'completed' ? migration.completedAt : null
	const refreshedCompletion = useRef<string | null>(null)
	useExternalInstanceSync(() => {
		if (completedAt && refreshedCompletion.current !== completedAt) {
			refreshedCompletion.current = completedAt
			void refreshFiles()
		}
	}, [completedAt, refreshFiles])
	const error =
		actionError ||
		(storage.error && !status
			? storage.error instanceof Error
				? storage.error.message
				: 'Could not load storage.'
			: '')
	const pending = !error && (!status || usage.isPending || plan.isPending)
	const used = usage.data
		? describeStorageUsage({ usage: usage.data, writesEnabled: true })
		: null
	const full = Boolean(used?.blocked)

	async function changeCleanup(enabled: boolean) {
		setAction('cleanup')
		setError('')
		try {
			await queryClient.cancelQueries({ queryKey: storageQueryKey })
			setStatus(await updateFileRetention({ data: { orgSlug, enabled } }))
			setReviewCleanup(false)
		} catch {
			setError('Could not update automatic cleanup. Try again.')
		} finally {
			setAction(null)
		}
	}

	async function startMigration() {
		setBusy(true)
		setError('')
		try {
			await queryClient.cancelQueries({ queryKey: storageQueryKey })
			const next = await startFileStorageMigration({ data: { orgSlug } })
			queryClient.setQueryData<z.infer<typeof fileStorageStatusSchema>>(
				storageQueryKey,
				(current) =>
					current && {
						...current,
						migration: next,
						includedStorage: {
							revisionCount: next.remainingRevisions,
							bytes: next.remainingBytes,
						},
					},
			)
		} catch (e) {
			setError(
				e instanceof Error ? e.message : 'Could not start the migration.',
			)
		} finally {
			setBusy(false)
		}
	}

	return (
		<div
			css={{
				...stackCss('md'),
				flex: 1,
				minHeight: 0,
				overflowY: 'auto',
				scrollbarGutter: 'stable',
				padding: spacing.lg,
				alignContent: 'start',
				fontSize: typography.fontSize.sm,
				...(pending && {
					alignContent: 'center',
				}),
			}}
		>
			{pending ? <LoadingIndicator label="Opening storage settings" /> : null}
			{status && !pending && (
				<>
					<section
						aria-labelledby="file-storage-usage-title"
						css={stackCss('sm')}
					>
						<div
							css={{
								display: 'flex',
								alignItems: 'baseline',
								justifyContent: 'space-between',
								gap: spacing.md,
							}}
						>
							<h3 id="file-storage-usage-title" css={sectionTitleCss}>
								Workspace storage
							</h3>
							<span css={mutedCss}>
								{usage.data && usage.data.usedBytes !== null
									? `${formatStorageSize(usage.data.usedBytes)} of ${formatStorageSize(usage.data.includedBytes)} used`
									: 'Usage is unavailable'}
							</span>
						</div>
						<span
							aria-hidden="true"
							css={{
								display: 'block',
								height: 6,
								borderRadius: radius.full,
								background: colors.border,
								overflow: 'hidden',
							}}
						>
							<span
								css={{
									display: 'block',
									height: '100%',
									width: `${(used?.fraction ?? 0) * 100}%`,
									minWidth: used && used.fraction > 0 ? 2 : 0,
									borderRadius: radius.full,
									background: full ? colors.danger : colors.primary,
								}}
							/>
						</span>
						{status.active ? (
							<p css={mutedCss}>
								New files go to your connected bucket.
								{plan.data?.packs && !plan.data.canceling
									? ' Extra storage will keep renewing until you cancel it.'
									: ''}
							</p>
						) : used?.status ? (
							<p
								role="status"
								css={{
									...mutedCss,
									color: full ? colors.danger : colors.warningText,
								}}
							>
								{full
									? 'Storage is full. You can still open and download files.'
									: 'Storage is almost full.'}
							</p>
						) : null}
						{!updated &&
							!plan.isFetching &&
							!plan.isError &&
							!plan.data?.packs &&
							(storageReturn === 'cancelled' ? (
								<p role="status" css={mutedCss}>
									Checkout canceled. Your storage hasn’t changed.
								</p>
							) : checkoutReturn ? (
								<p role="status" css={mutedCss}>
									Payment hasn’t been confirmed yet.{' '}
									<Button
										type="button"
										size="xs"
										variant="ghost"
										onClick={() => void plan.refetch()}
									>
										Check payment
									</Button>
								</p>
							) : null)}
						{updated && (
							<p role="status" css={{ margin: 0 }}>
								Storage updated.
							</p>
						)}
					</section>
					{plan.data && (
						<StoragePlan
							key={JSON.stringify([plan.data, !!status.active])}
							orgSlug={orgSlug}
							plan={plan.data}
							usedBytes={usage.data?.usedBytes ?? null}
							external={!!status.active}
							busy={planBusy || busy || cleanupPending}
							onBusy={(value) => {
								if (value) setUpdated(false)
								setAction(value ? 'plan' : null)
							}}
							onCheckout={() => {
								paymentRefreshed.current = false
								setCheckUntil(Date.now() + 90_000)
							}}
							onCheckPayment={async () => {
								const fresh = await plan.refetch()
								return !fresh.error && !!fresh.data?.paid
							}}
							onChanged={async () => {
								await Promise.all([
									usage.refetch(),
									plan.refetch(),
									refreshFiles(),
								])
								setUpdated(true)
							}}
						/>
					)}
					{plan.isError && (
						<p role="alert" css={mutedCss}>
							Storage pricing is unavailable.{' '}
							<Button
								type="button"
								size="xs"
								variant="ghost"
								onClick={() => void plan.refetch()}
							>
								Try again
							</Button>
						</p>
					)}
					<section css={sectionCss}>
						<div css={inlineCss('sm', 'center', 'between')}>
							<h3 css={sectionTitleCss}>Free up space</h3>
							<Button
								variant="secondary"
								size="sm"
								href={`/@${orgSlug}/-/files?trash=1`}
								onClick={onClose}
							>
								Review trash
							</Button>
						</div>
						<p css={mutedCss}>
							Files in Trash and previous versions use space.
						</p>
						{status.automaticCleanup ? (
							<div css={inlineCss('sm', 'center', 'between')}>
								<span>30-day cleanup is on</span>
								<Button
									type="button"
									size="xs"
									variant="secondary"
									disabled={planBusy || cleanupPending}
									onClick={() => void changeCleanup(false)}
								>
									Turn off cleanup
								</Button>
							</div>
						) : reviewCleanup ? (
							<>
								<p css={{ margin: 0, lineHeight: 1.5 }}>
									After 30 days, Kody permanently deletes items in Trash and
									older versions for everyone in this workspace. Existing items
									get 30 days from today.
								</p>
								<p css={mutedCss}>
									Active files, earlier HTML versions and files in external
									storage are kept.
								</p>
								<div css={inlineCss('sm', 'center', 'end')}>
									<Button
										type="button"
										variant="secondary"
										size="sm"
										disabled={cleanupPending}
										onClick={() => setReviewCleanup(false)}
									>
										Cancel
									</Button>
									<Button
										type="button"
										variant="danger"
										size="sm"
										pending={cleanupPending}
										disabled={planBusy || cleanupPending}
										onClick={() => void changeCleanup(true)}
									>
										Turn on 30-day cleanup
									</Button>
								</div>
							</>
						) : (
							<div>
								<Button
									type="button"
									variant="secondary"
									size="xs"
									disabled={planBusy}
									onClick={() => setReviewCleanup(true)}
								>
									Set up automatic cleanup
								</Button>
							</div>
						)}
					</section>
					<details
						css={{
							borderTop: `1px solid ${colors.borderSubtle}`,
							paddingTop: spacing.md,
						}}
						onToggle={(e) => setAdvanced(e.currentTarget.open)}
					>
						<summary
							css={{
								cursor: 'pointer',
								fontWeight: typography.fontWeight.medium,
							}}
						>
							Advanced
						</summary>
						{advanced && (
							<form
								css={{ ...stackCss('md'), marginTop: spacing.md }}
								onSubmit={async (event) => {
									event.preventDefault()
									setBusy(true)
									setError('')
									try {
										await queryClient.cancelQueries({
											queryKey: storageQueryKey,
										})
										setStatus(
											await setFileStorage({
												data: {
													orgSlug,
													configuration: {
														id: operation.current,
														endpoint,
														bucket,
														region,
														credentialName,
													},
												},
											}),
										)
										operation.current = crypto.randomUUID()
										setReconnecting(false)
										await Promise.all([refreshFiles(), usage.refetch()])
									} catch (e) {
										setError(
											e instanceof Error
												? e.message
												: 'Could not connect storage.',
										)
									} finally {
										setBusy(false)
									}
								}}
							>
								<section
									aria-labelledby="file-storage-bucket-title"
									css={stackCss('sm')}
								>
									<div css={inlineCss('sm', 'center')}>
										<h3 id="file-storage-bucket-title" css={sectionTitleCss}>
											Connect your own storage
										</h3>
										{status.active && <Badge tone="accent">Connected</Badge>}
									</div>
									{status.active ? (
										<div
											css={{
												display: 'grid',
												gridTemplateColumns: 'minmax(0, 1fr) auto',
												alignItems: 'center',
												gap: spacing.sm,
											}}
										>
											<span css={{ overflowWrap: 'anywhere', minWidth: 0 }}>
												{status.active.bucket} ·{' '}
												{new URL(status.active.endpoint).hostname}
											</span>
											<Button
												variant="secondary"
												size="sm"
												type="button"
												disabled={busy}
												onClick={async () => {
													setBusy(true)
													setError('')
													try {
														await queryClient.cancelQueries({
															queryKey: storageQueryKey,
														})
														setStatus(
															await setFileStorage({
																data: { orgSlug, configuration: null },
															}),
														)
														await Promise.all([refreshFiles(), usage.refetch()])
													} catch (e) {
														setError(
															e instanceof Error
																? e.message
																: 'Could not change storage.',
														)
													} finally {
														setBusy(false)
													}
												}}
											>
												Use included storage
											</Button>
										</div>
									) : (
										<p css={mutedCss}>
											Connect Cloudflare R2, Amazon S3, Backblaze B2, or
											DigitalOcean Spaces for new files. Uploads are limited to
											16 MiB per file.
										</p>
									)}
									{status.active && (
										<p css={mutedCss}>
											Moving existing revisions from included storage is
											optional.
										</p>
									)}
								</section>
								{(migration ||
									(status.active &&
										status.includedStorage.revisionCount > 0)) && (
									<section
										aria-labelledby="file-storage-migration-title"
										css={sectionCss}
									>
										<h3 id="file-storage-migration-title" css={sectionTitleCss}>
											Included storage migration
										</h3>
										<p css={{ margin: 0 }}>
											{status.includedStorage.revisionCount.toLocaleString()}{' '}
											{status.includedStorage.revisionCount === 1
												? 'revision'
												: 'revisions'}{' '}
											in included storage
											{' · '}
											{formatStorageSize(status.includedStorage.bytes)}
										</p>
										<div role="status" css={stackCss('xs')}>
											{migration?.state === 'running' && (
												<>
													<p css={{ margin: 0 }}>
														{migration.migratedRevisions.toLocaleString()} of{' '}
														{migration.totalRevisions.toLocaleString()}{' '}
														revisions moved
														{' · '}
														{formatStorageSize(migration.migratedBytes)} of{' '}
														{formatStorageSize(migration.totalBytes)}
													</p>
													<p css={mutedCss}>
														{migration.remainingRevisions === 0
															? 'Finishing included storage cleanup.'
															: 'Migration runs in the background. You can close this window.'}
													</p>
													{storage.isRefetchError && (
														<p css={mutedCss}>
															Progress is temporarily unavailable. Checking
															again shortly.
														</p>
													)}
												</>
											)}
											{migration?.state === 'completed' && (
												<p css={{ margin: 0 }}>Migration complete.</p>
											)}
											{migration?.lastError && (
												<p css={{ margin: 0, color: colors.danger }}>
													{migration.lastError}
												</p>
											)}
										</div>
										{migration?.state === 'failed' &&
											migration.failedRevisions > 0 && (
												<details>
													<summary css={{ cursor: 'pointer' }}>
														{migration.failedRevisions.toLocaleString()}{' '}
														revisions could not be moved
													</summary>
													<ul
														css={{
															margin: `${spacing.sm} 0 0`,
															paddingInlineStart: spacing.lg,
															overflowWrap: 'anywhere',
														}}
													>
														{migration.failures.map((failure) => (
															<li
																key={`${failure.fileId}:${failure.revisionId}`}
															>
																Revision {failure.revisionId}: {failure.error}
															</li>
														))}
													</ul>
												</details>
											)}
										{status.active &&
											migration?.state !== 'running' &&
											(status.includedStorage.revisionCount > 0 ||
												migration?.state === 'failed') && (
												<div>
													<Button
														variant="secondary"
														size="sm"
														type="button"
														disabled={busy}
														onClick={startMigration}
													>
														{migration?.state === 'failed'
															? 'Retry migration'
															: 'Migrate existing files'}
													</Button>
												</div>
											)}
									</section>
								)}
								<section
									aria-label={
										status.active
											? 'Connect a different bucket'
											: 'Connect a bucket'
									}
									css={[
										sectionCss,
										{ gap: spacing.md },
										!status.active && { borderTop: 0, paddingTop: 0 },
									]}
								>
									{status.active && (
										<h3 css={sectionTitleCss}>Connect a different bucket</h3>
									)}
									<div css={inlineCss('sm', 'center')}>
										<span css={mutedCss}>
											Copy a setup prompt for your agent
										</span>
										{(
											Object.keys(bucketSetupPrompts) as Array<
												keyof typeof bucketSetupPrompts
											>
										).map((provider) => (
											<Button
												variant="secondary"
												size="xs"
												key={provider}
												type="button"
												onClick={() => void copySetup(provider)}
											>
												Copy {provider.split(' ').at(-1)} setup prompt
											</Button>
										))}
									</div>
									{copyStatus && (
										<p role="status" css={mutedCss}>
											{copyStatus}
										</p>
									)}
									{status.providers.length > 0 && (
										<div css={inlineCss('sm', 'center')}>
											{status.providers.map((provider) => (
												<Button
													variant="secondary"
													size="xs"
													type="button"
													key={provider.id}
													onClick={() => {
														operation.current = provider.id
														setReconnecting(true)
														setEndpoint(provider.endpoint)
														setBucket(provider.bucket)
														setRegion(provider.region)
														setCredentialName(provider.credentialName)
													}}
												>
													Reconnect {provider.bucket}
												</Button>
											))}
											{reconnecting && (
												<Button
													variant="secondary"
													size="xs"
													type="button"
													onClick={() => {
														operation.current = crypto.randomUUID()
														setReconnecting(false)
														setEndpoint('')
														setBucket('')
														setCredentialName('')
													}}
												>
													New connection
												</Button>
											)}
										</div>
									)}
									<Field label="S3 API endpoint">
										<Input
											required
											type="url"
											placeholder="https://account-id.r2.cloudflarestorage.com"
											value={endpoint}
											onChange={(e) => setEndpoint(e.target.value)}
										/>
									</Field>
									<div
										css={{
											display: 'grid',
											gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)',
											gap: spacing.sm,
										}}
									>
										<Field label="Bucket">
											<Input
												required
												value={bucket}
												onChange={(e) => setBucket(e.target.value)}
											/>
										</Field>
										<Field label="Region">
											<Input
												required
												value={region}
												onChange={(e) => setRegion(e.target.value)}
											/>
										</Field>
									</div>
									<Field
										label="Workspace credential"
										description={
											<>
												A dedicated credential with JSON accessKeyId and
												secretAccessKey, approved for this endpoint.{' '}
												<TextLink
													href={`/@${orgSlug}/-/credentials/new?kind=secret`}
													target="_blank"
													rel="noreferrer"
												>
													Create credential
												</TextLink>
												{(credentials.isError ||
													credentials.data?.length === 0) && (
													<>
														{' · '}
														<Button
															variant="ghost"
															size="xs"
															type="button"
															onClick={() => void credentials.refetch()}
														>
															{credentials.isError
																? 'Retry loading credentials'
																: 'Refresh credentials'}
														</Button>
													</>
												)}
											</>
										}
									>
										<Select
											required
											value={credentialName}
											onChange={(e) => setCredentialName(e.target.value)}
										>
											<option value="">
												{credentials.data?.length === 0
													? 'No credentials yet'
													: 'Select a credential'}
											</option>
											{credentials.data?.map((name) => (
												<option key={name} value={name}>
													{name}
												</option>
											))}
										</Select>
									</Field>
									<div css={{ display: 'flex', justifyContent: 'flex-end' }}>
										<Button
											variant="primary"
											size="sm"
											type="submit"
											disabled={
												busy || !credentials.data?.includes(credentialName)
											}
										>
											{busy
												? 'Checking connection…'
												: reconnecting
													? 'Reconnect storage'
													: 'Connect storage'}
										</Button>
									</div>
								</section>
							</form>
						)}
					</details>
				</>
			)}
			{error && (
				<p role="alert" css={{ margin: 0, color: colors.danger }}>
					{error}
				</p>
			)}
		</div>
	)
}
