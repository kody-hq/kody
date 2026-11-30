/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import type { QueryKey } from '@tanstack/react-query'
import {
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'
import { SiteLink } from '../components/site-link.tsx'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import type {
	OrgCollaboratorsLoaderData,
	OrgCollaboratorView,
} from '#universal/loader-data.ts'
import {
	orgGrantAccessPath,
	orgGrantsPath,
	orgIdentity,
} from '#universal/org-pages.ts'
import { renderIcon } from '../components/icon.tsx'
import { UserAvatar } from '../components/user-avatar.tsx'
import {
	ListWindowMore,
	ListWindowToolbar,
	useListWindow,
} from './org-list-window.tsx'
function personLabel(person: OrgCollaboratorView) {
	return (
		person.displayName?.trim() ||
		(person.username ? `@${person.username}` : person.userId)
	)
}

export function OrgCollaboratorsPage({
	data,
}: {
	data: OrgCollaboratorsLoaderData
	queryKey: QueryKey
}) {
	const collaborators = useListWindow(
		data?.ok ? data.collaborators : [],
		(person) => [person.displayName, person.username].join(' '),
	)
	return (
		<AccountManagementShell
			layout="list"
			currentHref={`/@${data.org.slug}/-/collaborators`}
		>
			<AccountPageHeader
				entity="collaborators"
				title="Collaborators"
				description="People with grants on this organization who are not members."
				currentHref={`/@${data.org.slug}/-/collaborators`}
			/>
			{data?.ok ? (
				<AccountManagementPanel
					title="Outside collaborators"
					ariaLabel="Outside collaborators"
				>
					{data.collaborators.length === 0 ? (
						<p css={mutedCopyCss} data-testid="org-collaborators-empty">
							No outside collaborators. Grant package access to someone who is
							not a member, or review live grants on{' '}
							<SiteLink href={orgGrantsPath(data.org.slug)}>Grants</SiteLink>.
						</p>
					) : (
						<>
							<ListWindowToolbar
								window={collaborators}
								label="Search collaborators"
								noun="collaborators"
							/>
							<ul css={listCss} data-testid="org-collaborators">
								{collaborators.shown.map((person) => {
									const identity = orgIdentity(
										{
											slug: person.username ?? person.userId,
											displayName: person.displayName,
											personal: false,
											avatarUrl: person.avatarUrl,
										},
										{ displayName: '', avatarUrl: null },
									)
									return (
										<li
											key={person.userId}
											data-testid="org-collaborator"
											css={rowItemCss}
										>
											<div css={rowCss}>
												<UserAvatar
													displayName={identity.avatarName}
													avatarUrl={person.avatarUrl}
													size={44}
													variant="well"
												/>
												<span css={rowTextCss}>
													<span css={rowNameCss} title={personLabel(person)}>
														{personLabel(person)}
													</span>
													<span css={rowDetailCss}>
														{person.username ? `@${person.username} · ` : ''}
														{person.grants.length} grant
														{person.grants.length === 1 ? '' : 's'}
													</span>
													{person.grants.length > 0 ? (
														<ul css={grantListCss}>
															{person.grants.map((grant) => (
																<li key={grant.id}>
																	{grant.presetLabel ?? 'Custom'} on{' '}
																	{grant.resourceLabel}
																</li>
															))}
														</ul>
													) : null}
												</span>
												<Button
													href={orgGrantAccessPath(
														data.org.slug,
														person.userId,
													)}
													data-testid="org-collaborator-access"
													aria-label={`Access for ${personLabel(person)}`}
													variant="secondary"
												>
													{renderIcon('key', { size: '1.05rem' })}
													Access
												</Button>
											</div>
										</li>
									)
								})}
							</ul>
							<ListWindowMore window={collaborators} />
						</>
					)}
				</AccountManagementPanel>
			) : null}
		</AccountManagementShell>
	)
}
const mutedCopyCss = {
	margin: 0,
	color: colors.textMuted,
	lineHeight: 1.5,
}

const listCss = {
	listStyle: 'none',
	margin: 0,
	padding: 0,
	display: 'grid',
	gap: spacing.sm,
}

const grantListCss = {
	listStyle: 'none',
	margin: 0,
	padding: 0,
	display: 'grid',
	gap: spacing.xs,
	fontSize: typography.fontSize.sm,
	color: colors.textMuted,
}

const rowItemCss = {
	minWidth: 0,
}

const rowCss = {
	display: 'flex',
	alignItems: 'flex-start',
	gap: spacing.md,
	minWidth: 0,
	padding: `${spacing.md} ${spacing.md}`,
	borderRadius: radius.card,
	border: `1.5px solid ${colors.border}`,
	backgroundColor: colors.surface,
}

const rowTextCss = {
	display: 'grid',
	gap: spacing.xs,
	minWidth: 0,
	flex: '1 1 auto',
}

const rowNameCss = {
	fontWeight: 650,
	overflow: 'hidden',
	textOverflow: 'ellipsis',
	whiteSpace: 'nowrap' as const,
}

const rowDetailCss = {
	fontSize: typography.fontSize.sm,
	color: colors.textMuted,
	overflowWrap: 'anywhere' as const,
}
