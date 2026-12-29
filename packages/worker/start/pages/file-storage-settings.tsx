/** @jsxImportSource @emotion/react */
import { inlineCss, stackCss } from '../components/layout.tsx'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { filesAccessResources } from '../files-query.ts'
import { usePageInvalidation } from '../page-invalidation.ts'
import { Dialog } from '../components/dialog.tsx'
import { useRef, useState } from 'react'
import { useExternalInstanceSync } from '../lib/primitives.ts'
import type { z } from 'zod'
import type { fileStorageStatusSchema } from '#universal/file-storage.ts'
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import {
	readFileStorage,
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
import { renderIcon } from '../components/icon.tsx'
import {
	describeStorageUsage,
	formatStorageMebibytes,
} from './workspace-storage-controls.tsx'

const bucketSetupPrompts = {
	'Cloudflare R2':
		'Help me create a private Cloudflare R2 bucket for Kody Files. Show me how to create an Object Read & Write key scoped to that bucket and find its S3 API endpoint. Use region auto.',
	'Amazon S3':
		'Help me create a private Amazon S3 bucket for Kody Files. Show me how to create a dedicated access key with permission to read, write, and delete objects in that bucket and find its regional HTTPS S3 endpoint and region.',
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

function formatSize(bytes: number) {
	if (bytes < 1024) return `${bytes} B`
	const unit = bytes < 1024 * 1024 ? 'KiB' : 'MiB'
	return `${(bytes / (unit === 'KiB' ? 1024 : 1024 * 1024)).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${unit}`
}

export default function FileStorageSettings({
	orgSlug,
	onClose,
}: {
	orgSlug: string
	onClose: () => void
}) {
	const refreshFiles = usePageInvalidation(filesAccessResources)
	const queryClient = useQueryClient()
	const storageQueryKey = ['file-storage', orgSlug]
	const setStatus = (status: z.infer<typeof fileStorageStatusSchema>) =>
		queryClient.setQueryData(storageQueryKey, status)
	const [endpoint, setEndpoint] = useState(''),
		[bucket, setBucket] = useState(''),
		[region, setRegion] = useState('auto'),
		[credentialName, setCredentialName] = useState(''),
		[busy, setBusy] = useState(false),
		[actionError, setError] = useState('')
	const credentials = useQuery({
		queryKey: ['file-storage-credentials', orgSlug],
		queryFn: () => readFileStorageCredentials({ data: { orgSlug } }),
	})
	const usage = useQuery({
		queryKey: ['file-storage-settings-usage', orgSlug],
		queryFn: ({ signal }) =>
			readFilesStorageUsage({ data: { orgSlug }, signal }),
		retry: false,
		refetchOnWindowFocus: false,
		staleTime: 0,
	})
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
	const pending =
		!error && (!status || credentials.isPending || usage.isPending)
	const used = usage.data
		? describeStorageUsage({ usage: usage.data, writesEnabled: true })
		: null
	const full = Boolean(used?.blocked)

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
		<Dialog
			open
			aria-label="File storage"
			onClose={onClose}
			size="md"
			flush
			css={{
				height: '40rem',
				display: 'flex',
				flexDirection: 'column',
				overflow: 'hidden',
			}}
		>
			<header
				css={{
					display: 'flex',
					alignItems: 'center',
					gap: spacing.md,
					padding: `${spacing.md} ${spacing.lg}`,
					borderBottom: `1px solid ${colors.border}`,
					flexShrink: 0,
				}}
			>
				<h2 css={{ margin: 0, flex: 1, fontSize: typography.fontSize.lg }}>
					File storage
				</h2>
				<Button
					variant="ghost"
					size="sm"
					iconOnly
					type="button"
					aria-label="Close storage settings"
					onClick={onClose}
				>
					{renderIcon('close', { size: '16px' })}
				</Button>
			</header>
			<form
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
				onSubmit={async (event) => {
					event.preventDefault()
					setBusy(true)
					setError('')
					try {
						await queryClient.cancelQueries({ queryKey: storageQueryKey })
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
							e instanceof Error ? e.message : 'Could not connect storage.',
						)
					} finally {
						setBusy(false)
					}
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
									Included storage
								</h3>
								<span css={mutedCss}>
									{usage.data && usage.data.usedBytes !== null
										? `${formatStorageMebibytes(usage.data.usedBytes)} MiB of ${formatStorageMebibytes(usage.data.includedBytes)} MiB used`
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
									New revisions use your bucket and do not count toward included
									storage.
								</p>
							) : full ? (
								<p role="status" css={{ ...mutedCss, color: colors.danger }}>
									Included storage is full, so new files and uploads are
									refused. Connect your own bucket below to keep adding files.
								</p>
							) : (
								<p css={mutedCss}>
									Files are kept in storage included with this workspace.
								</p>
							)}
						</section>
						<section
							aria-labelledby="file-storage-bucket-title"
							css={sectionCss}
						>
							<div css={inlineCss('sm', 'center')}>
								<h3 id="file-storage-bucket-title" css={sectionTitleCss}>
									Your own bucket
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
									Keep file contents in a Cloudflare R2 or Amazon S3 bucket you
									control. New revisions are written there.
								</p>
							)}
							{status.active && (
								<p css={mutedCss}>
									Moving existing revisions from included storage is optional.
								</p>
							)}
						</section>
						{(migration ||
							(status.active && status.includedStorage.revisionCount > 0)) && (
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
									{formatSize(status.includedStorage.bytes)}
								</p>
								<div role="status" css={stackCss('xs')}>
									{migration?.state === 'running' && (
										<>
											<p css={{ margin: 0 }}>
												{migration.migratedRevisions.toLocaleString()} of{' '}
												{migration.totalRevisions.toLocaleString()} revisions
												moved
												{' · '}
												{formatSize(migration.migratedBytes)} of{' '}
												{formatSize(migration.totalBytes)}
											</p>
											<p css={mutedCss}>
												{migration.remainingRevisions === 0
													? 'Finishing included storage cleanup.'
													: 'Migration runs in the background. You can close this window.'}
											</p>
											{storage.isRefetchError && (
												<p css={mutedCss}>
													Progress is temporarily unavailable. Checking again
													shortly.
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
												{migration.failedRevisions.toLocaleString()} revisions
												could not be moved
											</summary>
											<ul
												css={{
													margin: `${spacing.sm} 0 0`,
													paddingInlineStart: spacing.lg,
													overflowWrap: 'anywhere',
												}}
											>
												{migration.failures.map((failure) => (
													<li key={`${failure.fileId}:${failure.revisionId}`}>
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
								<span css={mutedCss}>Need a bucket? Ask your agent:</span>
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
										Copy {provider === 'Cloudflare R2' ? 'R2' : 'S3'} setup
										prompt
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
							<Field label="R2 or S3 endpoint">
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
									disabled={busy || !credentials.data?.includes(credentialName)}
								>
									{busy
										? 'Checking connection…'
										: reconnecting
											? 'Reconnect storage'
											: 'Connect storage'}
								</Button>
							</div>
						</section>
					</>
				)}
				{error && (
					<p role="alert" css={{ margin: 0, color: colors.danger }}>
						{error}
					</p>
				)}
			</form>
		</Dialog>
	)
}
