import { css, type TokenamiProperties } from '@tokenami/css'
import { Dialog } from '../components/dialog.tsx'
import { Tab, TabList, TabPanel, Tabs } from '../components/tabs.tsx'
import { useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'

import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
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
import { SiteLink } from '../components/site-link.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Field } from '../components/field.tsx'
import { Input, Select } from '../components/input.tsx'
import { Checkbox, Switch } from '../components/choice-controls.tsx'
import { Button } from '../components/button.tsx'
import { inlineCss, stackCss } from '../components/layout.tsx'

const [headingClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_sm)',
	'--font-weight': 'var(--weight_semibold)',
})()
const [mutedClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
	'--line-height': 1.5,
	'--overflow-wrap': 'anywhere',
})()
const groupProps = css(stackCss('sm'), {
	'--border-top': `1px solid ${colors.borderSubtle}`,
	'--padding-top': spacing.md,
})
const disclosureCss: TokenamiProperties = {
	'--font-size': typography.fontSize.sm,
	'--{&>summary}_cursor': 'pointer',
	'--{&[open]>summary}_margin-bottom': spacing.sm,
}
/** Combobox input changes that mean the person edited or cleared the text. */
const recipientEditReasons = new Set([
	'input-change',
	'input-clear',
	'clear-press',
])
const [rowClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) auto',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
})()
const linkInputCss: TokenamiProperties = {
	'--width': 'auto',
	'--flex': '1 1 180px',
	'--min-width': '0',
	'--text-overflow': 'ellipsis',
}
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const presets = [
	{ value: 'read', label: 'Can view' },
	{ value: 'contribute', label: 'Can edit' },
	{ value: 'manage', label: 'Can manage' },
] as const
type Preset = (typeof presets)[number]['value']
type SubjectType = 'org' | 'team' | 'user'
const collaboratorPreviewCount = 8

function presetLabel(preset: string | null | undefined) {
	const value = preset === 'use' ? 'read' : preset
	return (
		presets.find((option) => option.value === value)?.label ?? 'Custom access'
	)
}

function kindLabel(kind: string) {
	return kind === 'team'
		? 'Team'
		: kind === 'org'
			? 'Organization'
			: kind === 'outside'
				? 'Outside collaborator'
				: 'Member'
}

function grantCountLabel(grants: ReadonlyArray<{ kind: string }>) {
	const count = grants.length
	if (grants.every((grant) => grant.kind !== 'team' && grant.kind !== 'org'))
		return count === 1 ? '1 person' : `${count} people`
	return count === 1 ? '1 grant' : `${count} people and teams`
}

function AccessSelect({
	value,
	disabled,
	label,
	onChange,
	children,
}: {
	value: string
	disabled?: boolean
	label: string
	onChange: (value: string) => void
	children?: ReactNode
}) {
	return (
		<Select
			aria-label={label}
			value={value}
			disabled={disabled}
			{...css({
				'--width': 'auto',
				'--min-width': '130px',
				'--max-width': '100%',
				'--padding': `${spacing.sm} ${spacing.xl} ${spacing.sm} ${spacing.sm}`,
				'--font-size': typography.fontSize.sm,
			})}
			onChange={(event) => onChange(event.target.value)}
		>
			{!presets.some((option) => option.value === value) && (
				<option value={value}>Custom access</option>
			)}
			{presets.map((option) => (
				<option key={option.value} value={option.value}>
					{option.label}
				</option>
			))}
			{children}
		</Select>
	)
}

function CustomPermissions({
	label,
	selected,
	disabled,
	onSelectedChange,
	onSave,
	onCancel,
}: {
	label: string
	selected: Array<FilePermission>
	disabled: boolean
	onSelectedChange: (permissions: Array<FilePermission>) => void
	onSave: (permissions: Array<FilePermission>) => void
	onCancel: () => void
}) {
	return (
		<fieldset
			disabled={disabled}
			aria-label={`Custom permissions for ${label}`}
			{...css(stackCss('sm'), {
				'--border': '0',
				'--margin': 0,
				'--padding': 0,
			})}
		>
			<div {...css(inlineCss('md'))}>
				{filePermissionOptions.map((option) => (
					<label key={option.permission} {...css(inlineCss('xs'))}>
						<Checkbox
							checked={selected.includes(option.permission)}
							onChange={(event) =>
								onSelectedChange(
									event.target.checked
										? [...selected, option.permission]
										: selected.filter(
												(permission) => permission !== option.permission,
											),
								)
							}
						/>
						{option.label}
					</label>
				))}
			</div>
			<div {...css(inlineCss('sm'))}>
				<Button
					type="button"
					variant="secondary"
					size="sm"
					disabled={!selected.includes('file:read')}
					onClick={() => onSave(selected)}
				>
					Save custom permissions
				</Button>
				<Button type="button" variant="ghost" size="sm" onClick={onCancel}>
					Cancel
				</Button>
			</div>
		</fieldset>
	)
}

function CopyField({
	label,
	value,
	copyLabel,
	copied,
	onCopy,
	children,
}: {
	label: string
	value: string
	copyLabel: string
	copied: boolean
	onCopy: () => void
	children?: ReactNode
}) {
	return (
		<div {...css(inlineCss('sm'))}>
			<Input
				aria-label={label}
				readOnly
				value={new URL(value, location.origin).href}
				{...css(linkInputCss)}
			/>
			<Button
				type="button"
				variant="secondary"
				size="sm"
				aria-label={copied ? undefined : copyLabel}
				onClick={onCopy}
			>
				{copied ? 'Copied' : 'Copy'}
			</Button>
			{children}
		</div>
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
	const [recipientText, setRecipientText] = useState('')
	const [recipientKey, setRecipientKey] = useState(0)
	const [preset, setPreset] = useState<Preset>('read')
	const [customFor, setCustomFor] = useState('')
	const [customDraft, setCustomDraft] = useState<Array<FilePermission>>([])
	const [inviteLink, setInviteLink] = useState('')
	const [publicLink, setPublicLink] = useState('')
	const [signedAssetLink, setSignedAssetLink] = useState('')
	const [assetDraft, setAssetDraft] = useState<Partial<FileAssetSettings>>({})
	const [copied, setCopied] = useState('')
	const [tab, setTab] = useState<'sharing' | 'details'>('sharing')
	const [confirmRotate, setConfirmRotate] = useState(false)
	async function mutate(work: () => Promise<unknown>) {
		if (lock.current) return false
		lock.current = true
		setBusy(true)
		setError('')
		try {
			await work()
			await query.refetch({ throwOnError: true })
			onAccessChange()
			return true
		} catch (cause) {
			setError(
				cause instanceof Error
					? cause.message
					: 'Could not update access. Try again.',
			)
			return false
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
	function changeCollaborator(
		data: Omit<
			Parameters<typeof changeFileCollaborator>[0]['data'],
			'orgSlug' | 'fileId'
		>,
	) {
		return mutate(() =>
			changeFileCollaborator({ data: { orgSlug, fileId: item.id, ...data } }),
		)
	}
	function setPublic(enabled: boolean) {
		void mutate(async () => {
			const result = await setFilePublicLink({
				data: { orgSlug, fileId: item.id, enabled },
			})
			setPublicLink(enabled ? (result.href ?? '') : '')
			setConfirmRotate(false)
		})
	}
	const data = query.data
	const restrictedParent = data?.ancestors.find((parent) => parent.restricted)
	const options = data?.direct?.options
	const collaborators = data?.direct?.collaborators ?? []
	const typedEmail = recipientText.trim()
	const inviteEmail = recipient.startsWith('email:')
		? recipient.slice('email:'.length)
		: emailPattern.test(typedEmail)
			? typedEmail
			: ''
	const recipientOptions = [
		...(inviteEmail
			? [
					{
						id: `email:${inviteEmail}`,
						label: `Invite ${inviteEmail}`,
						keywords: [inviteEmail],
					},
				]
			: []),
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
	const shareTarget = recipient || (inviteEmail ? `email:${inviteEmail}` : '')
	const publicOn = Boolean(data?.publicLinkEnabled)
	const link = publicOn ? (data?.publicLink ?? publicLink) : ''
	const servingLink = restrictedParent ? '' : link
	const assetSettings = data?.assetSettings ?? defaultFileAssetSettings
	const publicAssetLink = servingLink
		? `${servingLink.replace('/shared-files/', '/shared-file-assets/')}/${item.id}?asset=1`
		: ''
	const parentName = data?.ancestors[0]?.name ?? 'Files'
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
				{...css({
					'--display': 'flex',
					'--align-items': 'center',
					'--gap': spacing.md,
					'--padding': `${spacing.md} ${spacing.lg}`,
					'--border-bottom': `1px solid ${colors.border}`,
				})}
			>
				<div {...css({ '--flex': 1, '--min-width': '0' })}>
					<h2
						{...css({
							'--margin': 0,
							'--font-size': typography.fontSize.lg,
							'--overflow-wrap': 'anywhere',
						})}
					>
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
				{...css({
					'--display': 'flex',
					'--flex-direction': 'column',
					'--flex': 1,
					'--min-height': '0',
				})}
			>
				<TabList
					aria-label="File settings"
					{...css({ '--padding-inline': spacing.lg, '--flex-shrink': 0 })}
				>
					<Tab name="sharing">Sharing</Tab>
					<Tab name="details">Details</Tab>
				</TabList>
				{/* One panel: both tabs share the loading, error, and saving states. */}
				<TabPanel
					name={tab}
					{...css({
						'--overflow-y': 'auto',
						'--min-height': '0',
						'--flex': 1,
						'--padding': spacing.md,
						'--display': 'grid',
						'--align-content': 'start',
						'--gap': spacing.md,
						'--font-size': typography.fontSize.sm,
					})}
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
					) : !data ? null : tab === 'details' ? (
						<dl
							aria-label="File details"
							{...css({
								'--margin': 0,
								'--display': 'grid',
								'--grid-template-columns': 'max-content minmax(0, 1fr)',
								'--gap': `${spacing.sm} ${spacing.lg}`,
								'--{&_dt}_color': colors.textMuted,
								'--{&_dd}_margin': 0,
								'--{&_dd}_overflow-wrap': 'anywhere',
							})}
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
					) : (
						<>
							<section aria-label="Who has access" {...css(stackCss('sm'))}>
								<h3 className={headingClass}>Who has access</h3>
								<Select
									aria-label="General access"
									disabled={busy || !data.access.manage}
									value={data.file.accessMode ?? 'inherit'}
									{...css({ '--width': '100%' })}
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
									<option value="inherit">
										Inherit access from {parentName}
									</option>
									<option value="restricted">
										Only people and teams added here
									</option>
								</Select>
								<p className={mutedClass}>
									{data.file.accessMode === 'restricted'
										? data.personal
											? 'Only people and teams added here can access this item and its contents.'
											: 'Only people and teams added here can access this item and its contents. Owners retain access.'
										: data.personal
											? data.file.parentId
												? 'Parent access and direct grants apply.'
												: 'Only you and people you add have access.'
											: 'Organization members can view by default. Parent grants also apply.'}
								</p>
								{restrictedParent && (
									<p role="note" className={mutedClass}>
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
								{data.access.manage && collaborators.length > 0 && (
									<ul
										aria-label="People and teams"
										{...css(stackCss('sm'), {
											'--list-style': 'none',
											'--margin': 0,
											'--padding': spacing.sm,
											'--border': `1px solid ${colors.borderSubtle}`,
											'--border-radius': radius.md,
										})}
									>
										{(showAllPeople
											? collaborators
											: collaborators.slice(0, collaboratorPreviewCount)
										).map((person) => {
											const name = person.displayName || person.label
											const subjectType = person.subjectType as SubjectType
											return (
												<li key={person.grantId} {...css(stackCss('sm'))}>
													<div className={rowClass}>
														<div
															{...css({
																'--display': 'flex',
																'--align-items': 'center',
																'--gap': spacing.sm,
																'--min-width': '0',
															})}
														>
															<UserAvatar
																displayName={name}
																avatarUrl={person.avatarUrl}
																size={32}
															/>
															<div {...css({ '--min-width': '0' })}>
																<div
																	title={name}
																	{...css({
																		'--overflow': 'hidden',
																		'--text-overflow': 'ellipsis',
																		'--white-space': 'nowrap',
																	})}
																>
																	{name}
																</div>
																<div className={mutedClass}>
																	{kindLabel(person.kind)}
																	{person.expiresAt &&
																		`, ${new Date(person.expiresAt).getTime() <= Date.now() ? 'expired' : `expires ${new Date(person.expiresAt).toLocaleDateString()}`}`}
																</div>
															</div>
														</div>
														<div
															{...css({
																'--display': 'flex',
																'--align-items': 'center',
																'--gap': spacing.xs,
															})}
														>
															<AccessSelect
																label={`Access for ${person.label}`}
																value={
																	person.preset === 'use'
																		? 'read'
																		: (person.preset ?? 'custom')
																}
																disabled={busy}
																onChange={(next) => {
																	if (next === 'customize') {
																		setCustomFor(person.grantId)
																		setCustomDraft(
																			filePermissionOptions
																				.filter((option) =>
																					person.permissions.includes(
																						option.permission,
																					),
																				)
																				.map((option) => option.permission),
																		)
																		return
																	}
																	void changeCollaborator({
																		subjectType,
																		subjectId: person.subjectId,
																		preset: next as Preset,
																	})
																}}
															>
																<option value="customize">
																	Custom permissions
																</option>
															</AccessSelect>
															<Button
																type="button"
																variant="ghost"
																size="sm"
																iconOnly
																aria-label={`Remove access for ${person.label}`}
																disabled={busy}
																onClick={() =>
																	void changeCollaborator({
																		subjectType,
																		subjectId: person.subjectId,
																		preset: 'read',
																		remove: true,
																		grantId: person.grantId,
																	})
																}
															>
																{renderIcon('close', { size: '14px' })}
															</Button>
														</div>
													</div>
													{customFor === person.grantId && (
														<CustomPermissions
															label={person.label}
															selected={customDraft}
															disabled={busy}
															onSelectedChange={setCustomDraft}
															onCancel={() => setCustomFor('')}
															onSave={(permissions) =>
																void changeCollaborator({
																	subjectType,
																	subjectId: person.subjectId,
																	permissions,
																}).then((saved) => {
																	if (saved) setCustomFor('')
																})
															}
														/>
													)}
												</li>
											)
										})}
										{!showAllPeople &&
										collaborators.length > collaboratorPreviewCount ? (
											<li>
												<Button
													variant="ghost"
													size="xs"
													onClick={() => setShowAllPeople(true)}
												>
													Show all ({collaborators.length})
												</Button>
											</li>
										) : null}
									</ul>
								)}
								{data.access.manage &&
									data.ancestors
										.filter((parent) => parent.grants.length)
										.map((parent) => (
											<details key={parent.id} {...css(disclosureCss)}>
												<summary {...css({ '--color': colors.textMuted })}>
													Inherited from {parent.name} (
													{grantCountLabel(parent.grants)})
												</summary>
												<div {...css(stackCss('sm'))}>
													<ul
														{...css(stackCss('xs'), {
															'--list-style': 'none',
															'--margin': 0,
															'--padding': 0,
														})}
													>
														{parent.grants.map((grant) => (
															<li key={grant.grantId} className={rowClass}>
																<span
																	{...css({
																		'--overflow': 'hidden',
																		'--text-overflow': 'ellipsis',
																		'--white-space': 'nowrap',
																	})}
																>
																	{grant.displayName || grant.label}
																</span>
																<span className={mutedClass}>
																	{presetLabel(grant.preset)}
																</span>
															</li>
														))}
													</ul>
													<p className={mutedClass}>
														Change inherited access on{' '}
														<SiteLink
															href={`/@${orgSlug}/-/files?file=${parent.id}`}
															onClick={onClose}
														>
															{parent.name}
														</SiteLink>
														. Restrictions above and below still apply.
													</p>
												</div>
											</details>
										))}
								{data.access.manage && (
									<form
										aria-label="Add people"
										{...css(inlineCss('sm', 'end'))}
										onSubmit={(event) => {
											event.preventDefault()
											const target = shareTarget
											if (!target) return
											void mutate(async () => {
												if (target.startsWith('email:')) {
													const result = await shareFile({
														data: {
															orgSlug,
															fileId: item.id,
															email: target.slice('email:'.length),
															preset,
														},
													})
													if (!result.ok) throw new Error(result.message)
													setInviteLink(result.href)
												} else {
													const [subjectType, ...rest] = target.split(':')
													await changeFileCollaborator({
														data: {
															orgSlug,
															fileId: item.id,
															subjectType: subjectType as SubjectType,
															subjectId: rest.join(':'),
															preset,
														},
													})
												}
												setRecipient('')
												setRecipientText('')
												setRecipientKey((key) => key + 1)
											})
										}}
									>
										<div
											{...css({ '--flex': '1 1 180px', '--min-width': '0' })}
										>
											<Combobox
												key={recipientKey}
												id="file-permission-recipient"
												label="Add people"
												placeholder="Name, team, or email"
												value={recipient}
												options={recipientOptions}
												disabled={busy}
												onChange={setRecipient}
												onInputValueChange={(value, reason) => {
													setRecipientText(value)
													if (recipientEditReasons.has(reason)) setRecipient('')
												}}
											/>
										</div>
										<AccessSelect
											label="Access for new person"
											value={preset}
											disabled={busy}
											onChange={(next) => setPreset(next as Preset)}
										/>
										<Button
											type="submit"
											variant="primary"
											size="sm"
											disabled={busy || !shareTarget}
										>
											Share
										</Button>
									</form>
								)}
								{inviteLink && (
									<div {...css(stackCss('xs'))}>
										<CopyField
											label="Invitation link"
											value={inviteLink}
											copyLabel="Copy invitation link"
											copied={copied === inviteLink}
											onCopy={() => void copy(inviteLink)}
										/>
										<p className={mutedClass}>
											Send this link to the invited person. They must accept
											before receiving access.
										</p>
									</div>
								)}
								{data.access.manage &&
									data.invites.map((invite) => {
										const invitee =
											invite.invitee_email || invite.invitee_username
										return (
											<div key={invite.id} className={rowClass}>
												<span className={mutedClass}>Pending: {invitee}</span>
												<Button
													variant="ghost"
													size="xs"
													disabled={busy}
													aria-label={`Revoke invitation for ${invitee}`}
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
										)
									})}
							</section>
							{data.access.manage && (
								<section aria-label="Links" {...groupProps}>
									<h3 className={headingClass}>Links</h3>
									<div className={rowClass}>
										<div {...css(stackCss('xs'))}>
											<span
												{...css({
													'--font-weight': typography.fontWeight.semibold,
												})}
											>
												Public link
											</span>
											<span className={mutedClass}>
												{!restrictedParent
													? 'Anyone with the link can view'
													: publicOn
														? `This link cannot serve requests while ${restrictedParent.name} only allows people and teams added there. Turn it off to revoke it.`
														: `Blocked because ${restrictedParent.name} only allows people and teams added there`}
											</span>
										</div>
										<Switch
											aria-label="Public link"
											checked={publicOn}
											disabled={busy || (!publicOn && !!restrictedParent)}
											onCheckedChange={setPublic}
										/>
									</div>
									{data.publicVia && (
										<p className={mutedClass}>
											Also public through{' '}
											<SiteLink
												href={`/@${orgSlug}/-/files?file=${data.publicVia.id}`}
												onClick={onClose}
											>
												{data.publicVia.name}
											</SiteLink>
											’s public link.
										</p>
									)}
									{publicOn &&
										!restrictedParent &&
										(link ? (
											<CopyField
												label="Public link URL"
												value={link}
												copyLabel="Copy public link"
												copied={copied === link}
												onCopy={() => void copy(link)}
											>
												<Button
													type="button"
													variant="ghost"
													size="sm"
													aria-label="Replace public link"
													disabled={busy}
													onClick={() => setConfirmRotate(true)}
												>
													Replace
												</Button>
											</CopyField>
										) : (
											<div className={rowClass}>
												<p className={mutedClass}>
													Replace the link to see a new URL. The old link stops
													working.
												</p>
												<Button
													type="button"
													variant="ghost"
													size="sm"
													aria-label="Replace public link"
													disabled={busy}
													onClick={() => setConfirmRotate(true)}
												>
													Replace
												</Button>
											</div>
										))}
									{confirmRotate && !restrictedParent && (
										<div
											role="group"
											aria-label="Replace public link"
											{...css(stackCss('sm'), {
												'--padding': spacing.md,
												'--background': colors.background,
												'--border-radius': radius.md,
											})}
										>
											<p className={mutedClass}>
												The current link will stop working.
											</p>
											<div {...css(inlineCss('sm'))}>
												<Button
													variant="danger"
													size="sm"
													disabled={busy}
													onClick={() => setPublic(true)}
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
									<details
										{...css(disclosureCss, {
											'--border-top': `1px solid ${colors.borderSubtle}`,
											'--padding-top': spacing.md,
										})}
									>
										<summary>Advanced: asset URLs</summary>
										<div {...css(stackCss('md'))}>
											<p className={mutedClass}>
												Create a signed or public asset URL when you need to
												embed this file.
												{assetSettings.cacheControl !== 'no-store' &&
													' Cached copies can remain available until their cache expires.'}
											</p>
											{publicAssetLink ? (
												<CopyField
													label="Public asset URL"
													value={publicAssetLink}
													copyLabel="Copy asset URL"
													copied={copied === publicAssetLink}
													onCopy={() => void copy(publicAssetLink)}
												/>
											) : (
												<p className={mutedClass}>
													Turn on the public link to get a public asset URL.
												</p>
											)}
											<form
												{...css(inlineCss('sm', 'end'))}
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
												<Field label="Public cache lifetime">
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
												</Field>
												<Field label="Content disposition">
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
												</Field>
												<Button variant="secondary" size="sm" disabled={busy}>
													Save asset settings
												</Button>
											</form>
											<form
												{...css(inlineCss('sm', 'end'))}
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
												<Field label="Signed URL expires in">
													<Select
														name="minutes"
														disabled={busy}
														defaultValue="60"
													>
														<option value="15">15 minutes</option>
														<option value="60">1 hour</option>
														<option value="1440">24 hours</option>
													</Select>
												</Field>
												<Button variant="secondary" size="sm" disabled={busy}>
													Create signed URL
												</Button>
											</form>
											{signedAssetLink && (
												<CopyField
													label="Signed asset URL"
													value={signedAssetLink}
													copyLabel="Copy signed URL"
													copied={copied === signedAssetLink}
													onCopy={() => void copy(signedAssetLink)}
												/>
											)}
										</div>
									</details>
								)}
						</>
					)}
					{error && (
						<p
							role="alert"
							{...css({
								'--color': colors.danger,
								'--overflow-wrap': 'anywhere',
								'--margin': 0,
							})}
						>
							{error}
						</p>
					)}
					{busy && <LoadingIndicator inline label="Saving permissions" />}
				</TabPanel>
			</Tabs>
			<footer
				{...css({
					'--display': 'flex',
					'--gap': spacing.sm,
					'--justify-content': 'space-between',
					'--align-items': 'center',
					'--padding': `${spacing.md} ${spacing.lg}`,
					'--border-top': `1px solid ${colors.border}`,
					'--flex-shrink': 0,
				})}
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
