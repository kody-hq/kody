import { css, type TokenamiProperties } from '@tokenami/css'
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
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	orgRoles,
	type OrgRole,
} from '@kody-internal/shared/request-context.ts'

import { useQuery, type QueryKey } from '@tanstack/react-query'
import { loadOrgPendingMemberInvites } from '#start/server/org-management'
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
import { OrgMembersInviteLinks } from './org-members-invite-links.tsx'
import { useOrgPeopleMutation } from './org-people-mutation.ts'
import {
	ListWindowMore,
	ListWindowToolbar,
	useListWindow,
} from './org-list-window.tsx'
import { Input, Select } from '../components/input.tsx'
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
		[invitePrompt, setInvitePrompt] = useState<string | null>(null),
		[confirmed, setConfirmed] = useState<string | null>(null)
	const args = { orgSlug: data.org.slug }
	const members = useListWindow(data.members, (member) =>
		[member.displayName, member.username, member.roleLabel].join(' '),
	)
	const { actorKey } = useMatchedPageScope()
	const { observeSection, shouldLoad } = usePageSectionVisibility()
	const [requestedInvites, setRequestedInvites] = useState(false)
	const pendingInvites = useQuery({
		...pendingMemberInvitesQuery(actorKey, { slug: data.org.slug }),
		enabled: data.canManage && (shouldLoad || requestedInvites),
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
			{invitePrompt ? (
				<pre {...css(promptCss)} data-testid="invite-prompt">
					{invitePrompt}
				</pre>
			) : null}
			<AccountManagementPanel title="People" ariaLabel="Organization members">
				{data.canManage && !viewerIsOwner ? (
					<p
						{...css(fieldDescriptionCss)}
						data-testid="org-members-role-limits"
					>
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
				<ul className={listClass} data-testid="org-members">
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
							<li
								key={member.userId}
								data-testid="org-member"
								className={rowItemClass}
							>
								<div className={rowClass}>
									<UserAvatar
										displayName={identity.avatarName}
										avatarUrl={member.avatarUrl}
										size={44}
										variant="well"
									/>
									<span className={rowTextClass}>
										<span className={rowNameClass} title={memberName(member)}>
											{memberName(member)}
										</span>
										<span className={rowDetailClass}>
											{member.username
												? `@${member.username} · ${member.roleLabel}`
												: member.roleLabel}
										</span>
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
										<span className={rowActionsClass}>
											<Select
												aria-label={`Role for ${memberName(member)}`}
												value={
													updatingRole
														? String(roleMutation.variables?.role)
														: member.role
												}
												disabled={lastOwner || targetLocked || pending}
												title={lockedTitle}
												{...css(selectCss)}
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
										<span className={rowActionsClass}>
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
					slug={data.org.slug}
					queryKey={queryKey}
					onMessage={(text, tone) => setMessage({ text, tone })}
					emailTabContent={
						<form
							data-testid="org-invite-form"
							{...css(formCss)}
							onSubmit={(event) => {
								event.preventDefault()
								setInvitePrompt(null)
								post(
									() =>
										inviteMutation.mutateAsync({
											...args,
											invitee,
											role: inviteRole,
										}),
									'Invite created. Send this prompt to them.',
									(result) => {
										// The list refetch settles first; keep anything typed meanwhile.
										setInvitee((current) =>
											current === invitee ? '' : current,
										)
										setInvitePrompt(result.invite?.prompt ?? null)
										setRequestedInvites(true)
									},
								)
							}}
						>
							<Field
								label="Email or username"
								description="It waits on their Waiting page, or they can paste the invite prompt into their agent."
							>
								<Input
									value={invitee}
									required
									autoComplete="off"
									onChange={(event) => setInvitee(event.currentTarget.value)}
								/>
							</Field>
							<label {...css(fieldCss)}>
								<span {...css(fieldLabelCss)}>Role</span>
								<Select
									value={inviteRole}
									{...css(selectCss)}
									onChange={(event) =>
										setInviteRole(
											event.currentTarget.value as typeof inviteRole,
										)
									}
								>
									{orgRoles.map((role) => (
										<option key={role} value={role} disabled={roleLocked(role)}>
											{orgRoleLabel(role)}
										</option>
									))}
								</Select>
								<p
									{...css(fieldDescriptionCss)}
									data-testid="org-invite-admin-note"
								>
									{adminLimitsCopy}
									{viewerIsOwner ? null : ' Only an Owner can invite an Owner.'}
								</p>
							</label>
							<div {...css(accountActionsCss)}>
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
					}
				/>
			) : null}
			{data.canManage ? (
				<div ref={observeSection} {...css({ '--min-block-size': '1px' })}>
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
							<ul className={listClass} data-testid="org-invites">
								{invites.shown.map((invite) => (
									<li
										key={invite.id}
										className={rowItemClass}
										data-testid="org-invite"
									>
										<div className={rowClass}>
											<span aria-hidden="true" className={inviteIconClass}>
												{renderIcon('mail', { size: '1.25rem' })}
											</span>
											<span className={rowTextClass}>
												<span className={rowNameClass}>
													{invite.inviteeEmail ??
														(invite.inviteeUsername
															? `@${invite.inviteeUsername}`
															: 'Invite')}
												</span>
												<span className={rowDetailClass}>
													{invite.kind === 'membership'
														? invite.roleLabel
														: 'Access grant'}{' '}
													· Pending · Expires{' '}
													{formatTimestampDate(invite.expiresAt)}
												</span>
											</span>
											{invite.kind === 'membership' ? (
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
												>
													{revokeMutation.isPending &&
													revokeMutation.variables?.inviteId === invite.id
														? 'Revoking…'
														: 'Revoke'}
												</Button>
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
const [listClass] = css.compose({
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
})()

const [rowItemClass] = css.compose({
	'--min-width': '0',
})()

const [rowClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_md)',
	'--min-width': '0',
	'--padding': 'var(--space_md) var(--space_md)',
	'--border-radius': 'var(--radius_card)',
	'--border': '1.5px solid var(--color_border)',
	'--background-color': 'var(--color_surface)',
	// A phone row cannot hold the avatar, name, role select, and Remove
	// button. Stack the actions under the identity so they cannot cover it.
	'--mobile_flex-wrap': 'wrap',
	'--mobile_align-items': 'flex-start',
})()

const [rowTextClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--min-width': '0',
	'--flex': '1 1 auto',
	// Zero basis keeps a long detail beside the avatar on a phone row.
	'--mobile_flex': '1 1 0%',
	'--mobile_max-width': '100%',
})()

const [rowNameClass] = css.compose({
	'--font-weight': 650,
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	'--white-space': 'nowrap',
	'--mobile_white-space': 'normal',
	'--mobile_overflow-wrap': 'anywhere',
})()

const [rowDetailClass] = css.compose({
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text-muted)',
	'--min-width': '0',
	'--mobile_overflow-wrap': 'anywhere',
})()

const [rowActionsClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_sm)',
	'--align-items': 'center',
	'--flex-shrink': 0,
	'--mobile_flex': '1 0 100%',
	'--mobile_max-width': '100%',
	'--mobile_min-width': '0',
})()

const selectCss: TokenamiProperties = {
	'--width': 'auto',
	'--min-width': '8rem',
	'--mobile_min-width': 'min(100%, 8rem)',
	'--mobile_max-width': '100%',
}

const formCss: TokenamiProperties = { '--display': 'grid', '--gap': spacing.lg }

const [inviteIconClass] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--width': '2.75rem',
	'--height': '2.75rem',
	'--flex-shrink': 0,
	'--border-radius': 'var(--radius_full)',
	'--color': 'var(--color_text-muted)',
	'--background-color': 'var(--color_background)',
})()

const promptCss: TokenamiProperties = {
	'--margin': 0,
	'--padding': spacing.md,
	'--border-radius': radius.card,
	'--background-color': colors.background,
	'--color': colors.text,
	'--font-size': typography.fontSize.sm,
	'--white-space': 'pre-wrap',
	'--overflow-wrap': 'anywhere',
}
