/** @jsxImportSource @emotion/react */
import { stackCss } from '../components/layout.tsx'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { Dialog } from '../components/dialog.tsx'
import { useRef, useState } from 'react'
import type { z } from 'zod'
import type { fileStorageStatusSchema } from '#universal/file-storage.ts'
import {
	readFileStorage,
	readFileStorageCredentials,
	setFileStorage,
} from '#start/server/file-storage'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { Input, Select } from '../components/input.tsx'
import { Button } from '../components/button.tsx'

const bucketSetupPrompts = {
	'Cloudflare R2':
		'Help me create a private Cloudflare R2 bucket for Kody Files. Show me how to create an Object Read & Write key scoped to that bucket and find its S3 API endpoint. Use region auto.',
	'Amazon S3':
		'Help me create a private Amazon S3 bucket for Kody Files. Show me how to create a dedicated access key with permission to read, write, and delete objects in that bucket and find its regional HTTPS S3 endpoint and region.',
} as const

export default function FileStorageSettings({
	orgSlug,
	onClose,
}: {
	orgSlug: string
	onClose: () => void
}) {
	const queryClient = useQueryClient()
	const router = useRouter()
	const [savedStatus, setStatus] = useState<z.infer<
		typeof fileStorageStatusSchema
	> | null>(null)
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
	const [copyStatus, setCopyStatus] = useState('')
	async function copySetup(provider: keyof typeof bucketSetupPrompts) {
		try {
			await navigator.clipboard.writeText(
				`${bucketSetupPrompts[provider]} Have me save the accessKeyId and secretAccessKey as JSON directly in Kody Credentials and approve the bucket endpoint host. Then walk me through entering the endpoint, bucket and region in Files → Storage settings and selecting that credential. Keep the key out of chat.`,
			)
			setCopyStatus(`${provider} setup prompt copied.`)
		} catch {
			setCopyStatus('Could not copy the setup prompt.')
		}
	}
	const operation = useRef<string>(crypto.randomUUID())
	const [reconnecting, setReconnecting] = useState(false)
	const storage = useQuery({
		queryKey: ['file-storage', orgSlug],
		queryFn: () => readFileStorage({ data: { orgSlug } }),
		retry: false,
		refetchOnWindowFocus: false,
	})
	const status = savedStatus ?? storage.data ?? null
	const error =
		actionError ||
		(storage.error && savedStatus === null
			? storage.error instanceof Error
				? storage.error.message
				: 'Could not load storage.'
			: '')
	const pending = !error && (!status || credentials.isPending)
	async function refreshFiles() {
		await queryClient.invalidateQueries({
			predicate: ({ queryKey: [resource, scope, loader] }) =>
				(resource === 'page' && loader === 'loadFilesPage') ||
				((resource === 'workspace-document' ||
					resource === 'workspace-embed') &&
					scope === orgSlug),
		})
		await router.invalidate()
	}

	return (
		<Dialog
			open
			aria-label="File storage"
			onClose={onClose}
			size="md"
			css={{ height: '40rem', scrollbarGutter: 'stable' }}
		>
			<form
				css={[
					stackCss('md'),
					pending && { minHeight: '100%', gridTemplateRows: 'auto 1fr' },
				]}
				onSubmit={async (event) => {
					event.preventDefault()
					setBusy(true)
					setError('')
					try {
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
						await refreshFiles()
					} catch (e) {
						setError(
							e instanceof Error ? e.message : 'Could not connect storage.',
						)
					} finally {
						setBusy(false)
					}
				}}
			>
				<div
					css={{
						display: 'flex',
						alignItems: 'center',
						justifyContent: 'space-between',
					}}
				>
					<h2 css={{ margin: 0 }}>File storage</h2>
					<Button
						variant="secondary"
						size="sm"
						type="button"
						aria-label="Close storage settings"
						onClick={onClose}
					>
						×
					</Button>
				</div>
				{pending ? <LoadingIndicator label="Opening storage settings" /> : null}
				{status && !pending && (
					<>
						{status.active && (
							<p css={{ margin: 0 }}>
								{status.active.bucket} ·{' '}
								{new URL(status.active.endpoint).hostname}
							</p>
						)}
						{status.active && (
							<p css={{ fontSize: 12, color: colors.textMuted }}>
								New revisions use this bucket. Older revisions stay in their
								original storage.
							</p>
						)}
						{status.active && (
							<Button
								variant="secondary"
								size="sm"
								type="button"
								disabled={busy}
								onClick={async () => {
									setBusy(true)
									setError('')
									try {
										setStatus(
											await setFileStorage({
												data: { orgSlug, configuration: null },
											}),
										)
										await refreshFiles()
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
						)}
						{status.providers.length > 0 && (
							<div
								css={{
									display: 'flex',
									gap: spacing.sm,
									flexWrap: 'wrap',
								}}
							>
								{status.providers.map((provider) => (
									<Button
										variant="secondary"
										size="sm"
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
										size="sm"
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
						<div
							css={{
								display: 'flex',
								flexWrap: 'wrap',
								gap: spacing.sm,
							}}
						>
							{(
								Object.keys(bucketSetupPrompts) as Array<
									keyof typeof bucketSetupPrompts
								>
							).map((provider) => (
								<Button
									variant="secondary"
									size="sm"
									key={provider}
									type="button"

									onClick={() => void copySetup(provider)}
								>
									Copy {provider === 'Cloudflare R2' ? 'R2' : 'S3'} setup prompt
								</Button>
							))}
						</div>
						{copyStatus && <p role="status">{copyStatus}</p>}
						<div css={stackCss('md')}>
							<label>
								R2 or S3 endpoint
								<Input
									required
									type="url"
									placeholder="https://account-id.r2.cloudflarestorage.com"
									value={endpoint}
									onChange={(e) => setEndpoint(e.target.value)}
								/>
							</label>
							<label>
								Bucket
								<Input
									required
									value={bucket}
									onChange={(e) => setBucket(e.target.value)}
								/>
							</label>
							<label>
								Region
								<Input
									required
									value={region}
									onChange={(e) => setRegion(e.target.value)}
								/>
							</label>
							<label>
								Workspace credential
								<Select
									required
									value={credentialName}
									onChange={(e) => setCredentialName(e.target.value)}
								>
									<option value="">Select a credential</option>
									{credentials.data?.map((name) => (
										<option key={name} value={name}>
											{name}
										</option>
									))}
								</Select>
							</label>
						</div>
						<p css={{ fontSize: 12, color: colors.textMuted }}>
							Use a dedicated credential with JSON accessKeyId and
							secretAccessKey, approved for this endpoint.{' '}
							<a
								href={`/@${orgSlug}/-/credentials/new?kind=secret`}
								target="_blank"
								rel="noreferrer"
							>
								Create credential
							</a>
						</p>
						{(credentials.isError || credentials.data?.length === 0) && (
							<Button
								variant="secondary"
								size="sm"
								type="button"
								onClick={() => void credentials.refetch()}
							>
								{credentials.isError
									? 'Retry loading credentials'
									: 'Refresh credentials'}
							</Button>
						)}
						<div
							css={{
								display: 'flex',
								justifyContent: 'flex-end',
								gap: spacing.sm,
							}}
						>
							<Button
								variant="secondary"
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
					</>
				)}
				{error && (
					<p role="alert" css={{ color: colors.danger }}>
						{error}
					</p>
				)}
			</form>
		</Dialog>
	)
}
