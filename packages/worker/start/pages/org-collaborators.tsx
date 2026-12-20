import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import type { QueryKey } from '@tanstack/react-query'
import {
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'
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
						<p {...css(mutedCopyCss)} data-testid="org-collaborators-empty">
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
							<ul {...css(listCss)} data-testid="org-collaborators">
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
											{...css(rowItemCss)}
										>
											<div className={rowClass}>
												<UserAvatar
													displayName={identity.avatarName}
													avatarUrl={person.avatarUrl}
													size={44}
													variant="well"
												/>
												<span className={rowTextClass}>
													<span
														className={rowNameClass}
														title={personLabel(person)}
													>
														{personLabel(person)}
													</span>
													<span className={rowDetailClass}>
														{person.username ? `@${person.username} · ` : ''}
														{person.grants.length} grant
														{person.grants.length === 1 ? '' : 's'}
													</span>
													{person.grants.length > 0 ? (
														<ul className={grantListClass}>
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
	'--margin': 0,
	'--color': colors.textMuted,
	'--line-height': 1.5,
}

const listCss = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': spacing.sm,
}

const [grantListClass] = css.compose({
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text-muted)',
})()

const rowItemCss = { '--min-width': '0' }

const [rowClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'flex-start',
	'--gap': 'var(--space_md)',
	'--min-width': '0',
	'--padding': 'var(--space_md) var(--space_md)',
	'--border-radius': 'var(--radius_card)',
	'--border': '1.5px solid var(--color_border)',
	'--background-color': 'var(--color_surface)',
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
