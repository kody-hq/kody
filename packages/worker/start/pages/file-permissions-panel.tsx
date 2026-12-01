/** @jsxImportSource @emotion/react */
import { Dialog } from '../components/dialog.tsx'
import { Tab, TabList, TabPanel, Tabs } from '../components/tabs.tsx'
import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { colors, spacing } from '#universal/styles/tokens.ts'
import {
	assetCacheControls,
	defaultFileAssetSettings,
	type FileAssetSettings,
} from '#universal/file-assets.ts'
import type { FileMetadata } from '#universal/files.ts'
import {
	filePermissionOptions,
	type FilePermission,
} from '#universal/file-permissions.ts'
import {
	workspacePageMediaType,
	workspaceDirectoryMediaType,
} from '#universal/workspace-page.ts'
import {
	readFilePermissions,
	configureFileAsset,
	createSignedFileAsset,
	changeFileCollaborator,
	revokeFileInvitation,
} from '#start/server/file-permissions'
import { manageWorkspaceFile, shareFile } from '#start/server/files'
import { setFilePublicLink } from '#start/server/public-files'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { Combobox } from '../components/combobox.tsx'
import { UserAvatar } from '../components/user-avatar.tsx'
import {
	ContextMenuSurface,
	ContextMenuButton,
} from '../components/context-menu-surface.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Input, Select } from '../components/input.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { Button } from '../components/button.tsx'
import { inlineCss, stackCss } from '../components/layout.tsx'
import { getButtonCss } from '#universal/styles/style-primitives.ts'

const panelSectionCss = {
	...stackCss('sm'),
	'&[hidden]': { display: 'none' },
}
const linkField = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	alignItems: 'center',
	gap: spacing.sm,
}
const linkInput = {
	width: 'auto',
	flex: '1 1 180px',
	minWidth: 0,
	textOverflow: 'ellipsis',
}
const presets = [
	{ value: 'read', label: 'Can view' },
	{ value: 'contribute', label: 'Can edit' },
	{ value: 'manage', label: 'Can manage' },
] as const
type Preset = (typeof presets)[number]['value']
function CustomAccess({
	label,
	permissions,
	disabled,
	onSave,
}: {
	label: string
	permissions: string[]
	disabled: boolean
	onSave: (permissions: FilePermission[]) => void
}) {
	const [selected, setSelected] = useState<FilePermission[]>(
		filePermissionOptions
			.filter((option) => permissions.includes(option.permission))
			.map((option) => option.permission),
	)
	return (
		<details css={{ gridColumn: '1 / -1', fontSize: 12 }}>
			<summary css={{ cursor: 'pointer', color: colors.textMuted }}>
				Custom permissions for {label}
			</summary>
			<fieldset
				disabled={disabled}
				aria-label={`Custom permissions for ${label}`}
				css={{
					border: 0,
					margin: `${spacing.sm} 0`,
					padding: 0,
					display: 'grid',
					gap: spacing.sm,
				}}
			>
				{filePermissionOptions.map((option) => (
					<label
						key={option.permission}
						css={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}
					>
						<Checkbox
							checked={selected.includes(option.permission)}
							onChange={(event) =>
								setSelected((current) =>
									event.target.checked
										? [...current, option.permission]
										: current.filter(
												(permission) => permission !== option.permission,
											),
								)
							}
						/>
						{option.label}
					</label>
				))}
				<Button
					type="button"
					variant="ghost"
					size="sm"
					disabled={!selected.includes('file:read')}
					onClick={() => onSave(selected)}
				>
					Save custom permissions
				</Button>
			</fieldset>
		</details>
	)
}
const inheritedGrantPreviewCount = 3
const collaboratorPreviewCount = 8

function InheritedGrantSummary({
	grants,
}: {
	grants: ReadonlyArray<{ label: string; preset?: string | null }>
}) {
	const [showAll, setShowAll] = useState(false)
	const labels = grants.map(
		(person) => `${person.label} (${person.preset ?? 'custom'})`,
	)
	const hidden = labels.length - inheritedGrantPreviewCount
	return (
		<p css={{ overflowWrap: 'anywhere' }}>
			{showAll || hidden <= 0
				? labels.join(', ')
				: `${labels.slice(0, inheritedGrantPreviewCount).join(', ')}, and ${hidden} more`}{' '}
			{hidden > 0 && !showAll ? (
				<Button variant="ghost" size="xs" onClick={() => setShowAll(true)}>
					Show all ({labels.length})
				</Button>
			) : null}
		</p>
	)
}

function AccessSelect({
	value,
	disabled,
	label,
	onChange,
}: {
	value: string
	disabled?: boolean
	label: string
	onChange: (value: Preset) => void
}) {
	return (
		<Select
			aria-label={label}
			value={value}
			disabled={disabled}
			css={{
				width: 'auto',
				minWidth: 130,
				maxWidth: '100%',
				padding: `${spacing.sm} ${spacing.xl} ${spacing.sm} ${spacing.sm}`,
				fontSize: 13,
			}}
			onChange={(event) => onChange(event.target.value as Preset)}
		>
			{!presets.some((option) => option.value === value) && (
				<option value={value}>Custom access</option>
			)}
			{presets.map((option) => (
				<option key={option.value} value={option.value}>
					{option.label}
				</option>
			))}
		</Select>
	)
}
export default function FilePermissionsPanel({
	item,
	orgSlug,
	onClose,
	onAccessChange,
}: {
	item: FileMetadata
	orgSlug: string
	onClose: () => void
	onAccessChange: () => void
}) {
	const query = useQuery({
		queryKey: ['file-permissions', orgSlug, item.id],
		queryFn: () => readFilePermissions({ data: { orgSlug, fileId: item.id } }),
		staleTime: 0,
	})
	const [busy, setBusy] = useState(false)
	const [showAllPeople, setShowAllPeople] = useState(false)
	const lock = useRef(false)
	const [error, setError] = useState('')
	const [recipient, setRecipient] = useState('')
	const [inviteEmail, setInviteEmail] = useState('')
	const [preset, setPreset] = useState<Preset>('read')
	const [inviteLink, setInviteLink] = useState('')
	const [publicLink, setPublicLink] = useState('')
	const [signedAssetLink, setSignedAssetLink] = useState('')
	const [assetDraft, setAssetDraft] = useState<Partial<FileAssetSettings>>({})
	const [copied, setCopied] = useState('')
	const [tab, setTab] = useState<'sharing' | 'details'>('sharing')
	const [confirmRotate, setConfirmRotate] = useState(false)
	async function mutate(work: () => Promise<unknown>) {
		if (lock.current) return
		lock.current = true
		setBusy(true)
		setError('')
		try {
			await work()
			await query.refetch({ throwOnError: true })
			onAccessChange()
		} catch (cause) {
			setError(
				cause instanceof Error
					? cause.message
					: 'Could not update access. Try again.',
			)
		} finally {
			lock.current = false
			setBusy(false)
		}
	}
	async function copy(value: string) {
		try {
			await navigator.clipboard.writeText(new URL(value, location.origin).href)
			setCopied(value)
		} catch {
			setError('Could not copy. Select the link below.')
		}
	}
	const data = query.data
	const restrictedParent = data?.ancestors.find((parent) => parent.restricted)
	const options = data?.direct?.options
	const recipientOptions = [
		{
			id: 'email',
			label: 'Invite by email',
			keywords: ['outside', 'external'],
		},
		...(!data?.personal && options?.everyone
			? [
					{
						id: `org:${options.everyone.orgId}`,
						label: 'Everyone in this organization',
						keywords: ['organization'],
					},
				]
			: []),
		...(options?.teams.map((team) => ({
			id: `team:${team.id}`,
			label: team.name,
			keywords: ['team'],
		})) ?? []),
		...(options?.members.flatMap((person) => {
			const label = person.displayName || person.username
			return label
				? [
						{
							id: `user:${person.userId}`,
							label,
							keywords: person.username ? [person.username] : [],
						},
					]
				: []
		}) ?? []),
	]
	const link =
		data?.publicLinkEnabled && !restrictedParent
			? (data.publicLink ?? publicLink)
			: ''
	const assetSettings = data?.assetSettings ?? defaultFileAssetSettings
	const publicAssetLink = link
		? `${link.replace('/shared-files/', '/shared-file-assets/')}/${item.id}?asset=1`
		: ''
	return (
		<Dialog
			open
			aria-label={`Details and permissions for ${item.name}`}
			onClose={onClose}
			size="md"
			placement="side"
			flush
		>
			<header
				css={{
					display: 'flex',
					alignItems: 'center',
					gap: spacing.md,
					padding: `${spacing.md} ${spacing.lg}`,
					borderBottom: `1px solid ${colors.border}`,
				}}
			>
				<div css={{ flex: 1, minWidth: 0 }}>
					<h2 css={{ margin: 0, fontSize: 17, overflowWrap: 'anywhere' }}>
						{item.name}
					</h2>
				</div>
				<Button
					variant="ghost"
					size="sm"
					iconOnly
					aria-label="Close details"
					onClick={onClose}
				>
					{renderIcon('close', { size: '16px' })}
				</Button>
			</header>
			<Tabs
				variant="underline"
				activeTab={tab}
				onActiveTabChange={(next) => setTab(next as typeof tab)}
				css={{
					display: 'flex',
					flexDirection: 'column',
					flex: 1,
					minHeight: 0,
				}}
			>
				<TabList
					aria-label="File settings"
					css={{ paddingInline: spacing.lg, flexShrink: 0 }}
				>
					<Tab name="sharing">Sharing</Tab>
					<Tab name="details">Details</Tab>
				</TabList>
				{/* One panel: both tabs share the loading, error, and saving states. */}
				<TabPanel
					name={tab}
					css={{
						overflowY: 'auto',
						minHeight: 0,
						flex: 1,
						padding: spacing.lg,
						display: 'grid',
						alignContent: 'start',
						gap: spacing.md,
						fontSize: 13,
						'& h3': {
							margin: 0,
							fontSize: 13,
							fontWeight: 650,
						},
						'& p': {
							margin: 0,
							color: colors.textMuted,
							fontSize: 12,
							lineHeight: 1.5,
						},
					}}
				>
					{query.isPending ? (
						<LoadingIndicator label="Loading permissions" />
					) : query.isError ? (
						<div role="alert">
							Could not load permissions.{' '}
							<Button
								variant="ghost"
								size="sm"
								onClick={() => void query.refetch()}
							>
								Retry
							</Button>
						</div>
					) : (
						data && (
							<>
								<section
									aria-label="File details"
									hidden={tab !== 'details'}
									css={panelSectionCss}
								>
									<dl
										css={{
											margin: 0,
											display: 'grid',
											gridTemplateColumns: '90px 1fr',
											gap: `${spacing.sm} ${spacing.md}`,
											'& dt': { color: colors.textMuted },
											'& dd': { margin: 0, overflowWrap: 'anywhere' },
										}}
									>
										<dt>Type</dt>
										<dd>
											{item.mediaType === workspacePageMediaType
												? 'Page'
												: item.mediaType === workspaceDirectoryMediaType
													? 'Folder'
													: item.name.includes('.')
														? `${item.name.split('.').at(-1)!.toUpperCase()} file`
														: 'File'}
										</dd>
										<dt>Modified</dt>
										<dd>{new Date(data.file.updatedAt).toLocaleString()}</dd>
										<dt>Location</dt>
										<dd>
											{data.ancestors.length ? (
												<SiteLink
													href={`/@${orgSlug}/-/files?file=${data.ancestors[0]!.id}`}
													onClick={onClose}
												>
													{data.ancestors[0]!.name}
												</SiteLink>
											) : (
												'Files'
											)}
										</dd>
									</dl>
								</section>

								{data.access.manage && (
									<section
										aria-label="People and teams"
										hidden={tab !== 'sharing'}
										css={{
											...panelSectionCss,
											gap: 0,
											borderBottom: `1px solid ${colors.border}`,
											paddingBottom: spacing.lg,
										}}
									>
										<h3>People &amp; teams</h3>
										{(showAllPeople
											? (data.direct?.collaborators ?? [])
											: (data.direct?.collaborators ?? []).slice(
													0,
													collaboratorPreviewCount,
												)
										).map((person) => (
											<div
												key={person.grantId}
												css={{
													display: 'grid',
													gridTemplateColumns: 'minmax(0, 1fr) auto auto',
													alignItems: 'center',
													gap: spacing.sm,
													paddingBlock: spacing.sm,
												}}
											>
												<div
													css={{
														display: 'flex',
														alignItems: 'center',
														gap: spacing.sm,
														minWidth: 0,
													}}
												>
													<UserAvatar
														displayName={person.displayName || person.label}
														avatarUrl={null}
														size={30}
													/>
													<div css={{ minWidth: 0 }}>
														<div
															title={person.displayName || person.label}
															css={{
																overflow: 'hidden',
																textOverflow: 'ellipsis',
																whiteSpace: 'nowrap',
															}}
														>
															{person.displayName || person.label}
														</div>
														<span
															css={{ color: colors.textMuted, fontSize: 11 }}
														>
															{person.kind === 'team'
																? 'Team'
																: person.kind === 'org'
																	? 'Organization'
																	: person.kind === 'outside'
																		? 'Outside collaborator'
																		: 'Member'}
															{person.expiresAt &&
																` · ${new Date(person.expiresAt).getTime() <= Date.now() ? 'Expired' : `Expires ${new Date(person.expiresAt).toLocaleDateString()}`}`}
														</span>
													</div>
												</div>
												<AccessSelect
													label={`Access for ${person.label}`}
													value={
														person.preset === 'use'
															? 'read'
															: (person.preset ?? 'custom')
													}
													disabled={busy}
													onChange={(next) =>
														void mutate(() =>
															changeFileCollaborator({
																data: {
																	orgSlug,
																	fileId: item.id,
																	subjectType: person.subjectType as
																		| 'org'
																		| 'team'
																		| 'user',
																	subjectId: person.subjectId,
																	preset: next,
																},
															}),
														)
													}
												/>
												<Button
													variant="ghost"
													size="sm"
													disabled={busy}
													aria-label={`Remove access for ${person.label}`}
													onClick={() =>
														void mutate(() =>
															changeFileCollaborator({
																data: {
																	orgSlug,
																	fileId: item.id,
																	subjectType: person.subjectType as
																		| 'org'
																		| 'team'
																		| 'user',
																	subjectId: person.subjectId,
																	preset: 'read',
																	remove: true,
																	grantId: person.grantId,
																},
															}),
														)
													}
												>
													×
												</Button>
												<CustomAccess
													key={person.grantId + person.permissions.join(',')}
													label={person.label}
													permissions={person.permissions}
													disabled={busy}
													onSave={(permissions) =>
														void mutate(() =>
															changeFileCollaborator({
																data: {
																	orgSlug,
																	fileId: item.id,
																	subjectType: person.subjectType as
																		| 'user'
																		| 'team'
																		| 'org',
																	subjectId: person.subjectId,
																	permissions,
																},
															}),
														)
													}
												/>
											</div>
										))}
										{!showAllPeople &&
										(data.direct?.collaborators.length ?? 0) >
											collaboratorPreviewCount ? (
											<Button
												variant="ghost"
												size="xs"
												css={{ justifySelf: 'start' }}
												onClick={() => setShowAllPeople(true)}
											>
												Show all ({data.direct?.collaborators.length})
											</Button>
										) : null}
										<form
											onSubmit={(event) => {
												event.preventDefault()
												void mutate(async () => {
													if (recipient.includes(':')) {
														const [subjectType, subjectId] =
															recipient.split(':')
														await changeFileCollaborator({
															data: {
																orgSlug,
																fileId: item.id,
																subjectType: subjectType as
																	| 'user'
																	| 'team'
																	| 'org',
																subjectId: subjectId!,
																preset,
															},
														})
													} else {
														const result = await shareFile({
															data: {
																orgSlug,
																fileId: item.id,
																email: inviteEmail,
																preset,
															},
														})
														if (!result.ok) throw new Error(result.message)
														setInviteLink(result.href)
													}
													setRecipient('')
													setInviteEmail('')
												})
											}}
											css={{
												...stackCss('sm'),
												paddingTop: spacing.sm,
											}}
										>
											{recipientOptions.length > 1 && (
												<Combobox
													id="file-permission-recipient"
													label="Person or team"
													hideLabel
													placeholder="Find people or teams"
													value={recipient}
													options={recipientOptions}
													disabled={busy}
													onChange={(value) =>
														setRecipient(value === 'email' ? '' : value)
													}
												/>
											)}
											{!recipient && (
												<Input
													aria-label="Collaborator email"
													type="email"
													placeholder="Email address"
													value={inviteEmail}
													disabled={busy}
													onChange={(event) =>
														setInviteEmail(event.target.value)
													}
													required
												/>
											)}
											<div
												css={{
													display: 'flex',
													flexWrap: 'wrap',
													gap: spacing.sm,
												}}
											>
												<AccessSelect
													label="New collaborator access"
													value={preset}
													disabled={busy}
													onChange={setPreset}
												/>
												<Button
													size="sm"
													css={{ marginLeft: 'auto' }}
													disabled={busy || (!recipient && !inviteEmail.trim())}
													type="submit"
												>
													{recipient ? 'Add' : 'Create invite'}
												</Button>
											</div>
										</form>
										{inviteLink && (
											<div css={[stackCss('sm'), { paddingTop: spacing.sm }]}>
												<div css={linkField}>
													<Input
														aria-label="Invitation link"
														readOnly
														value={new URL(inviteLink, location.origin).href}
														css={linkInput}
													/>
													<Button
														variant="ghost"
														size="sm"
														onClick={() => void copy(inviteLink)}
													>
														{copied === inviteLink
															? 'Copied'
															: 'Copy invitation link'}
													</Button>
												</div>
												<p>
													Send this link to the invited person. They must accept
													before receiving access.
												</p>
											</div>
										)}
										{data.invites.map((invite) => (
											<div
												key={invite.id}
												css={{
													display: 'flex',
													alignItems: 'center',
													gap: spacing.sm,
													paddingTop: spacing.md,
												}}
											>
												<div css={{ flex: 1 }}>
													{invite.invitee_email || invite.invitee_username}
													<div css={{ fontSize: 11, color: colors.textMuted }}>
														Pending invitation
													</div>
												</div>
												<Button
													variant="ghost"
													size="sm"
													disabled={busy}
													onClick={() =>
														void mutate(() =>
															revokeFileInvitation({
																data: {
																	orgSlug,
																	fileId: item.id,
																	inviteId: invite.id,
																},
															}),
														)
													}
												>
													Revoke
												</Button>
											</div>
										))}
									</section>
								)}
								<section
									aria-label="General access"
									hidden={tab !== 'sharing'}
									css={panelSectionCss}
								>
									<h3>General access</h3>
									<Select
										aria-label="General access"
										disabled={busy || !data.access.manage}
										value={data.file.accessMode ?? 'inherit'}
										css={{ width: '100%' }}
										onChange={(event) =>
											void mutate(async () => {
												const result = await manageWorkspaceFile({
													data: {
														orgSlug,
														input: {
															file_id: item.id,
															action: 'access',
															access_mode: event.target.value as
																| 'inherit'
																| 'restricted',
															expected_version: data.file.metadataVersion ?? 0,
															operation_id: crypto.randomUUID(),
														},
													},
												})
												if (!result.ok) throw new Error(result.message)
											})
										}
									>
										<option value="inherit">Inherit access</option>
										<option value="restricted">
											Only added people and teams
										</option>
									</Select>
									<p>
										{data.file.accessMode === 'restricted'
											? 'Only added people and teams can access this item and its contents.'
											: data.personal
												? data.file.parentId
													? 'Parent access and direct grants apply.'
													: 'Only you and people you add have access.'
												: 'Organization members can view by default. Parent grants also apply.'}{' '}
										{!data.personal &&
											data.file.accessMode === 'restricted' &&
											' Owners retain access.'}
									</p>
									{restrictedParent && (
										<p role="note">
											Access is also limited by{' '}
											<SiteLink
												href={`/@${orgSlug}/-/files?file=${restrictedParent.id}`}
												onClick={onClose}
											>
												{restrictedParent.name}
											</SiteLink>
											. A grant here cannot bypass that folder’s restrictions.
										</p>
									)}
								</section>
								{data.access.manage &&
									data.ancestors.some((parent) => parent.grants.length > 0) && (
										<section
											aria-label="Inherited access"
											hidden={tab !== 'sharing'}
											css={panelSectionCss}
										>
											<h3>Inherited access</h3>
											{data.ancestors
												.filter((parent) => parent.grants.length)
												.map((parent) => (
													<div key={parent.id} css={stackCss('xs')}>
														<SiteLink
															href={`/@${orgSlug}/-/files?file=${parent.id}`}
															onClick={onClose}
														>
															{parent.name}
														</SiteLink>
														<InheritedGrantSummary grants={parent.grants} />
													</div>
												))}
											<p>
												Change inherited access on its source. Restrictions
												above and below still apply.
											</p>
										</section>
									)}
								{data.access.manage && (
									<section
										aria-label="Public link"
										hidden={tab !== 'sharing'}
										css={{
											...panelSectionCss,
											borderTop: `1px solid ${colors.border}`,
											paddingTop: spacing.lg,
										}}
									>
										<h3>Public link</h3>
										<div
											css={{
												display: 'flex',
												alignItems: 'center',
												gap: spacing.sm,
											}}
										>
											<span css={{ flex: 1 }}>
												{restrictedParent
													? 'Blocked by parent'
													: data.publicLinkEnabled
														? 'Anyone with the link'
														: data.publicVia
															? 'Shared by parent'
															: 'Not public'}
											</span>
											{!link && (
												<Button
													variant="ghost"
													size="sm"
													disabled={busy || !!restrictedParent}
													onClick={() =>
														data.publicLinkEnabled
															? setConfirmRotate(true)
															: void mutate(async () => {
																	const result = await setFilePublicLink({
																		data: {
																			orgSlug,
																			fileId: item.id,
																			enabled: true,
																		},
																	})
																	setPublicLink(result.href ?? '')
																})
													}
												>
													{data.publicLinkEnabled
														? 'Replace link'
														: 'Create public link'}
												</Button>
											)}
											{data.publicLinkEnabled && (
												<Button
													variant="ghost"
													size="sm"
													disabled={busy}
													onClick={() =>
														void mutate(async () => {
															await setFilePublicLink({
																data: {
																	orgSlug,
																	fileId: item.id,
																	enabled: false,
																},
															})
															setPublicLink('')
														})
													}
												>
													Revoke
												</Button>
											)}
										</div>
										<p>
											{restrictedParent
												? 'Public access is limited by the parent folder.'
												: 'Visitors can view and download without signing in.'}
											{data.publicLinkEnabled && !link
												? ' Creating a replacement disables the old link.'
												: ''}
										</p>
										{data.publicVia && (
											<p>
												Also accessible through{' '}
												<SiteLink
													href={`/@${orgSlug}/-/files?file=${data.publicVia.id}`}
													onClick={onClose}
												>
													{data.publicVia.name}
												</SiteLink>
												’s public link.
											</p>
										)}
										{link && (
											<div css={linkField}>
												<Input
													aria-label="Public link URL"
													readOnly
													value={new URL(link, location.origin).href}
													css={linkInput}
												/>
												<Button
													variant="ghost"
													size="sm"
													onClick={() => void copy(link)}
												>
													{copied === link ? 'Copied' : 'Copy public link'}
												</Button>
											</div>
										)}
										{link && (
											<div css={inlineCss('sm')}>
												<Button
													href={link}
													target="_blank"
													rel="noreferrer"
													variant="ghost"
													size="sm"
												>
													Preview public view ↗
												</Button>
												<ContextMenuSurface
													resolve={() => [
														{
															id: 'replace',
															label: 'Replace public link',
															disabled: busy,
															run: () => setConfirmRotate(true),
														},
													]}
												>
													<ContextMenuButton
														label="Public link settings"
														css={getButtonCss({
															variant: 'ghost',
															size: 'sm',
															iconOnly: true,
														})}
													>
														•••
													</ContextMenuButton>
												</ContextMenuSurface>
											</div>
										)}
										{confirmRotate && (
											<div
												role="group"
												aria-label="Replace public link"
												css={{
													padding: spacing.md,
													background: colors.background,
													borderRadius: 6,
													...stackCss('sm'),
												}}
											>
												<p>The existing link will stop working.</p>
												<div css={inlineCss('sm')}>
													<Button
														variant="danger"
														size="sm"
														disabled={busy}
														onClick={() =>
															void mutate(async () => {
																const result = await setFilePublicLink({
																	data: {
																		orgSlug,
																		fileId: item.id,
																		enabled: true,
																	},
																})
																setPublicLink(result.href ?? '')
																setConfirmRotate(false)
															})
														}
													>
														Replace link
													</Button>
													<Button
														variant="secondary"
														size="sm"
														onClick={() => setConfirmRotate(false)}
													>
														Cancel
													</Button>
												</div>
											</div>
										)}
									</section>
								)}
								{data.access.manage &&
									item.mediaType !== workspaceDirectoryMediaType &&
									item.mediaType !== workspacePageMediaType && (
										<section
											aria-label="Asset URLs"
											hidden={tab !== 'sharing'}
											css={{
												...panelSectionCss,
												borderTop: `1px solid ${colors.border}`,
												paddingTop: spacing.lg,
											}}
										>
											<h3>Asset URLs</h3>
											{assetSettings.cacheControl !== 'no-store' && (
												<p css={{ color: colors.textMuted }}>
													Cached copies can remain available until their cache
													expires.
												</p>
											)}
											{publicAssetLink ? (
												<div css={linkField}>
													<Input
														css={linkInput}
														aria-label="Public asset URL"
														readOnly
														value={
															new URL(publicAssetLink, location.origin).href
														}
													/>
													<Button
														variant="ghost"
														size="sm"
														onClick={() => void copy(publicAssetLink)}
													>
														{copied === publicAssetLink
															? 'Copied'
															: 'Copy asset URL'}
													</Button>
												</div>
											) : (
												<p>Create a public link to get a public asset URL.</p>
											)}
											<form
												css={linkField}
												onSubmit={(event) => {
													event.preventDefault()
													void mutate(() =>
														configureFileAsset({
															data: {
																orgSlug,
																fileId: item.id,
																...assetSettings,
																...assetDraft,
															},
														}),
													)
												}}
											>
												<label>
													Public cache lifetime
													<Select
														name="cacheControl"
														disabled={busy}
														value={
															assetDraft.cacheControl ??
															assetSettings.cacheControl
														}
														onChange={(event) => {
															const value = event.currentTarget.value
															const cacheControl = assetCacheControls.find(
																(entry) => entry === value,
															)
															if (cacheControl)
																setAssetDraft((draft) => ({
																	...draft,
																	cacheControl,
																}))
														}}
													>
														<option value="no-store">Do not cache</option>
														<option value="public, max-age=60">1 minute</option>
														<option value="public, max-age=300">
															5 minutes
														</option>
														<option value="public, max-age=3600">1 hour</option>
													</Select>
												</label>
												<label>
													Content disposition
													<Select
														name="disposition"
														disabled={busy}
														value={
															assetDraft.disposition ??
															assetSettings.disposition
														}
														onChange={(event) => {
															const disposition = event.currentTarget.value
															if (
																disposition === 'inline' ||
																disposition === 'attachment'
															)
																setAssetDraft((draft) => ({
																	...draft,
																	disposition,
																}))
														}}
													>
														<option value="inline">
															Display when supported
														</option>
														<option value="attachment">Download</option>
													</Select>
												</label>
												<Button variant="ghost" size="sm" disabled={busy}>
													Save asset settings
												</Button>
											</form>
											<form
												css={linkField}
												onSubmit={(event) => {
													event.preventDefault()
													const minutes = Number(
														new FormData(event.currentTarget).get('minutes'),
													)
													void mutate(async () => {
														const result = await createSignedFileAsset({
															data: { orgSlug, fileId: item.id, minutes },
														})
														setSignedAssetLink(result.href)
													})
												}}
											>
												<label>
													Signed URL expires in
													<Select
														name="minutes"
														disabled={busy}
														defaultValue="60"
													>
														<option value="15">15 minutes</option>
														<option value="60">1 hour</option>
														<option value="1440">24 hours</option>
													</Select>
												</label>
												<Button variant="ghost" size="sm" disabled={busy}>
													Create signed URL
												</Button>
											</form>
											{signedAssetLink && (
												<div css={linkField}>
													<Input
														css={linkInput}
														aria-label="Signed asset URL"
														readOnly
														value={
															new URL(signedAssetLink, location.origin).href
														}
													/>
													<Button
														variant="ghost"
														size="sm"
														onClick={() => void copy(signedAssetLink)}
													>
														{copied === signedAssetLink
															? 'Copied'
															: 'Copy signed URL'}
													</Button>
												</div>
											)}
										</section>
									)}
							</>
						)
					)}
					{error && (
						<p
							role="alert"
							css={{
								color: colors.danger,
								overflowWrap: 'anywhere',
								margin: 0,
							}}
						>
							{error}
						</p>
					)}
					{busy && <LoadingIndicator inline label="Saving permissions" />}
				</TabPanel>
			</Tabs>
			<footer
				css={{
					display: 'flex',
					gap: spacing.sm,
					justifyContent: 'space-between',
					alignItems: 'center',
					padding: `${spacing.md} ${spacing.lg}`,
					borderTop: `1px solid ${colors.border}`,
					flexShrink: 0,
				}}
			>
				<Button
					variant="ghost"
					size="sm"
					onClick={() => void copy(`/@${orgSlug}/-/files?file=${item.id}`)}
				>
					{copied === `/@${orgSlug}/-/files?file=${item.id}`
						? 'Copied'
						: 'Copy internal link'}
				</Button>
				<Button size="sm" onClick={onClose}>
					Done
				</Button>
			</footer>
		</Dialog>
	)
}
