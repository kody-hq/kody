import { css } from '@tokenami/css'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { useRouter, useRouteContext } from '@tanstack/react-router'
import { createPageQuery } from '../page-query.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	loadSkillHistory,
	restoreSkillVersion,
} from '#start/server/skill-history'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { SiteLink } from '../components/site-link.tsx'
import { SkillReadAcknowledgement } from '../components/skill-read-acknowledgement.tsx'
import { Select } from '../components/input.tsx'
import { Button } from '../components/button.tsx'
import { Checkbox } from '../components/choice-controls.tsx'

type History = Awaited<ReturnType<typeof loadSkillHistory>>

const historyQuery = createPageQuery('loadSkillHistory', loadSkillHistory, {
	staleTime: 0,
	gcTime: 0,
})

export function SkillHistory(props: {
	orgSlug: string
	skill: string
	onRestored: () => void
}) {
	const { actorKey } = useRouteContext({ from: '__root__' })
	return (
		<SkillHistoryView
			key={`${actorKey}:${props.orgSlug}:${props.skill}`}
			{...props}
		/>
	)
}

function SkillHistoryView({
	orgSlug,
	skill,
	onRestored,
}: {
	orgSlug: string
	skill: string
	onRestored: () => void
}) {
	const router = useRouter()
	const { actorKey } = useRouteContext({ from: '__root__' })
	const capture = useSubmitterScope()
	const restoreVersion = useServerFn(restoreSkillVersion)
	const [selection, setSelection] = useState<{
		commit?: string
		compare?: string
		path?: string
	}>({})
	const [mutationError, setError] = useState('')
	const [showChanges, setShowChanges] = useState(false)
	const [confirm, setConfirm] = useState(false)
	const [restoring, setRestoring] = useState(false)
	const [notice, setNotice] = useState<{
		message: string
		approvalUrl: string | null
	} | null>(null)
	const read = useQuery({
		...historyQuery(actorKey, { orgSlug, skill, ...selection }),
		placeholderData: keepPreviousData,
		retry: false,
	})
	const loading = read.isFetching || read.isPlaceholderData
	const result = read.isError ? undefined : read.data
	const restoreDisabled = loading || restoring || result?.publishPendingApproval
	const error =
		mutationError ||
		(read.error
			? 'Unable to load this skill version. You may no longer have access.'
			: '')
	function select(next: typeof selection) {
		setSelection(next)
		setConfirm(false)
		setNotice(null)
		setError('')
	}
	const versionLabel = (version: History['versions'][number]) =>
		`${version.commit.slice(0, 8)}${version.commit === result?.currentCommit ? ' (current)' : ''}${version.createdAt ? ` · ${new Date(version.createdAt).toLocaleString()}` : ''}${version.publishedBy ? ` · @${version.publishedBy}` : ''}`
	async function restore() {
		if (!result?.canRestore || restoreDisabled) return
		const isCurrent = capture()
		setRestoring(true)
		setError('')
		try {
			const restored = await restoreVersion({
				data: {
					orgSlug,
					skill,
					commit: result.commit,
					expectedCommit: result.currentCommit,
				},
			})
			if (!isCurrent()) return
			setNotice(restored)
			if (restored.ok) {
				await router.invalidate({ sync: true })
				onRestored()
			}
		} catch (error) {
			if (!isCurrent()) return
			setError(
				error instanceof Error ? error.message : 'Unable to restore skill.',
			)
		} finally {
			if (isCurrent()) {
				setRestoring(false)
				setConfirm(false)
			}
		}
	}
	return (
		<section
			aria-label="Skill history"
			aria-busy={loading || restoring}
			{...css({
				'--display': 'flex',
				'--flex-direction': 'column',
				'--min-height': '0',
				'--flex': 1,
				'--gap': spacing.md,
			})}
		>
			{error ? (
				<p role="alert">
					{error}{' '}
					{read.isError ? (
						<Button
							type="button"
							variant="secondary"
							size="xs"
							onClick={() => void read.refetch()}
						>
							Retry
						</Button>
					) : null}
				</p>
			) : null}
			{loading && !result ? (
				<LoadingIndicator label="Loading history…" />
			) : null}
			{notice ? (
				<p role="status">
					{notice.message}{' '}
					{notice.approvalUrl ? (
						<SiteLink href={notice.approvalUrl}>Review publish</SiteLink>
					) : null}
				</p>
			) : null}
			{result ? (
				<>
					<SkillReadAcknowledgement
						orgSlug={orgSlug}
						identity={`${skill}:${result.commit}:${result.path}`}
						receipt={result.content?.receipt ?? null}
					/>
					{showChanges && result.compare ? (
						<SkillReadAcknowledgement
							orgSlug={orgSlug}
							identity={`${skill}:${result.compare}:${result.path}`}
							receipt={result.previous?.receipt ?? null}
						/>
					) : null}

					<div
						{...css({
							'--display': 'flex',
							'--flex-wrap': 'wrap',
							'--align-items': 'center',
							'--gap': spacing.md,
						})}
					>
						<label>
							Version{' '}
							<Select
								size="sm"
								aria-label="Skill version"
								disabled={loading || restoring}
								value={result.commit}
								onChange={(event) => select({ commit: event.target.value })}
							>
								{result.versions.map((version) => (
									<option key={version.commit} value={version.commit}>
										{versionLabel(version)}
									</option>
								))}
							</Select>
						</label>
						<label>
							<Checkbox
								checked={showChanges}
								onChange={(event) => setShowChanges(event.target.checked)}
							/>{' '}
							Show changes
						</label>
						{showChanges ? (
							<label>
								Compare with{' '}
								<Select
									size="sm"
									aria-label="Compare skill version"
									disabled={loading || restoring}
									value={result.compare ?? ''}
									onChange={(event) =>
										select({
											...selection,
											commit: result.commit,
											compare: event.target.value,
											path: undefined,
										})
									}
								>
									<option value="" disabled>
										No earlier version
									</option>
									{result.versions
										.filter((version) => version.commit !== result.commit)
										.map((version) => (
											<option key={version.commit} value={version.commit}>
												{versionLabel(version)}
											</option>
										))}
								</Select>
							</label>
						) : null}
						{result.canRestore && result.commit !== result.currentCommit ? (
							<Button
								variant="secondary"
								size="xs"
								type="button"
								disabled={restoreDisabled}
								onClick={() => setConfirm(true)}
							>
								Restore this version
							</Button>
						) : null}
					</div>
					{result.canRestore && result.publishPendingApproval ? (
						<p>Restore unavailable: publish pending approval.</p>
					) : null}
					{confirm && result.canRestore && !result.publishPendingApproval ? (
						<div role="group" aria-label="Confirm skill restore">
							<p>
								Restore this skill and its supporting files from{' '}
								{result.commit.slice(0, 8)}? This publishes a new revision and
								leaves other skills unchanged.
							</p>
							<Button
								variant="secondary"
								size="xs"
								type="button"
								disabled={restoreDisabled}
								onClick={() => void restore()}
							>
								{restoring ? 'Restoring…' : 'Restore and publish'}
							</Button>{' '}
							<Button
								variant="secondary"
								size="xs"
								type="button"
								disabled={restoring}
								onClick={() => setConfirm(false)}
							>
								Cancel
							</Button>
						</div>
					) : null}
					<label>
						File{' '}
						<Select
							size="sm"
							aria-label="Skill history file"
							disabled={loading || restoring}
							value={result.path}
							onChange={(event) =>
								select({
									commit: result.commit,
									compare: result.compare ?? undefined,
									path: event.target.value,
								})
							}
						>
							{result.files.map((file) => (
								<option key={file.path} value={file.path}>
									{file.path}
									{showChanges && file.status !== 'unchanged'
										? ` (${file.status})`
										: ''}
								</option>
							))}
						</Select>
					</label>
					{!error ? (
						<div
							{...css({
								'--overflow': 'auto',
								'--min-height': '0',
								'--border': `1px solid ${colors.border}`,
								'--border-radius': '0.5rem',
								'--flex': 1,
							})}
						>
							{showChanges ? (
								result.diffUnavailable ? (
									<p {...css({ '--padding': spacing.md })}>
										These files have too many changes to compare here. Turn off
										Show changes to read each version.
									</p>
								) : result.binary ? (
									<p {...css({ '--padding': spacing.md })}>
										Binary file,{' '}
										{
											result.files.find((file) => file.path === result.path)
												?.status
										}
										.
									</p>
								) : (
									<pre
										aria-label="Skill file changes"
										{...css({
											'--margin': 0,
											'--padding': spacing.md,
											'--white-space': 'pre-wrap',
											'--overflow-wrap': 'anywhere',
											'--font-size': '0.8rem',
										})}
									>
										{result.changes.map((change, index) => (
											<span
												key={index}
												{...css({
													'--display': 'block',
													'--background': change.added
														? '#167a3430'
														: change.removed
															? '#c3282830'
															: 'transparent',
												})}
											>
												{change.value
													.split('\n')
													.map((line, lineIndex, lines) =>
														lineIndex === lines.length - 1 && !line ? null : (
															<span
																key={lineIndex}
																{...css({ '--display': 'block' })}
															>
																{change.added
																	? '+ '
																	: change.removed
																		? '- '
																		: '  '}
																{line}
															</span>
														),
													)}
											</span>
										))}
									</pre>
								)
							) : result.content?.text !== null && result.content ? (
								<pre
									aria-label="Historical skill file"
									{...css({
										'--margin': 0,
										'--padding': spacing.md,
										'--white-space': 'pre-wrap',
										'--overflow-wrap': 'anywhere',
										'--font-size': '0.8rem',
									})}
								>
									{result.content.text}
								</pre>
							) : result.content?.blob ? (
								<p {...css({ '--padding': spacing.md })}>
									<a
										href={`data:${result.content.mimeType};base64,${result.content.blob}`}
										download={result.path.split('/').at(-1)}
									>
										Download {result.path}
									</a>
								</p>
							) : (
								<p {...css({ '--padding': spacing.md })}>
									This file is absent in the selected version.
								</p>
							)}
						</div>
					) : null}
				</>
			) : null}
		</section>
	)
}
