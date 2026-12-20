import { css } from '@tokenami/css'
import { WorkspaceEmptyFolder } from '../workspace-empty-folder.tsx'
import { Button } from '../../components/button.tsx'
import { WorkspaceFileStatus } from '../workspace-file-status.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { renderIcon } from '../../components/icon.tsx'
import { LoadingIndicator } from '../../components/loading-indicator.tsx'
import { useState } from 'react'
import { useExternalInstanceSync } from '../../lib/primitives.ts'
import { zipDirectory } from '#universal/zip-directory.ts'

type Entry = ReturnType<typeof zipDirectory>[number]
const size = (bytes: number) =>
	bytes < 1024
		? `${bytes} B`
		: bytes < 1024 ** 2
			? `${(bytes / 1024).toFixed(1)} KB`
			: `${(bytes / 1024 ** 2).toFixed(1)} MB`
export default function ZipFileViewer({
	src,
	download,
}: {
	src: string
	download: string
}) {
	const [entries, setEntries] = useState<Array<Entry> | null>(null)
	const [error, setError] = useState('')
	const [folder, setFolder] = useState('')
	useExternalInstanceSync(() => {
		const controller = new AbortController()
		void fetch(src, { signal: controller.signal })
			.then(async (response) => {
				if (!response.ok) throw new Error('Could not load this archive.')
				const files = zipDirectory(await response.arrayBuffer())
				if (!controller.signal.aborted) setEntries(files)
			})
			.catch((cause: unknown) => {
				if (!controller.signal.aborted)
					setError(
						cause instanceof Error
							? cause.message
							: 'Could not read this archive.',
					)
			})
		return () => controller.abort()
	}, [src])
	if (error)
		return (
			<WorkspaceFileStatus
				message={error}
				action={{ label: 'Download ZIP', href: download }}
			/>
		)
	if (!entries) return <LoadingIndicator label="Loading archive…" />
	const rows = new Map<
		string,
		{ name: string; folder: boolean; bytes: number }
	>()
	for (const entry of entries) {
		if (!entry.name.startsWith(folder)) continue
		const tail = entry.name.slice(folder.length)
		if (!tail) continue
		const slash = tail.indexOf('/')
		const directory = slash >= 0
		const name = directory ? tail.slice(0, slash + 1) : tail
		const key = (directory ? 'folder:' : 'file:') + name
		const existing = rows.get(key)
		if (existing) existing.bytes += entry.bytes
		else rows.set(key, { name, folder: directory, bytes: entry.bytes })
	}
	const parts = folder.split('/').filter(Boolean)
	return (
		<section
			aria-label="Archive contents"
			{...css({
				'--flex': 1,
				'--min-height': '0',
				'--overflow': 'auto',
				'--color': colors.text,
				'--background': colors.background,
				'--padding': `0 ${spacing.md} ${spacing.md}`,
			})}
		>
			<nav
				aria-label="Archive folders"
				{...css({
					'--display': 'flex',
					'--align-items': 'center',
					'--gap': spacing.sm,
					'--position': 'sticky',
					'--top': '0',
					'--z-index': 1,
					'--min-height': '44px',
					'--background': colors.background,
					'--border-bottom': `1px solid ${colors.border}`,
					'--margin-inline': `calc(-1 * ${spacing.md})`,
					'--padding-inline': spacing.md,
					'--overflow-x': 'auto',
				})}
			>
				<Button
					variant="secondary"
					size="xs"
					iconOnly
					aria-label="Up one level"
					disabled={!folder}
					onClick={() =>
						setFolder(
							parts.slice(0, -1).join('/') + (parts.length > 1 ? '/' : ''),
						)
					}
				>
					{renderIcon('chevron-up', { size: '14px' })}
				</Button>
				<Button
					variant="secondary"
					size="xs"
					aria-current={!folder ? 'page' : undefined}
					onClick={() => setFolder('')}
				>
					Archive
				</Button>
				{parts.map((part, index) => (
					<span
						key={index}
						{...css({
							'--display': 'inline-flex',
							'--align-items': 'center',
							'--gap': '2px',
							'--flex-shrink': 0,
						})}
					>
						<span aria-hidden {...css({ '--color': colors.textMuted })}>
							{renderIcon('chevron-right', { size: '12px' })}
						</span>
						<Button
							variant="secondary"
							size="xs"
							{...css({
								'--display': 'block',
								'--max-width': '180px',
								'--overflow': 'hidden',
								'--text-overflow': 'ellipsis',
							})}
							title={part}
							aria-current={index === parts.length - 1 ? 'page' : undefined}
							onClick={() =>
								setFolder(parts.slice(0, index + 1).join('/') + '/')
							}
						>
							{part}
						</Button>
					</span>
				))}
				<Button
					href={download}
					reloadDocument
					variant="secondary"
					size="xs"
					{...css({ '--margin-left': 'auto' })}
				>
					Download ZIP
				</Button>
			</nav>
			{rows.size ? (
				// oxlint-disable-next-line kody-custom/no-raw-table -- dense archive listing with full-row buttons.
				<table
					{...css({
						'--width': '100%',
						'--border-collapse': 'collapse',
						'--table-layout': 'fixed',
						'--font-size': '13px',
						'--text-align': 'left',
						'--{&_th,&_td}_padding': `0 ${spacing.sm}`,
						'--{&_th,&_td}_height': '38px',
						'--{&_th,&_td}_border-bottom': `1px solid ${colors.borderSubtle}`,
						'--{&_th}_color': colors.textMuted,
						'--{&_th}_font-size': '11px',
						'--{&_th}_font-weight': 500,
						'--{&_th}_height': '32px',
						'--{&_tbody_tr:hover}_background': colors.primarySoftest,
						'--{&_td:last-child}_color': colors.textMuted,
						'--{&_td:last-child}_font-variant-numeric': 'tabular-nums',
						'--{&_td:last-child}_font-size': '12px',
						'--{&_th:last-child,&_td:last-child}_text-align': 'right',
						'--{&_th:last-child,&_td:last-child}_width':
							'clamp(60px, 20%, 110px)',
						'--{&_button}_color': 'currentColor',
						'--{&_button}_cursor': 'pointer',
						'--{&_button}_background': 'none',
						'--{&_button}_border': '0',
						'--{&_button}_padding': 0,
						'--{&_button}_width': '100%',
						'--{&_button}_min-height': '38px',
						'--{&_button}_display': 'flex',
						'--{&_button}_align-items': 'center',
						'--{&_button}_gap': spacing.sm,
						'--{&_button}_text-align': 'left',
						'--{&_button:focus-visible}_outline': `2px solid ${colors.primary}`,
						'--{&_button:focus-visible}_outline-offset': '-2px',
						'--{&_button:focus-visible}_border-radius': '4px',
					})}
				>
					<thead>
						<tr>
							<th scope="col">Name</th>
							<th scope="col">Size</th>
						</tr>
					</thead>
					<tbody>
						{[...rows.values()]
							.sort(
								(a, b) =>
									Number(b.folder) - Number(a.folder) ||
									a.name.localeCompare(b.name),
							)
							.map((row) => (
								<tr key={(row.folder ? 'folder:' : 'file:') + row.name}>
									<td>
										{row.folder ? (
											// oxlint-disable-next-line kody-custom/prefer-shared-button -- folder row hit target
											<button
												onClick={() => setFolder(folder + row.name)}
												aria-label={`Open folder ${row.name.slice(0, -1)}`}
											>
												<span
													aria-hidden
													{...css({
														'--color': colors.textMuted,
														'--display': 'flex',
													})}
												>
													{renderIcon('folder', { size: '16px' })}
												</span>
												<span
													title={row.name.slice(0, -1)}
													{...css({
														'--overflow': 'hidden',
														'--text-overflow': 'ellipsis',
														'--white-space': 'nowrap',
													})}
												>
													{row.name.slice(0, -1)}
												</span>
												<span
													aria-hidden
													{...css({
														'--margin-left': 'auto',
														'--color': colors.textMuted,
													})}
												>
													{renderIcon('chevron-right', { size: '12px' })}
												</span>
											</button>
										) : (
											<span
												{...css({
													'--display': 'flex',
													'--align-items': 'center',
													'--gap': spacing.sm,
													'--min-width': '0',
												})}
											>
												<span
													aria-hidden
													{...css({
														'--color': colors.textMuted,
														'--display': 'flex',
														'--flex-shrink': 0,
													})}
												>
													{renderIcon('file', { size: '16px' })}
												</span>
												<span
													{...css({
														'--overflow': 'hidden',
														'--text-overflow': 'ellipsis',
														'--white-space': 'nowrap',
													})}
												>
													{row.name}
												</span>
											</span>
										)}
									</td>
									<td>{size(row.bytes)}</td>
								</tr>
							))}
					</tbody>
				</table>
			) : folder ? (
				<WorkspaceEmptyFolder />
			) : (
				<WorkspaceFileStatus message="This archive is empty." />
			)}
		</section>
	)
}
