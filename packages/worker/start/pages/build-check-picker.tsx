/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { listBuildRefs } from '#start/server/builds'
import { buildRepositoriesQuery } from '../builds-query.ts'
import { Alert } from '../components/alert.tsx'
import { Button } from '../components/button.tsx'
import { Dialog, DialogActions } from '../components/dialog.tsx'
import { Combobox } from '../components/combobox.tsx'
import { renderIcon } from '../components/icon.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { buildRefLabel } from './build-pipeline.ts'
import { mono, muted, row, stack, useCheckBuild } from './build-ui.tsx'
import type { BuildScope } from './build-history.tsx'

export function CheckPicker({
	actorKey,
	input,
	close,
}: BuildScope & { close: () => void }) {
	const { orgSlug, ...filters } = input
	const { data, error, isPending, refetch } = useQuery(
		buildRepositoriesQuery(actorKey, orgSlug),
	)
	const [picked, setPicked] = useState(input.repo)
	// Never preselect an unrelated package from a filtered repository page.
	const repo =
		picked === undefined && data?.length === 1
			? data[0]!
			: picked && data?.includes(picked)
				? picked
				: ''
	const start = useCheckBuild(actorKey, orgSlug, filters)
	// The common path uses HEAD. Only enumerate remote refs on request.
	const [chooseRef, setChooseRef] = useState(false)
	const [selected, select] = useState<{ ref: string; commit: string }>()
	const refs = useQuery({
		meta: { actorKey },
		queryKey: ['build-refs', actorKey, orgSlug, repo],
		queryFn: ({ signal }) => listBuildRefs({ data: { orgSlug, repo }, signal }),
		enabled: !!repo && chooseRef,
		refetchOnWindowFocus: false,
		retry: false,
	})
	function reset() {
		start.reset()
		select(undefined)
	}
	const selection = refs.data?.find(
		(r) => r.ref === selected?.ref && r.commit === selected.commit,
	)
	return (
		<Dialog
			open
			title="Run checks"
			onClose={() => {
				if (!start.isPending) close()
			}}
			description={
				chooseRef
					? 'Check the selected commit without publishing it.'
					: 'Check the latest commit on the default branch without publishing it.'
			}
		>
			<div css={stack}>
				{isPending ? (
					<LoadingIndicator label="Loading repositories" />
				) : error ? (
					<Alert tone="error" role="alert">
						{error.message}{' '}
						<Button
							variant="secondary"
							size="xs"
							onClick={() => void refetch()}
						>
							Try again
						</Button>
					</Alert>
				) : !data?.length ? (
					<p>
						There are no unprotected packages to check. For protected
						repositories, open a merge request.
					</p>
				) : (
					<>
						{input.repo && !data.includes(input.repo) ? (
							<span css={muted}>
								{input.repo} is unavailable for manual checks.
							</span>
						) : null}
						<Combobox
							id="build-repository"
							label="Repository"
							placeholder="Find a repository"
							value={repo}
							disabled={start.isPending}
							onChange={(id) => {
								reset()
								setPicked(id)
							}}
							onSearchInput={() => {
								reset()
								setPicked('')
							}}
							options={data.map((id) => ({ id, label: id }))}
						/>
						{repo && chooseRef ? (
							refs.isPending ? (
								<LoadingIndicator label="Loading branches and tags" />
							) : refs.isError ? (
								<Alert role="alert" tone="error">
									Could not load branches or tags.{' '}
									<Button
										variant="secondary"
										size="xs"
										onClick={() => void refs.refetch()}
									>
										Try again
									</Button>
								</Alert>
							) : !refs.data.length ? (
								<div role="status">
									Push a branch or tag before starting a check.
								</div>
							) : (
								<Combobox
									id="build-ref"
									label="Branch or tag"
									placeholder="Find a branch, tag or commit"
									disabled={start.isPending}
									value={selection?.ref ?? ''}
									onChange={(id) => {
										start.reset()
										select(refs.data.find((r) => r.ref === id))
									}}
									onSearchInput={() => select(undefined)}
									options={refs.data.map(({ ref, commit }) => ({
										id: ref,
										label: buildRefLabel(ref),
										keywords: [ref, commit],
										description: commit.slice(0, 10),
									}))}
								/>
							)
						) : null}
						{repo ? (
							<div css={row}>
								<Button
									size="xs"
									variant="ghost"
									disabled={start.isPending}
									onClick={() => {
										reset()
										setChooseRef(!chooseRef)
									}}
								>
									{renderIcon('git-fork')}
									{chooseRef ? 'Use default branch' : 'Choose a branch or tag'}
								</Button>
								{chooseRef && selection ? (
									<span
										css={{ ...mono, marginLeft: 'auto' }}
										title={selection.commit}
									>
										{selection.commit.slice(0, 10)}
									</span>
								) : null}
							</div>
						) : null}
					</>
				)}
				{start.isError ? (
					<Alert role="alert" tone="error">
						{start.error.message}
					</Alert>
				) : null}
				<DialogActions>
					<Button
						variant="secondary"
						disabled={start.isPending}
						onClick={close}
					>
						Cancel
					</Button>
					<Button
						pending={start.isPending}
						pendingLabel="Starting"
						disabled={
							!repo ||
							(chooseRef && (!selection || refs.isFetching || refs.isError))
						}
						onClick={() =>
							start.mutate(
								{ repo, selection: chooseRef ? selection : undefined },
								{
									onError: () => {
										if (chooseRef) {
											select(undefined)
											void refs.refetch()
										}
									},
								},
							)
						}
					>
						Run checks
					</Button>
				</DialogActions>
			</div>
		</Dialog>
	)
}
