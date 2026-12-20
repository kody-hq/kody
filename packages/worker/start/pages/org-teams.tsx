import { css, type TokenamiProperties } from '@tokenami/css'
import { SelectCombobox } from '../components/select-combobox.tsx'
import { createPageQuery } from '../page-query.ts'
import { loadOrgTeamMemberOptions } from '#start/server/org-management'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { OrgTeamInviteLinks } from './org-teams-invite-links.tsx'
import {
	ListWindowMore,
	ListWindowToolbar,
	useListWindow,
} from './org-list-window.tsx'
import {
	createOrganizationTeam,
	addOrganizationTeamMember,
	removeOrganizationTeamMember,
} from '#start/server/org-mutations'
import type { OrgTeamsLoaderData } from '#universal/loader-data.ts'
import { orgIdentity } from '#universal/org-pages.ts'
import { routes } from '#universal/routes.ts'
import { spacing } from '#universal/styles/tokens.ts'

import { useQuery, type QueryKey } from '@tanstack/react-query'
import { useState } from 'react'
import { renderIcon } from '../components/icon.tsx'
import { UserAvatar } from '../components/user-avatar.tsx'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	AccountManagementMessage,
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
	accountActionsCss,
} from './account-management-components.tsx'
import { useOrgPeopleMutation } from './org-people-mutation.ts'
import { Input } from '../components/input.tsx'

function memberLabel(member: {
	displayName: string | null
	username: string | null
	userId: string
}) {
	return (
		member.displayName?.trim() ||
		(member.username ? `@${member.username}` : member.userId)
	)
}
const memberOptionsQuery = createPageQuery(
	'loadOrgTeamMemberOptions',
	loadOrgTeamMemberOptions,
)

export function OrgTeamsPage(props: {
	data: OrgTeamsLoaderData
	queryKey: QueryKey
}) {
	return <OrgTeamsContent key={JSON.stringify(props.queryKey)} {...props} />
}
function OrgTeamsContent({
	data,
	queryKey,
}: {
	data: OrgTeamsLoaderData
	queryKey: QueryKey
}) {
	const teams = useListWindow(data.teams, (team) =>
		[team.name, team.slug, team.description].join(' '),
	)
	const createMutation = useOrgPeopleMutation(queryKey, createOrganizationTeam)
	const addMutation = useOrgPeopleMutation(queryKey, addOrganizationTeamMember)
	const removeMutation = useOrgPeopleMutation(
		queryKey,
		removeOrganizationTeamMember,
	)
	const pending =
		createMutation.isPending ||
		addMutation.isPending ||
		removeMutation.isPending
	const capture = useSubmitterScope()
	const [message, setMessage] = useState<{
		text: string
		tone: 'info' | 'error'
	} | null>(null)
	const [createSlug, setCreateSlug] = useState(''),
		[createName, setCreateName] = useState(''),
		[createDescription, setCreateDescription] = useState('')
	const { actorKey } = useMatchedPageScope()
	const [openMemberPicker, setOpenMemberPicker] = useState<string | null>(null)
	const memberOptions = useQuery({
		...memberOptionsQuery(actorKey, { slug: data.org.slug }),
		enabled: data.canManage && openMemberPicker !== null,
	})
	const [addByTeam, setAddByTeam] = useState<Record<string, string>>({})
	const [confirmed, setConfirmed] = useState<string | null>(null)
	const args = { orgSlug: data.org.slug }
	async function post<T>(
		perform: () => Promise<T>,
		success: string,
		done?: (result: T) => void,
	) {
		const active = capture()
		setMessage(null)
		try {
			const result = await perform()
			if (!active()) return
			done?.(result)
			setMessage({ text: success, tone: 'info' })
		} catch (error) {
			if (active())
				setMessage({
					text:
						error instanceof Error ? error.message : 'Unable to save changes.',
					tone: 'error',
				})
		}
	}

	return (
		<AccountManagementShell
			layout="list"
			currentHref={routes.orgTeams.href(args)}
		>
			<AccountPageHeader
				entity="teams"
				title="Teams"
				description="Groups inside this organization for package grants and shared work."
				currentHref={routes.orgTeams.href(args)}
			/>
			{message ? (
				<AccountManagementMessage tone={message.tone}>
					{message.text}
				</AccountManagementMessage>
			) : null}
			<AccountManagementPanel title="Teams" ariaLabel="Organization teams">
				{data.teams.length === 0 ? (
					<p className={mutedCopyClass} data-testid="org-teams-empty">
						No teams yet.
					</p>
				) : (
					<>
						<ListWindowToolbar
							window={teams}
							label="Search teams"
							noun="teams"
						/>
						<ul {...css(listCss)} data-testid="org-teams">
							{teams.shown.map((team) => (
								<li
									key={team.id}
									data-testid="org-team"
									className={teamCardClass}
								>
									<div className={teamHeaderClass}>
										<span className={rowTextClass}>
											<span className={rowNameClass} title={team.name}>
												{team.name}
											</span>
											<span className={rowDetailClass}>
												@{team.slug}
												{team.description?.trim()
													? ` · ${team.description.trim()}`
													: ''}
												{` · ${team.memberCount} member${team.memberCount === 1 ? '' : 's'}`}
											</span>
										</span>
									</div>
									{team.members.length > 0 ? (
										<ul className={memberListClass}>
											{team.members.map((member) => {
												const key = `${team.id}:${member.userId}`
												const identity = orgIdentity(
													{
														slug: member.username ?? member.userId,
														displayName: member.displayName,
														personal: false,
														avatarUrl: member.avatarUrl,
													},
													{ displayName: '', avatarUrl: null },
												)
												return (
													<li key={member.userId} {...css(rowItemCss)}>
														<div className={rowClass}>
															<UserAvatar
																displayName={identity.avatarName}
																avatarUrl={member.avatarUrl}
																size={36}
																variant="well"
															/>
															<span className={rowTextClass}>
																<span className={rowNameClass}>
																	{memberLabel(member)}
																</span>
																{member.username ? (
																	<span className={rowDetailClass}>
																		@{member.username}
																	</span>
																) : null}
															</span>
															{data.canRemoveMembers ? (
																<Button
																	type="button"
																	disabled={pending}
																	variant="danger"
																	onBlur={() => setConfirmed(null)}
																	onClick={() => {
																		if (confirmed !== key) {
																			setConfirmed(key)
																			return
																		}
																		setConfirmed(null)
																		post(
																			() =>
																				removeMutation.mutateAsync({
																					...args,
																					teamId: team.id,
																					userId: member.userId,
																				}),
																			'Member removed from the team.',
																		)
																	}}
																>
																	{renderIcon('user-cross', {
																		size: '1.05rem',
																	})}
																	{confirmed === key
																		? 'Confirm remove'
																		: 'Remove'}
																</Button>
															) : null}
														</div>
													</li>
												)
											})}
										</ul>
									) : (
										<p className={mutedCopyClass}>No members on this team.</p>
									)}
									{data.canManage ? (
										<div className={addRowClass}>
											<SelectCombobox
												id={`team-member-${team.id}`}
												label={`Add member to ${team.name}`}
												hideLabel
												placeholder="Add a member…"
												value={addByTeam[team.id] ?? ''}
												onOpenChange={(open) =>
													setOpenMemberPicker((current) =>
														open
															? team.id
															: current === team.id
																? null
																: current,
													)
												}
												onChange={(value) =>
													setAddByTeam((current) => ({
														...current,
														[team.id]: value,
													}))
												}
												optionsStatus={
													memberOptions.isError
														? 'Members could not load.'
														: memberOptions.isFetching && !memberOptions.data
															? 'Loading members…'
															: undefined
												}
												options={(memberOptions.data ?? [])
													.filter(
														(member) =>
															!team.members.some(
																(item) => item.userId === member.userId,
															),
													)
													.map((member) => ({
														id: member.userId,
														label: memberLabel(member),
													}))}
											/>
											<Button
												type="button"
												disabled={!addByTeam[team.id] || pending}
												variant="primary"
												onClick={() =>
													post(
														() =>
															addMutation.mutateAsync({
																...args,
																teamId: team.id,
																userId: addByTeam[team.id] ?? '',
															}),
														'Member added to the team.',
														() =>
															setAddByTeam((current) => ({
																...current,
																[team.id]: '',
															})),
													)
												}
											>
												{renderIcon('plus', { size: '1.05rem' })}Add
											</Button>
										</div>
									) : null}
									{data.canCreateInviteLinks ? (
										<OrgTeamInviteLinks
											team={team}
											orgSlug={data.org.slug}
											onMessage={(text, tone) => setMessage({ text, tone })}
										/>
									) : null}
								</li>
							))}
						</ul>
						<ListWindowMore window={teams} />
					</>
				)}
			</AccountManagementPanel>
			{data.canManage ? (
				<AccountManagementPanel title="Create team">
					<form
						data-testid="org-team-create-form"
						{...css(formCss)}
						onSubmit={(event) => {
							event.preventDefault()
							post(
								() =>
									createMutation.mutateAsync({
										...args,
										slug: createSlug,
										name: createName,
										description: createDescription,
									}),
								'Team created.',
								() => {
									setCreateSlug('')
									setCreateName('')
									setCreateDescription('')
								},
							)
						}}
					>
						<Field
							label="Handle"
							description="Unique inside this organization. Lowercase letters, numbers, and hyphens."
						>
							<Input
								value={createSlug}
								required
								autoComplete="off"
								onChange={(event) => setCreateSlug(event.currentTarget.value)}
							/>
						</Field>
						<Field label="Name">
							<Input
								value={createName}
								autoComplete="off"
								onChange={(event) => setCreateName(event.currentTarget.value)}
							/>
						</Field>
						<Field label="Description">
							<Input
								value={createDescription}
								autoComplete="off"
								onChange={(event) =>
									setCreateDescription(event.currentTarget.value)
								}
							/>
						</Field>
						<div {...css(accountActionsCss)}>
							<Button
								type="submit"
								disabled={pending || createSlug.trim().length === 0}
								variant="primary"
							>
								{renderIcon('plus', { size: '1.05rem' })}
								{createMutation.isPending ? 'Creating…' : 'Create team'}
							</Button>
						</div>
					</form>
				</AccountManagementPanel>
			) : null}
		</AccountManagementShell>
	)
}
const [mutedCopyClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
})()

const listCss: TokenamiProperties = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': spacing.md,
}

const [memberListClass] = css.compose({
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
})()

const [teamCardClass] = css.compose({
	'--min-width': '0',
	'--padding': 'var(--space_md)',
	'--border-radius': 'var(--radius_card)',
	'--border': '1.5px solid var(--color_border)',
	'--background-color': 'var(--color_surface)',
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
})()

const [teamHeaderClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'flex-start',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
})()

const rowItemCss: TokenamiProperties = { '--min-width': '0' }

const [rowClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_md)',
	'--min-width': '0',
})()

const [rowTextClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--min-width': '0',
	'--flex': '1 1 auto',
})()

const [rowNameClass] = css.compose({
	'--font-weight': 650,
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	'--white-space': 'nowrap',
})()

const [rowDetailClass] = css.compose({
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text-muted)',
	'--overflow-wrap': 'anywhere',
})()

const [addRowClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_sm)',
	'--align-items': 'center',
})()

const formCss: TokenamiProperties = { '--display': 'grid', '--gap': spacing.lg }
