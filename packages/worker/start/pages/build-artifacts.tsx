/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { downloadBlob } from '#client/download-blob.ts'
import { listBuildArtifacts } from '#start/server/builds'
import { routes } from '#universal/routes.ts'
import { spacing } from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { Input } from '../components/input.tsx'
import { TextLink } from '../components/text-link.tsx'
import { hairline, mono, muted, row } from './build-ui.tsx'

const pageSize = 30

export function artifactLabel(kind: string, name: string | null) {
	const label = kind.replaceAll('-', ' ').replace(/^./, (c) => c.toUpperCase())
	if (!name) return label
	return label + ' · ' + (name === '.' ? 'Root export' : name)
}
type Props = {
	actorKey?: string | null
	orgSlug: string
	id: string
	repo: string
	commit: string
}

export function BuildArtifacts({ actorKey, orgSlug, id, repo, commit }: Props) {
	const [open, setOpen] = useState(false)
	const [query, setQuery] = useState('')
	const [limit, setLimit] = useState(pageSize)
	const { data, error, refetch, isFetching } = useQuery({
		queryKey: ['build-artifacts', actorKey, orgSlug, id],
		meta: { actorKey },
		queryFn: ({ signal }) =>
			listBuildArtifacts({ data: { orgSlug, id }, signal }),
		enabled: open,
		retry: false,
	})
	const needle = query.trim().toLowerCase()
	const items = needle
		? data?.filter((a) =>
				[
					a.artifactName,
					a.artifactKind,
					artifactLabel(a.artifactKind, a.artifactName),
					a.entryPoint,
					a.bundleSha256,
					a.builtIn,
					a.builtContextName,
				].some((v) => v?.toLowerCase().includes(needle)),
			)
		: data
	const toolbar = { ...row, borderTop: hairline, padding: spacing.sm }
	return (
		<details onToggle={(event) => setOpen(event.currentTarget.open)}>
			<summary>Artifacts{data?.length ? ' · ' + data.length : ''}</summary>
			{!open ? null : error ? (
				<div role="alert" css={toolbar}>
					Could not load artifacts.
					<Button
						size="xs"
						variant="secondary"
						onClick={() => void refetch()}
						pending={isFetching}
					>
						Try again
					</Button>
				</div>
			) : !data ? (
				<div role="status" css={toolbar}>
					Loading artifacts…
				</div>
			) : !data.length ? (
				<div css={toolbar}>No artifacts retained for this commit.</div>
			) : (
				<>
					<div css={toolbar}>
						{data.length > 6 ? (
							<Input
								type="search"
								aria-label="Filter artifacts"
								placeholder="Name, file, builder or hash"
								size="sm"
								value={query}
								onChange={(event) => {
									setQuery(event.currentTarget.value)
									setLimit(pageSize)
								}}
								css={{ flex: '1 1 190px', minWidth: 0 }}
							/>
						) : null}
						<Button
							variant="secondary"
							size="xs"
							css={{ marginLeft: 'auto' }}
							onClick={() =>
								downloadBlob(
									new Blob(
										[
											JSON.stringify(
												{
													workspace: orgSlug,
													repo,
													commit,
													workflowId: id,
													artifacts: data,
												},
												null,
												2,
											) + '\n',
										],
										{ type: 'application/json' },
									),
									id + '-artifacts.json',
								)
							}
						>
							Download manifest
						</Button>
					</div>
					{items?.slice(0, limit).map((artifact) => {
						const path = artifact.entryPoint.replace(/^\.?\//, '')
						const safe =
							path &&
							!path
								.split('/')
								.some((part) => !part || part === '..' || part === '.')
						const label = artifactLabel(
							artifact.artifactKind,
							artifact.artifactName,
						)
						const sha = artifact.bundleSha256
						return (
							<div
								key={JSON.stringify([
									artifact.artifactKind,
									artifact.artifactName,
									path,
								])}
								css={toolbar}
							>
								<strong>{label}</strong>
								{safe ? (
									<TextLink
										css={{ ...mono, marginRight: 'auto' }}
										preload={false}
										href={routes.communityPackageTree.href({
											username: orgSlug,
											kodyId: repo,
											ref: commit,
											relativePath: path,
										})}
									>
										{path}
									</TextLink>
								) : (
									<span css={mono}>{artifact.entryPoint}</span>
								)}
								{artifact.builtIn ? (
									<span css={muted}>
										{artifact.builtContextName ??
											(artifact.builtIn === 'cloud'
												? 'Kody cloud'
												: artifact.builtIn === 'cli'
													? 'Publisher’s machine'
													: artifact.builtIn)}
									</span>
								) : null}
								{sha ? (
									<span css={{ ...row, ...mono, gap: spacing.xs }} title={sha}>
										SHA-256 {sha.slice(0, 12)}
										<CopyTextButton
											value={sha}
											iconOnly
											variant="chip"
											ariaLabel={'Copy SHA-256 for ' + label + ' in ' + path}
											title="Copy SHA-256"
										/>
									</span>
								) : null}
							</div>
						)
					})}
					{!items?.length ? (
						<div css={toolbar}>No matching artifacts.</div>
					) : items.length > limit ? (
						<div css={toolbar}>
							<span css={muted}>
								{limit} of {items.length}
							</span>
							<Button
								size="xs"
								variant="secondary"
								onClick={() => setLimit(limit + pageSize)}
							>
								Show more
							</Button>
						</div>
					) : null}
				</>
			)}
		</details>
	)
}
