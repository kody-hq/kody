/** @jsxImportSource @emotion/react */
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
	mq,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import type { CSSObject } from '@emotion/react'
import { useQuery, type QueryKey } from '@tanstack/react-query'
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { useInviteHandoff } from '../use-invite-handoff.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	AccountManagementMessage,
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

// The one-time URL belongs to this Members page, including visits to a pending invite.
export function useMemberInviteLinks(slug: string, canManage: boolean) {
	const { actorKey } = useMatchedPageScope()
	const [activeTab, setActiveTab] = useState<'link' | 'email'>('email')
	const { observeSection, shouldLoad } = usePageSectionVisibility()
	const inviteLinks = useQuery({
		...memberInviteLinksQuery(actorKey, { slug }),
		enabled: canManage && activeTab === 'link' && shouldLoad,
	})
	const links = inviteLinks.data
	const [copiedLink, setCopiedLink] = useInviteHandoff<{
		id: string
		url: string
		copied: boolean
	}>(links)

	return {
		activeTab,
		setActiveTab,
		observeSection,
		links,
		isError: inviteLinks.isError,
		copiedLink,
		setCopiedLink,
	}
}

export function OrgMembersInviteLinks({
	inviteLinks,
	slug,
	queryKey,
	emailTabContent,
}: {
	inviteLinks: ReturnType<typeof useMemberInviteLinks>
	slug: string
	queryKey: QueryKey
	emailTabContent: ReactNode
}) {
	const {
		activeTab,
		setActiveTab,
		observeSection,
		links,
		copiedLink,
		setCopiedLink,
	} = inviteLinks
	const [message, setMessage] = useState<{
		text: string
		tone: 'info' | 'error'
	} | null>(null)
	function onMessage(text: string, tone: 'info' | 'error') {
		setMessage(text ? { text, tone } : null)
	}
	const [formOpen, setFormOpen] = useState(false)
	const [advancedOpen, setAdvancedOpen] = useState(false)
	const { actorKey } = useMatchedPageScope()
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

	const roleSelectRef = useCallback((node: HTMLSelectElement | null) => {
		if (!node || pendingFocusRef.current !== 'role') return
		node.focus()
		let cancelled = false
		queueMicrotask(() => {
			if (!cancelled && pendingFocusRef.current === 'role') {
				pendingFocusRef.current = null
			}
		})
		return () => {
			cancelled = true
		}
	}, [])

	const openCreateButtonRef = useCallback((node: HTMLButtonElement | null) => {
		if (!node || pendingFocusRef.current !== 'open-create') return
		node.focus()
		let cancelled = false
		queueMicrotask(() => {
			if (!cancelled && pendingFocusRef.current === 'open-create') {
				pendingFocusRef.current = null
			}
		})
		return () => {
			cancelled = true
		}
	}, [])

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
						ref={openCreateButtonRef}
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
			{message ? (
				<AccountManagementMessage tone={message.tone}>
					{message.text}
				</AccountManagementMessage>
			) : null}
			<Tabs
				variant="underline"
				activeTab={activeTab}
				onActiveTabChange={(tab) => setActiveTab(tab as 'link' | 'email')}
			>
				<TabList aria-label="Invite method">
					<Tab name="email">Email or username</Tab>
					<Tab name="link">Invite link</Tab>
				</TabList>
				<TabPanel name="link" css={tabPanelCss} ref={observeSection}>
					{copiedLink ? (
						<Stack gap="xs">
							<div css={copiedLinkCss} data-testid="invite-link-url">
								<code css={copiedLinkCodeCss}>{copiedLink.url}</code>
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
							<p css={smallMutedCss}>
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
						<ul css={listCss} data-testid="org-invite-links">
							{links.map((link, index) => (
								<li
									key={link.id}
									css={[rowCss, index === 0 ? firstRowCss : null]}
									data-testid="org-invite-link"
									data-invite-link-id={link.id}
								>
									<span css={rowTextCss}>
										<span css={rowNameCss}>
											{link.label?.trim() || `${link.roleLabel} link`}
										</span>
										<span css={smallMutedCss}>
											{`${link.roleLabel}${link.teamNames.length > 0 ? ` · ${link.teamNames.join(', ')}` : ''} · ${link.useCount}${link.maxUses != null ? ` / ${link.maxUses}` : ''} uses`}
											{link.lastUsedAt ? (
												<> · Last used {formatTimestampDate(link.lastUsedAt)}</>
											) : null}
											{' · '}Expires {formatTimestampDate(link.expiresAt)}
										</span>
										{link.allowedEmailDomains.length > 0 ? (
											<span css={smallMutedCss}>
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
											pending={
												revokeMutation.isPending &&
												revokeMutation.variables?.linkId === link.id
											}
											pendingLabel="Revoking…"
										>
											Revoke
										</Button>
									</Inline>
								</li>
							))}
						</ul>
					) : (
						<p css={smallMutedCss} data-testid="org-invite-links-empty">
							No active invite links.
						</p>
					)}

					{formOpen ? (
						<form
							data-testid="org-invite-link-form"
							css={stackCss('md')}
							onSubmit={(event) => {
								event.preventDefault()
								void createLink()
							}}
						>
							<Inline gap="md" align="end">
								<Field label="Role">
									<Select
										ref={roleSelectRef}
										value={role}
										aria-label="Invite link role"
										css={roleSelectCss}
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
								<Field label="Label (optional)" css={labelFieldCss}>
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
										css={daysInputCss}
										onChange={(event) => setDays(event.currentTarget.value)}
									/>
								</Field>
							</Inline>
							<details
								open={advancedOpen}
								onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
							>
								<summary css={summaryCss}>
									Teams, domains, and use limit
								</summary>
								<Stack gap="md" css={detailsBodyCss}>
									{teamOptions.isError ? (
										<p role="status">Teams could not load.</p>
									) : null}
									{teams.length > 0 ? (
										<fieldset css={teamFieldsetCss}>
											<span css={fieldLabelCss}>Default teams</span>
											<p css={fieldDescriptionCss}>
												People who join with this link are also added to these
												teams.
											</p>
											<ul css={teamListCss}>
												{teams.map((team) => {
													const checked = selectedTeamIds.includes(team.id)
													return (
														<li key={team.id}>
															<label css={teamOptionCss}>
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
							<p css={fieldDescriptionCss}>
								Copy the link now. Kody only stores a hash, so you can&apos;t
								see it again later.
							</p>
							<div css={accountActionsCss}>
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
				<TabPanel name="email" css={tabPanelCss}>
					{emailTabContent}
				</TabPanel>
			</Tabs>
		</AccountManagementPanel>
	)
}

const tabPanelCss: CSSObject = {
	...stackCss('md'),
	paddingTop: spacing.md,
}

const smallMutedCss: CSSObject = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
	overflowWrap: 'anywhere',
}

const listCss: CSSObject = {
	listStyle: 'none',
	margin: 0,
	padding: 0,
	display: 'grid',
	gap: 0,
	border: `1px solid ${colors.borderSubtle}`,
	borderRadius: radius.md,
	overflow: 'hidden',
}

const rowCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'center',
	gap: spacing.sm,
	padding: `${spacing.sm} ${spacing.md}`,
	borderTop: `1px solid ${colors.borderSubtle}`,
	minWidth: 0,
}

const firstRowCss: CSSObject = {
	borderTop: 0,
}

const rowTextCss: CSSObject = {
	flex: '1 1 12rem',
	minWidth: 0,
	display: 'grid',
	gap: spacing.xs,
}

const rowNameCss: CSSObject = {
	fontWeight: typography.fontWeight.semibold,
	overflowWrap: 'anywhere',
}

const roleSelectCss: CSSObject = {
	width: 'auto',
	minWidth: '8rem',
	[mq.mobile]: {
		minWidth: 'min(100%, 8rem)',
		maxWidth: '100%',
	},
}

const labelFieldCss: CSSObject = {
	flex: '1 1 12rem',
	minWidth: 0,
}

const daysInputCss: CSSObject = {
	width: '6rem',
}

const summaryCss: CSSObject = {
	cursor: 'pointer',
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
	width: 'fit-content',
}

const detailsBodyCss: CSSObject = {
	paddingTop: spacing.md,
}

const teamFieldsetCss: CSSObject = {
	...fieldCss,
	border: 0,
	margin: 0,
	padding: 0,
	minWidth: 0,
}

const teamListCss: CSSObject = {
	listStyle: 'none',
	margin: 0,
	padding: 0,
	display: 'grid',
	gap: spacing.xs,
}

const teamOptionCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	fontSize: typography.fontSize.sm,
}

const copiedLinkCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	flexWrap: 'wrap',
	padding: spacing.md,
	borderRadius: radius.card,
	border: `1.5px solid ${colors.border}`,
	backgroundColor: colors.surface,
}

const copiedLinkCodeCss: CSSObject = {
	flex: '1 1 12rem',
	minWidth: 0,
	overflowWrap: 'anywhere',
	fontFamily: typography.fontFamilyMono,
	fontSize: typography.fontSize.sm,
}
