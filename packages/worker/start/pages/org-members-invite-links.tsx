import { css, type TokenamiProperties } from '@tokenami/css'
import { Badge } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { Field } from '../components/field.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Input, Select } from '../components/input.tsx'
import { Inline, Stack, stackCss } from '../components/layout.tsx'
import { formatTimestampDate } from '../components/local-timestamp.tsx'
import { Tab, TabList, TabPanel, Tabs } from '../components/tabs.tsx'
import {
	createOrganizationInviteLink,
	revokeOrganizationInviteLink,
} from '#start/server/org-mutations'
import type { OrgInviteLinkView } from '#universal/loader-data.ts'
import {
	loadOrgInviteTeamOptions,
	loadOrgMemberInviteLinks,
} from '#start/server/org-management'
import { createPageQuery } from '../page-query.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { usePageSectionVisibility } from '../components/page-section.tsx'
import { orgRoleLabel } from '#universal/org-pages.ts'
import {
	fieldCss,
	fieldDescriptionCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'

import { useQuery, type QueryKey } from '@tanstack/react-query'
import { useRef, useState, type ReactNode } from 'react'
import { useInviteHandoff } from '../use-invite-handoff.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	AccountManagementPanel,
	accountActionsCss,
} from './account-management-components.tsx'
import { useOrgPeopleMutation } from './org-people-mutation.ts'

async function copyText(text: string) {
	try {
		await navigator.clipboard.writeText(text)
		return true
	} catch {
		return false
	}
}

const inviteTeamOptionsQuery = createPageQuery(
	'loadOrgInviteTeamOptions',
	loadOrgInviteTeamOptions,
)
const memberInviteLinksQuery = createPageQuery(
	'loadOrgMemberInviteLinks',
	loadOrgMemberInviteLinks,
)

export function OrgMembersInviteLinks({
	links: initialLinks,
	roles = ['member', 'billing'],
	slug,
	queryKey,
	onMessage,
	emailTabContent,
}: {
	links?: ReadonlyArray<OrgInviteLinkView>
	roles?: ReadonlyArray<'member' | 'billing'>
	slug: string
	queryKey: QueryKey
	onMessage: (message: string, tone: 'info' | 'error') => void
	emailTabContent: ReactNode
}) {
	const [activeTab, setActiveTab] = useState<'link' | 'email'>('link')
	const [formOpen, setFormOpen] = useState(false)
	const [advancedOpen, setAdvancedOpen] = useState(false)
	const { actorKey } = useMatchedPageScope()
	const { observeSection, shouldLoad } = usePageSectionVisibility()
	const inviteLinks = useQuery({
		...memberInviteLinksQuery(actorKey, { slug }),
		enabled: initialLinks === undefined && activeTab === 'link' && shouldLoad,
	})
	const links = initialLinks ?? inviteLinks.data
	const teamOptions = useQuery({
		...inviteTeamOptionsQuery(actorKey, { slug }),
		enabled: activeTab === 'link' && formOpen && advancedOpen,
	})
	const teams = teamOptions.data ?? []
	const [creatingLink, setCreatingLink] = useState(false)
	const [role, setRole] = useState<'member' | 'billing'>('member')
	const [label, setLabel] = useState('')
	const [selectedTeamIds, setSelectedTeamIds] = useState<Array<string>>([])
	const [domains, setDomains] = useState('')
	const [maxUses, setMaxUses] = useState('')
	const [days, setDays] = useState('7')
	const [copiedLink, setCopiedLink] = useInviteHandoff<{
		id: string
		url: string
		copied: boolean
	}>(links)
	const createMutation = useOrgPeopleMutation(
		queryKey,
		createOrganizationInviteLink,
	)
	const revokeMutation = useOrgPeopleMutation(
		queryKey,
		revokeOrganizationInviteLink,
	)
	const capture = useSubmitterScope()
	const creatingLinkRef = useRef(false)
	const pendingFocusRef = useRef<'role' | 'open-create' | null>(null)
	const creating = creatingLink || createMutation.isPending
	const pending = creating || revokeMutation.isPending

	function resetFormFields() {
		setRole('member')
		setLabel('')
		setSelectedTeamIds([])
		setDomains('')
		setMaxUses('')
		setDays('7')
	}

	function openForm() {
		pendingFocusRef.current = 'role'
		setFormOpen(true)
	}

	function closeForm() {
		setFormOpen(false)
		setAdvancedOpen(false)
		resetFormFields()
	}

	function cancelForm() {
		pendingFocusRef.current = 'open-create'
		closeForm()
	}

	function toggleTeam(teamId: string) {
		setSelectedTeamIds((current) =>
			current.includes(teamId)
				? current.filter((id) => id !== teamId)
				: [...current, teamId],
		)
	}

	async function createLink() {
		if (creatingLinkRef.current || pending) return
		creatingLinkRef.current = true
		setCreatingLink(true)
		const active = capture()
		onMessage('', 'info')
		try {
			const result = await createMutation.mutateAsync({
				orgSlug: slug,
				role,
				label: label.trim() || undefined,
				teamIds: selectedTeamIds,
				allowedEmailDomains: domains,
				maxUses: maxUses.trim() || null,
				expiresInDays: days.trim() || '7',
			})
			if (!active()) return
			const url = result.inviteLink.url
			const copied = await copyText(url)
			if (!active()) return
			setCopiedLink({
				id: result.inviteLink.id,
				url,
				copied,
			})
			closeForm()
			onMessage(
				copied
					? 'Invite link copied to clipboard.'
					: 'Invite link created. Copy it below.',
				'info',
			)
		} catch (error) {
			if (active())
				onMessage(
					error instanceof Error
						? error.message
						: 'Unable to create invite link.',
					'error',
				)
		} finally {
			creatingLinkRef.current = false
			if (active()) setCreatingLink(false)
		}
	}

	async function revokeLink(linkId: string) {
		const active = capture()
		onMessage('', 'info')
		try {
			await revokeMutation.mutateAsync({ orgSlug: slug, linkId })
			if (active()) {
				setCopiedLink((current) => (current?.id === linkId ? null : current))
				onMessage('Invite link revoked.', 'info')
			}
		} catch (error) {
			if (active())
				onMessage(
					error instanceof Error
						? error.message
						: 'Unable to revoke invite link.',
					'error',
				)
		}
	}

	return (
		<AccountManagementPanel
			title="Invite people"
			description="Send an email or username invite, or share a link. A link's full URL is shown once."
			actions={
				activeTab === 'link' && !formOpen ? (
					<Button
						ref={(node: HTMLButtonElement | null) => {
							if (node && pendingFocusRef.current === 'open-create') {
								pendingFocusRef.current = null
								node.focus()
							}
						}}
						type="button"
						disabled={pending}
						variant="primary"
						size="sm"
						data-testid="org-invite-link-open-create"
						onClick={openForm}
					>
						{renderIcon('plus', { size: '1.05rem' })}
						Create invite link
					</Button>
				) : null
			}
		>
			<Tabs
				variant="underline"
				activeTab={activeTab}
				onActiveTabChange={(tab) => setActiveTab(tab as 'link' | 'email')}
			>
				<TabList aria-label="Invite method">
					<Tab name="link">Invite link</Tab>
					<Tab name="email">Email or username</Tab>
				</TabList>
				<TabPanel name="link" {...tabPanelProps} ref={observeSection}>
					{copiedLink ? (
						<Stack gap="xs">
							<div {...css(copiedLinkCss)} data-testid="invite-link-url">
								<code {...css(copiedLinkCodeCss)}>{copiedLink.url}</code>
								<Button
									type="button"
									variant="primary"
									size="sm"
									onClick={async () => {
										const { id: linkId, url } = copiedLink
										const active = capture()
										const copied = await copyText(url)
										if (active()) {
											if (copied) {
												setCopiedLink((current) =>
													current?.id === linkId
														? { ...current, copied: true }
														: current,
												)
											}
											onMessage(
												copied
													? 'Invite link copied to clipboard.'
													: 'Could not copy the link. Select it manually.',
												copied ? 'info' : 'error',
											)
										}
									}}
								>
									{renderIcon('copy', { size: '1.05rem' })}
									Copy again
								</Button>
							</div>
							<p className={smallMutedClass}>
								{copiedLink.copied ? 'Copied just now. ' : ''}Kody only stores a
								hash, so copy it before you leave this page.
							</p>
						</Stack>
					) : null}

					{links === undefined ? (
						inviteLinks.isError ? (
							<p role="status">Invite links could not load.</p>
						) : null
					) : links.length > 0 ? (
						<ul {...css(listCss)} data-testid="org-invite-links">
							{links.map((link, index) => (
								<li
									key={link.id}
									{...css(rowCss, index === 0 ? firstRowCss : undefined)}
									data-testid="org-invite-link"
									data-invite-link-id={link.id}
								>
									<span className={rowTextClass}>
										<span {...css(rowNameCss)}>
											{link.label?.trim() || `${link.roleLabel} link`}
										</span>
										<span className={smallMutedClass}>
											{`${link.roleLabel}${link.teamNames.length > 0 ? ` · ${link.teamNames.join(', ')}` : ''} · ${link.useCount}${link.maxUses != null ? ` / ${link.maxUses}` : ''} uses`}
											{link.lastUsedAt ? (
												<> · Last used {formatTimestampDate(link.lastUsedAt)}</>
											) : null}
											{' · '}Expires {formatTimestampDate(link.expiresAt)}
										</span>
										{link.allowedEmailDomains.length > 0 ? (
											<span className={smallMutedClass}>
												{`Domains ${link.allowedEmailDomains.join(', ')}`}
											</span>
										) : null}
									</span>
									<Inline gap="sm" align="center">
										<Badge>{link.roleLabel}</Badge>
										<Button
											type="button"
											disabled={pending}
											variant="ghost"
											size="sm"
											onClick={() => void revokeLink(link.id)}
										>
											{revokeMutation.isPending &&
											revokeMutation.variables?.linkId === link.id
												? 'Revoking…'
												: 'Revoke'}
										</Button>
									</Inline>
								</li>
							))}
						</ul>
					) : (
						<p className={smallMutedClass} data-testid="org-invite-links-empty">
							No active invite links.
						</p>
					)}

					{formOpen ? (
						<form
							data-testid="org-invite-link-form"
							{...css(stackCss('md'))}
							onSubmit={(event) => {
								event.preventDefault()
								void createLink()
							}}
						>
							<Inline gap="md" align="end">
								<Field label="Role">
									<Select
										ref={(node: HTMLSelectElement | null) => {
											if (node && pendingFocusRef.current === 'role') {
												pendingFocusRef.current = null
												node.focus()
											}
										}}
										value={role}
										aria-label="Invite link role"
										{...css(roleSelectCss)}
										onChange={(event) =>
											setRole(event.currentTarget.value as typeof role)
										}
									>
										{(['member', 'billing'] as const).map((value) => (
											<option key={value} value={value}>
												{orgRoleLabel(value)}
											</option>
										))}
									</Select>
								</Field>
								<Field label="Label (optional)" {...css(labelFieldCss)}>
									<Input
										value={label}
										autoComplete="off"
										placeholder="Engineering onboarding"
										onChange={(event) => setLabel(event.currentTarget.value)}
									/>
								</Field>
								<Field label="Expires in days">
									<Input
										value={days}
										inputMode="numeric"
										autoComplete="off"
										{...css(daysInputCss)}
										onChange={(event) => setDays(event.currentTarget.value)}
									/>
								</Field>
							</Inline>
							<details
								open={advancedOpen}
								onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
							>
								<summary {...css(summaryCss)}>
									Teams, domains, and use limit
								</summary>
								<Stack gap="md" {...css(detailsBodyCss)}>
									{teamOptions.isError ? (
										<p role="status">Teams could not load.</p>
									) : null}
									{teams.length > 0 ? (
										<fieldset {...teamFieldsetProps}>
											<span {...css(fieldLabelCss)}>Default teams</span>
											<p {...css(fieldDescriptionCss)}>
												People who join with this link are also added to these
												teams.
											</p>
											<ul {...css(teamListCss)}>
												{teams.map((team) => {
													const checked = selectedTeamIds.includes(team.id)
													return (
														<li key={team.id}>
															<label className={teamOptionClass}>
																<Checkbox
																	checked={checked}
																	onChange={() => toggleTeam(team.id)}
																/>
																<span>{team.name}</span>
															</label>
														</li>
													)
												})}
											</ul>
										</fieldset>
									) : null}
									<Field
										label="Allowed email domains"
										description="Leave blank to allow any verified email."
									>
										<Input
											value={domains}
											autoComplete="off"
											placeholder="example.com, partner.org"
											onChange={(event) =>
												setDomains(event.currentTarget.value)
											}
										/>
									</Field>
									<Field label="Max uses">
										<Input
											value={maxUses}
											inputMode="numeric"
											autoComplete="off"
											placeholder="Unlimited"
											onChange={(event) =>
												setMaxUses(event.currentTarget.value)
											}
										/>
									</Field>
								</Stack>
							</details>
							<p {...css(fieldDescriptionCss)}>
								Copy the link now. Kody only stores a hash, so you can&apos;t
								see it again later.
							</p>
							<div {...css(accountActionsCss)}>
								<Button
									type="submit"
									disabled={pending}
									variant="primary"
									data-testid="org-invite-link-copy"
								>
									{renderIcon('link', { size: '1.05rem' })}
									{creating ? 'Creating…' : 'Create and copy link'}
								</Button>
								<Button
									type="button"
									disabled={creating}
									variant="secondary"
									onClick={cancelForm}
								>
									Cancel
								</Button>
							</div>
						</form>
					) : null}
				</TabPanel>
				<TabPanel name="email" {...tabPanelProps}>
					{emailTabContent}
				</TabPanel>
			</Tabs>
		</AccountManagementPanel>
	)
}

const tabPanelProps = css(stackCss('md'), {
	'--padding-top': spacing.md,
})

const [smallMutedClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
	'--overflow-wrap': 'anywhere',
})()

const listCss: TokenamiProperties = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': 0,
	'--border': `1px solid ${colors.borderSubtle}`,
	'--border-radius': radius.md,
	'--overflow': 'hidden',
}

const rowCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--padding': `${spacing.sm} ${spacing.md}`,
	'--border-top': `1px solid ${colors.borderSubtle}`,
	'--min-width': '0',
}

const firstRowCss: TokenamiProperties = { '--border-top': '0' }

const [rowTextClass] = css.compose({
	'--flex': '1 1 12rem',
	'--min-width': '0',
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
})()

const rowNameCss: TokenamiProperties = {
	'--font-weight': typography.fontWeight.semibold,
	'--overflow-wrap': 'anywhere',
}

const roleSelectCss: TokenamiProperties = {
	'--width': 'auto',
	'--min-width': '8rem',
	'--mobile_min-width': 'min(100%, 8rem)',
	'--mobile_max-width': '100%',
}

const labelFieldCss: TokenamiProperties = {
	'--flex': '1 1 12rem',
	'--min-width': '0',
}

const daysInputCss: TokenamiProperties = { '--width': '6rem' }

const summaryCss: TokenamiProperties = {
	'--cursor': 'pointer',
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.sm,
	'--width': 'fit-content',
}

const detailsBodyCss: TokenamiProperties = { '--padding-top': spacing.md }

const teamFieldsetProps = css(fieldCss, {
	'--border': '0',
	'--margin': 0,
	'--padding': 0,
	'--min-width': '0',
})

const teamListCss: TokenamiProperties = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': spacing.xs,
}

const [teamOptionClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--font-size': 'var(--size_sm)',
})()

const copiedLinkCss: TokenamiProperties = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--flex-wrap': 'wrap',
	'--padding': spacing.md,
	'--border-radius': radius.card,
	'--border': `1.5px solid ${colors.border}`,
	'--background-color': colors.surface,
}

const copiedLinkCodeCss: TokenamiProperties = {
	'--flex': '1 1 12rem',
	'--min-width': '0',
	'--overflow-wrap': 'anywhere',
	'--font-family': typography.fontFamilyMono,
	'--font-size': typography.fontSize.sm,
}
