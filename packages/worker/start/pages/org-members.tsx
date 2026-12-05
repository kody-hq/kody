/** @jsxImportSource @emotion/react */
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
	OrgMemberView,
} from '#universal/loader-data.ts'
import type { MemberAccessReview } from '#worker/orgs/offboarding.ts'
import {
	orgEveryoneGrantAccessPath,
	orgGrantAccessPath,
	orgIdentity,
	orgRoleLabel,
	orgTeamGrantAccessPath,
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
import { SiteLink } from '../components/site-link.tsx'
const adminLimitsCopy =
	'Admins cannot change or remove an Owner, make anyone an Owner, or delete the organization. Resource access depends on their grants.'

export function MemberGrantReview({
	review,
	slug,
	removed,
}: {
	review: MemberAccessReview
	slug: string
	removed: boolean
}) {
	const sections = [
		{
			title: 'Grants they issued',
			grants: review.issuedGrants,
			revoked: false,
		},
		{
			title: 'Backfill grants they held',
			grants: review.heldBackfillGrants,
			revoked: removed,
		},
	]
	if (sections.every(({ grants }) => grants.length === 0)) return null
	return (
		<AccountManagementPanel title="Review resource grants" tone="attention">
			<p>
				{removed
					? 'Removal revoked the backfill grants this member held. Grants they issued to others were not automatically revoked.'
					: 'Changing this role did not revoke grants the member issued or backfill grants they hold.'}
			</p>
			{sections.map(({ title, grants, revoked }) =>
				grants.length ? (
					<section key={title}>
						<h3>{title}</h3>
						<ul>
							{grants.map((grant) => {
								const href =
									grant.subjectType === 'team'
										? orgTeamGrantAccessPath(slug, grant.subjectId)
										: grant.subjectType === 'org'
											? orgEveryoneGrantAccessPath(slug)
											: orgGrantAccessPath(slug, grant.subjectId)
								return (
									<li key={grant.id}>
										{grant.resourceType} {grant.resourceId} ·{' '}
										{grant.permissions.join(', ')}{' '}
										{revoked ? (
											'— Revoked'
										) : (
											<SiteLink href={href}>
												Review or revoke {grant.resourceType} grant for{' '}
												{grant.subjectType} {grant.subjectId}
											</SiteLink>
										)}
									</li>
								)
							})}
						</ul>
					</section>
				) : null,
			)}
		</AccountManagementPanel>
	)
}

function memberName(member: OrgMemberView) {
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
	const [grantReview, setGrantReview] = useState<{
		review: MemberAccessReview
		removed: boolean
	}>()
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
	const ownerCount = data.members.filter(
		(member) => member.role === 'owner',
	).length
	const viewerIsOwner = data.org.role === 'owner'
	const viewerHasOwnerAuthority = viewerIsOwner || data.org.role === 'admin'
	function roleLocked(role: OrgRole) {
		if (data.inviteRoles) return !data.inviteRoles.includes(role)
		if (role === 'owner') return !viewerIsOwner
		if (role === 'admin') return !viewerHasOwnerAuthority
		return false
	}
	async function post<T>(
		perform: () => Promise<T>,
		success: string,
		done?: (result: T) => void,
	) {
		const active = capture()
		setMessage(null)
		setGrantReview(undefined)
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
			{grantReview ? (
				<MemberGrantReview {...grantReview} slug={data.org.slug} />
			) : null}
			{invitePrompt ? (
				<pre css={promptCss} data-testid="invite-prompt">
					{invitePrompt}
				</pre>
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
						const lastOwner = member.role === 'owner' && ownerCount <= 1
						const targetLocked =
							(member.role === 'owner' && !viewerIsOwner) ||
							(member.role === 'admin' && !viewerHasOwnerAuthority)
						const noRoleChange = data.roleOptions?.[member.role]?.length === 0
						const lockedTitle = targetLocked
							? member.role === 'owner'
								? 'Only an Owner can change or remove an Owner.'
								: 'Only an Owner or Admin can change or remove an Admin.'
							: undefined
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
										<span css={rowDetailCss}>
											{member.username
												? `@${member.username} · ${member.roleLabel}`
												: member.roleLabel}
										</span>
										{member.credentialCount !== undefined ? (
											<span css={rowDetailCss}>
												{member.credentialCount} linked{' '}
												{member.credentialCount === 1
													? 'credential'
													: 'credentials'}
											</span>
										) : null}
									</span>
									{data.canManage ||
									(member.role !== 'owner' && member.role !== 'admin') ? (
										<Button
											href={orgGrantAccessPath(data.org.slug, member.userId)}
											data-testid="org-member-access"
											aria-label={`Access for ${memberName(member)}`}
											variant="secondary"
										>
											{renderIcon('key', { size: '1.05rem' })}
											Access
										</Button>
									) : null}
									{data.canManage ? (
										<span css={rowActionsCss}>
											<Select
												aria-label={`Role for ${memberName(member)}`}
												value={
													updatingRole
														? String(roleMutation.variables?.role)
														: member.role
												}
												disabled={
													lastOwner || targetLocked || noRoleChange || pending
												}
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
														(result) => {
															if (result.accessReview)
																setGrantReview({
																	review: result.accessReview,
																	removed: false,
																})
														},
													)
												}
											>
												{orgRoles.map((role) => (
													<option
														key={role}
														value={role}
														disabled={
															role !== member.role &&
															!(
																data.roleOptions?.[member.role]?.includes(
																	role,
																) ?? !roleLocked(role)
															)
														}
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
														(result) => {
															if (result.accessReview)
																setGrantReview({
																	review: result.accessReview,
																	removed: true,
																})
														},
													)
												}}
											>
												{renderIcon('user-cross', { size: '1.05rem' })}
												{confirmed === member.userId
													? member.credentialCount
														? `Confirm and disconnect ${member.credentialCount} ${member.credentialCount === 1 ? 'credential' : 'credentials'}`
														: 'Confirm remove'
													: 'Remove'}
											</Button>
										</span>
									) : (
										<span css={rowActionsCss}>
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
					roles={data.inviteRoles?.filter(
						(role) => role === 'member' || role === 'billing',
					)}
					slug={data.org.slug}
					queryKey={queryKey}
					onMessage={(text, tone) => setMessage({ text, tone })}
					emailTabContent={
						<form
							data-testid="org-invite-form"
							css={formCss}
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
							<label css={fieldCss}>
								<span css={fieldLabelCss}>Role</span>
								<Select
									value={inviteRole}
									css={selectCss}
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
									css={fieldDescriptionCss}
									data-testid="org-invite-admin-note"
								>
									{adminLimitsCopy}
									{viewerIsOwner ? null : ' Only an Owner can invite an Owner.'}
								</p>
							</label>
							<div css={accountActionsCss}>
								<Button
									type="submit"
									disabled={
										pending ||
										invitee.trim().length === 0 ||
										roleLocked(inviteRole)
									}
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
