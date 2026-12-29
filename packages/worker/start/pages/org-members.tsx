/** @jsxImportSource @emotion/react */
import {
	RecordBackLink,
	recordHref,
	useReturnToList,
} from './record-navigation.tsx'
import { Badge } from '../components/badge.tsx'
import { Field } from '../components/field.tsx'
import {
	fieldCss,
	fieldLabelCss,
	fieldDescriptionCss,
} from '#universal/styles/style-primitives.ts'
import { Button } from '../components/button.tsx'
import {
	inviteOrganizationMember,
	setOrganizationMemberRole,
	removeOrganizationMember,
	revokeOrganizationMemberInvite,
} from '#start/server/org-mutations'
import type {
	OrgMembersLoaderData,
	OrgMembersPageMember,
} from '#universal/loader-data.ts'
import {
	orgGrantAccessPath,
	orgIdentity,
	orgRoleLabel,
} from '#universal/org-pages.ts'
import { routes } from '#universal/routes.ts'
import {
	colors,
	mq,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	orgRoles,
	type OrgRole,
} from '@kody-internal/shared/request-context.ts'
import type { CSSObject } from '@emotion/react'
import { useQuery, type QueryKey } from '@tanstack/react-query'
import {
	loadOrgInviteTeamOptions,
	loadOrgPendingMemberInvites,
} from '#start/server/org-management'
import { createPageQuery } from '../page-query.ts'
import { usePageSectionVisibility } from '../components/page-section.tsx'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { useState } from 'react'
import { renderIcon } from '../components/icon.tsx'
import { formatTimestampDate } from '../components/local-timestamp.tsx'
import { UserAvatar } from '../components/user-avatar.tsx'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	accountActionsCss,
	AccountManagementMessage,
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'
import {
	OrgMembersInviteLinks,
	useMemberInviteLinks,
} from './org-members-invite-links.tsx'
import { useOrgPeopleMutation } from './org-people-mutation.ts'
import {
	ListWindowMore,
	ListWindowToolbar,
	useListWindow,
} from './org-list-window.tsx'
import { Input, Select } from '../components/input.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import { Disclosure } from '../components/disclosure.tsx'
import {
	InviteTeamChecklist,
	PendingInviteAccess,
} from './org-members-invite-access.tsx'
const adminLimitsCopy =
	'Admins can do everything an Owner can, except remove, demote, or change an Owner, make anyone an Owner, or delete the organization.'
function memberName(member: OrgMembersPageMember) {
	return (
		member.displayName?.trim() ||
		(member.username ? `@${member.username}` : member.userId)
	)
}
const pendingMemberInvitesQuery = createPageQuery(
	'loadOrgPendingMemberInvites',
	loadOrgPendingMemberInvites,
)
const inviteTeamOptionsQuery = createPageQuery(
	'loadOrgInviteTeamOptions',
	loadOrgInviteTeamOptions,
)

export function OrgMembersPage(props: {
	data: OrgMembersLoaderData
	queryKey: QueryKey
}) {
	return <OrgMembersContent key={JSON.stringify(props.queryKey)} {...props} />
}
function OrgMembersContent({
	data,
	queryKey,
}: {
	data: OrgMembersLoaderData
	queryKey: QueryKey
}) {
	const inviteMutation = useOrgPeopleMutation(
		queryKey,
		inviteOrganizationMember,
	)
	const roleMutation = useOrgPeopleMutation(queryKey, setOrganizationMemberRole)
	const removeMutation = useOrgPeopleMutation(
		queryKey,
		removeOrganizationMember,
	)
	const revokeMutation = useOrgPeopleMutation(
		queryKey,
		revokeOrganizationMemberInvite,
	)
	const pending =
		inviteMutation.isPending ||
		roleMutation.isPending ||
		removeMutation.isPending ||
		revokeMutation.isPending
	const capture = useSubmitterScope()
	const [message, setMessage] = useState<{
		text: string
		tone: 'info' | 'error'
	} | null>(null)
	const [invitee, setInvitee] = useState(''),
		[inviteRole, setInviteRole] = useState<OrgRole>('member'),
		[inviteTeamIds, setInviteTeamIds] = useState<Array<string>>([]),
		[confirmed, setConfirmed] = useState<string | null>(null)
	const [inviteFeedback, setInviteFeedback] = useState<
		| { emailSent: boolean; acceptUrl: string; prompt: string }
		| { error: string }
		| null
	>(null)
	const returnToList = useReturnToList()
	const args = { orgSlug: data.org.slug }
	const members = useListWindow(data.members, (member) =>
		[member.displayName, member.username, member.roleLabel].join(' '),
	)
	const { actorKey, pageLocation } = useMatchedPageScope()
	const inviteLinks = useMemberInviteLinks(data.org.slug, data.canManage)
	const inviteId = new URLSearchParams(pageLocation.searchStr).get('invite')
	const listHref = recordHref(pageLocation.href, 'invite', null)
	const inviteTeams = useQuery({
		...inviteTeamOptionsQuery(actorKey, { slug: data.org.slug }),
		enabled: data.canManage,
	})
	const teams = inviteTeams.data ?? data.teams
	const { observeSection, shouldLoad } = usePageSectionVisibility()
	const [requestedInvites, setRequestedInvites] = useState(false)
	const pendingInvites = useQuery({
		...pendingMemberInvitesQuery(actorKey, { slug: data.org.slug }),
		enabled:
			data.canManage && (shouldLoad || requestedInvites || Boolean(inviteId)),
	})
	const inviteRows = pendingInvites.data ?? data.invites
	const invites = useListWindow(inviteRows, (invite) =>
		[invite.inviteeEmail, invite.inviteeUsername, invite.roleLabel].join(' '),
	)
	function roleLocked(role: OrgRole) {
		return data.lockedRoles.includes(role)
	}
	const viewerIsOwner = !roleLocked('owner')
	const viewerHasOwnerAuthority = !roleLocked('admin')
	async function sendInvite() {
		if (inviteMutation.isPending || !invitee.trim()) return
		const active = capture()
		setInviteFeedback(null)
		try {
			const result = await inviteMutation.mutateAsync({
				...args,
				invitee,
				role: inviteRole,
				teamIds: inviteTeamIds,
			})
			if (!active()) return
			setInvitee('')
			setInviteTeamIds([])
			setInviteFeedback({
				emailSent: result.emailSent,
				acceptUrl: result.invite.acceptUrl,
				prompt: result.invite.prompt,
			})
			setRequestedInvites(true)
		} catch (error) {
			if (active())
				setInviteFeedback({
					error:
						error instanceof Error ? error.message : 'Unable to send invite.',
				})
		}
	}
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

	if (inviteId && data.canManage) {
		const invite = inviteRows.find((row) => row.id === inviteId)
		return (
			<AccountManagementShell layout="detail" currentHref={pageLocation.href}>
				<RecordBackLink href={listHref}>Back to members</RecordBackLink>
				{invite?.kind === 'membership' ? (
					<>
						<h1 css={{ margin: 0, overflowWrap: 'anywhere' }}>
							{invite.inviteeEmail ??
								(invite.inviteeUsername
									? `@${invite.inviteeUsername}`
									: 'Pending invite')}
						</h1>
						<PendingInviteAccess
							key={invite.id}
							invite={invite}
							slug={data.org.slug}
							queryKey={queryKey}
							teams={teams}
							teamsLoading={inviteTeams.isLoading}
							teamsError={inviteTeams.isError}
							roleLocked={roleLocked}
							onDone={() => void returnToList(listHref)}
						/>
					</>
				) : pendingInvites.isPending ? (
					<p role="status">Loading invite…</p>
				) : (
					<h1>
						{pendingInvites.isError
							? 'Could not load invite'
							: 'Invite not found'}
					</h1>
				)}
			</AccountManagementShell>
		)
	}
	return (
		<AccountManagementShell
			layout="list"
			currentHref={routes.orgMembers.href(args)}
		>
			<AccountPageHeader
				entity="members"
				title="Members"
				description="People who belong to this organization."
				currentHref={routes.orgMembers.href(args)}
			/>
			{message?.text ? (
				<AccountManagementMessage tone={message.tone}>
					{message.text}
				</AccountManagementMessage>
			) : null}
			<AccountManagementPanel title="People" ariaLabel="Organization members">
				{data.canManage && !viewerIsOwner ? (
					<p css={fieldDescriptionCss} data-testid="org-members-role-limits">
						{viewerHasOwnerAuthority
							? 'As an Admin, you cannot change or remove an Owner, or make anyone an Owner.'
							: 'Only an Owner or Admin can change or remove an Owner or Admin.'}
					</p>
				) : null}
				<ListWindowToolbar
					window={members}
					label="Search members"
					noun="members"
				/>
				<ul css={listCss} data-testid="org-members">
					{members.shown.map((member) => {
						const lastOwner = member.lastOwner
						const targetLocked = member.lockedReason !== null
						const lockedTitle = member.lockedReason ?? undefined
						const identity = orgIdentity(
							{
								slug: member.username ?? member.userId,
								displayName: member.displayName,
								personal: false,
								avatarUrl: member.avatarUrl,
							},
							{ displayName: '', avatarUrl: null },
						)
						const updatingRole =
							roleMutation.isPending &&
							roleMutation.variables?.userId === member.userId
						return (
							<li key={member.userId} data-testid="org-member" css={rowItemCss}>
								<div css={rowCss}>
									<UserAvatar
										displayName={identity.avatarName}
										avatarUrl={member.avatarUrl}
										size={44}
										variant="well"
									/>
									<span css={rowTextCss}>
										<span css={rowNameCss} title={memberName(member)}>
											{memberName(member)}
										</span>
										{/*
										 * The role is in the control at the end of the row, and
										 * a member with no display name is already named by
										 * their handle.
										 */}
										{member.username && member.displayName?.trim() ? (
											<span css={rowDetailCss}>@{member.username}</span>
										) : null}
									</span>
									{member.hasFullAccess ? null : (
										<Button
											href={orgGrantAccessPath(data.org.slug, member.userId)}
											data-testid="org-member-access"
											aria-label={`Access for ${memberName(member)}`}
											variant="secondary"
										>
											{renderIcon('key', { size: '1.05rem' })}
											Access
										</Button>
									)}
									{data.canManage ? (
										<span css={rowActionsCss}>
											<Select
												aria-label={`Role for ${memberName(member)}`}
												value={
													updatingRole
														? String(roleMutation.variables?.role)
														: member.role
												}
												disabled={lastOwner || targetLocked || pending}
												title={lockedTitle}
												css={selectCss}
												onChange={(event) =>
													post(
														() =>
															roleMutation.mutateAsync({
																...args,
																userId: member.userId,
																role: event.currentTarget
																	.value as typeof member.role,
															}),
														'Role updated.',
													)
												}
											>
												{orgRoles.map((role) => (
													<option
														key={role}
														value={role}
														disabled={role !== member.role && roleLocked(role)}
													>
														{orgRoleLabel(role)}
													</option>
												))}
											</Select>
											<Button
												type="button"
												disabled={lastOwner || targetLocked || pending}
												title={lockedTitle}
												variant="danger"
												onBlur={() => setConfirmed(null)}
												onClick={() => {
													if (confirmed !== member.userId) {
														setConfirmed(member.userId)
														return
													}
													setConfirmed(null)
													post(
														() =>
															removeMutation.mutateAsync({
																...args,
																userId: member.userId,
															}),
														'Member removed.',
													)
												}}
											>
												{renderIcon('user-cross', { size: '1.05rem' })}
												{confirmed === member.userId
													? 'Confirm remove'
													: 'Remove'}
											</Button>
										</span>
									) : (
										<span css={roleBadgeCss}>
											<Badge>{member.roleLabel}</Badge>
										</span>
									)}
								</div>
							</li>
						)
					})}
				</ul>
				<ListWindowMore window={members} />
			</AccountManagementPanel>
			{data.canManage ? (
				<OrgMembersInviteLinks
					inviteLinks={inviteLinks}
					slug={data.org.slug}
					queryKey={queryKey}
					emailTabContent={
						<Stack>
							{inviteFeedback &&
								('error' in inviteFeedback ? (
									<AccountManagementMessage tone="error">
										{inviteFeedback.error}
									</AccountManagementMessage>
								) : (
									<InviteConfirmation
										{...inviteFeedback}
										onDismiss={() => setInviteFeedback(null)}
									/>
								))}
							<form
								data-testid="org-invite-form"
								css={formCss}
								onSubmit={(event) => {
									event.preventDefault()
									void sendInvite()
								}}
							>
								<Field
									label="Email or username"
									description="It waits on their Waiting page. Share the accept link, or they can paste the invite prompt into their agent."
								>
									<Input
										value={invitee}
										required
										disabled={inviteMutation.isPending}
										autoComplete="off"
										onChange={(event) => setInvitee(event.currentTarget.value)}
									/>
								</Field>
								<label css={fieldCss}>
									<span css={fieldLabelCss}>Role</span>
									<Select
										value={inviteRole}
										disabled={inviteMutation.isPending}
										css={selectCss}
										onChange={(event) =>
											setInviteRole(
												event.currentTarget.value as typeof inviteRole,
											)
										}
									>
										{orgRoles.map((role) => (
											<option
												key={role}
												value={role}
												disabled={roleLocked(role)}
											>
												{orgRoleLabel(role)}
											</option>
										))}
									</Select>
									<p
										css={fieldDescriptionCss}
										data-testid="org-invite-admin-note"
									>
										{adminLimitsCopy}
										{viewerIsOwner
											? null
											: ' Only an Owner can invite an Owner.'}
									</p>
								</label>
								<InviteTeamChecklist
									teams={teams}
									selected={inviteTeamIds}
									disabled={inviteMutation.isPending}
									loading={inviteTeams.isLoading}
									error={inviteTeams.isError}
									onChange={setInviteTeamIds}
								/>
								<div css={accountActionsCss}>
									<Button
										type="submit"
										disabled={pending || invitee.trim().length === 0}
										variant="primary"
									>
										{renderIcon('plus', { size: '1.05rem' })}
										{inviteMutation.isPending ? 'Inviting…' : 'Send invite'}
									</Button>
								</div>
							</form>
						</Stack>
					}
				/>
			) : null}
			{data.canManage ? (
				<div ref={observeSection} css={{ minBlockSize: 1 }}>
					{pendingInvites.isError ? (
						<p role="status">Pending invites could not load.</p>
					) : null}
					{inviteRows.length > 0 ? (
						<AccountManagementPanel title="Pending invites">
							<ListWindowToolbar
								window={invites}
								label="Search invites"
								noun="invites"
							/>
							<ul css={listCss} data-testid="org-invites">
								{invites.shown.map((invite) => (
									<li key={invite.id} css={rowItemCss} data-testid="org-invite">
										<div css={rowCss}>
											<span aria-hidden="true" css={inviteIconCss}>
												{renderIcon('mail', { size: '1.25rem' })}
											</span>
											<span css={rowTextCss}>
												<span css={rowNameCss}>
													{invite.inviteeEmail ??
														(invite.inviteeUsername
															? `@${invite.inviteeUsername}`
															: 'Invite')}
												</span>
												<span css={rowDetailCss}>
													{invite.kind === 'membership'
														? invite.roleLabel
														: 'Access grant'}{' '}
													· Pending · Expires{' '}
													{formatTimestampDate(invite.expiresAt)}
												</span>
												{invite.kind === 'membership' ? (
													<Inline as="span" gap="xs">
														{invite.teamNames.length ? (
															invite.teamNames.map((name, index) => (
																<Badge key={`${name}:${index}`}>{name}</Badge>
															))
														) : (
															<span css={rowDetailCss}>No teams</span>
														)}
														<span css={rowDetailCss}>
															{invite.stagedGrants.length} staged{' '}
															{invite.stagedGrants.length === 1
																? 'grant'
																: 'grants'}
														</span>
													</Inline>
												) : null}
											</span>
											{invite.kind === 'membership' ? (
												<Inline>
													<Button
														href={recordHref(listHref, 'invite', invite.id)}
														data-record-link
														resetScroll
														size="sm"
														variant="secondary"
													>
														Teams &amp; access
													</Button>
													<Button
														type="button"
														disabled={pending}
														data-testid="org-invite-revoke"
														variant="danger"
														onClick={() =>
															post(
																() =>
																	revokeMutation.mutateAsync({
																		...args,
																		inviteId: invite.id,
																	}),
																'Invite revoked.',
															)
														}
														pending={
															revokeMutation.isPending &&
															revokeMutation.variables?.inviteId === invite.id
														}
														pendingLabel="Revoking…"
													>
														Revoke
													</Button>
												</Inline>
											) : null}
										</div>
									</li>
								))}
							</ul>
							<ListWindowMore window={invites} />
						</AccountManagementPanel>
					) : null}
				</div>
			) : null}
		</AccountManagementShell>
	)
}
function InviteConfirmation({
	emailSent,
	acceptUrl,
	prompt,
	onDismiss,
}: {
	emailSent: boolean
	acceptUrl: string
	prompt: string
	onDismiss: () => void
}) {
	const [copyStatus, setCopyStatus] = useState('')
	async function copy(text: string, done: string) {
		try {
			await navigator.clipboard.writeText(text)
			setCopyStatus(done)
		} catch {
			setCopyStatus(
				'Could not copy. Open the details below to copy it manually.',
			)
		}
	}
	return (
		<Stack gap="sm" css={confirmationCss}>
			<p role="status">
				<strong>Invite created.</strong>{' '}
				{emailSent ? 'Email sent.' : 'No email was sent.'} The invite is on
				their Waiting page when they sign in, where they can accept or decline
				it.
			</p>
			<Inline>
				<Button
					variant="secondary"
					size="sm"
					data-testid="org-invite-copy-accept-link"
					onClick={() => void copy(acceptUrl, 'Accept link copied.')}
				>
					Copy accept link
				</Button>
				<Button
					variant="secondary"
					size="sm"
					onClick={() => void copy(prompt, 'Agent prompt copied.')}
				>
					Copy agent prompt
				</Button>
				<Button variant="ghost" size="sm" onClick={onDismiss}>
					Dismiss
				</Button>
			</Inline>
			{copyStatus ? <p role="status">{copyStatus}</p> : null}
			<Disclosure summary="View accept link and agent prompt" tone="muted">
				<pre css={promptCss} data-testid="org-invite-accept-url">
					{acceptUrl}
				</pre>
				<pre css={promptCss}>{prompt}</pre>
			</Disclosure>
		</Stack>
	)
}
const listCss: CSSObject = {
	listStyle: 'none',
	margin: 0,
	padding: 0,
	display: 'grid',
	gap: spacing.sm,
}

const rowItemCss: CSSObject = {
	minWidth: 0,
}

const rowCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.md,
	minWidth: 0,
	padding: `${spacing.md} ${spacing.md}`,
	borderRadius: radius.card,
	border: `1.5px solid ${colors.border}`,
	backgroundColor: colors.surface,
	// A phone row cannot hold the avatar, name, role select, and Remove
	// button. Stack the actions under the identity so they cannot cover it.
	[mq.mobile]: {
		flexWrap: 'wrap',
		alignItems: 'flex-start',
	},
}

const rowTextCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	minWidth: 0,
	flex: '1 1 auto',
	// Zero basis keeps a long detail beside the avatar on a phone row.
	[mq.mobile]: {
		flex: '1 1 0%',
		maxWidth: '100%',
		// A name with no detail line sits level with the avatar.
		alignSelf: 'center',
	},
}

const rowNameCss: CSSObject = {
	fontWeight: 650,
	overflow: 'hidden',
	textOverflow: 'ellipsis',
	whiteSpace: 'nowrap' as const,
	[mq.mobile]: {
		whiteSpace: 'normal',
		overflowWrap: 'anywhere',
	},
}

const rowDetailCss: CSSObject = {
	fontSize: typography.fontSize.sm,
	color: colors.textMuted,
	minWidth: 0,
	[mq.mobile]: {
		overflowWrap: 'anywhere',
	},
}

const rowActionsCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	gap: spacing.sm,
	alignItems: 'center',
	flexShrink: 0,
	[mq.mobile]: {
		flex: '1 0 100%',
		maxWidth: '100%',
		minWidth: 0,
	},
}

// A lone role badge fits beside the name on a phone, so it does not take
// the full-width row the role select and Remove button need.
const roleBadgeCss: CSSObject = {
	flexShrink: 0,
	[mq.mobile]: { alignSelf: 'center' },
}

const selectCss: CSSObject = {
	width: 'auto',
	minWidth: '8rem',
	[mq.mobile]: {
		minWidth: 'min(100%, 8rem)',
		maxWidth: '100%',
	},
}

const formCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
}

const inviteIconCss: CSSObject = {
	display: 'inline-flex',
	alignItems: 'center',
	justifyContent: 'center',
	width: '2.75rem',
	height: '2.75rem',
	flexShrink: 0,
	borderRadius: radius.full,
	color: colors.textMuted,
	backgroundColor: colors.background,
}

const promptCss: CSSObject = {
	margin: 0,
	padding: spacing.md,
	borderRadius: radius.card,
	backgroundColor: colors.background,
	color: colors.text,
	fontSize: typography.fontSize.sm,
	whiteSpace: 'pre-wrap' as const,
	overflowWrap: 'anywhere' as const,
}
const confirmationCss: CSSObject = {
	padding: spacing.md,
	border: `1px solid ${colors.border}`,
	borderRadius: radius.card,
}
