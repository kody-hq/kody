/** @jsxImportSource @emotion/react */
import { useState, type ReactNode } from 'react'
import {
	useQuery,
	useQueryClient,
	type UseQueryResult,
} from '@tanstack/react-query'
import { isNotFound, isRedirect } from '@tanstack/react-router'
import {
	grantPresets,
	permissionsForGrantPreset,
} from '@kody-internal/shared/grant-presets.ts'
import {
	chatRoomPermissions,
	type ChatRoomPermission,
} from '@kody-internal/shared/org-permissions.ts'
import { chatPermissionDescriptions } from '#universal/chat-permissions.ts'
import { isPermissionDeniedError } from '#universal/permission-denied.ts'
import type {
	ChatAccessLevel,
	ChatSection,
	InvitePreset,
	SectionRule,
	ChatSettingsChange,
} from '#universal/chat-sections.ts'
import { getChatPermissions } from '#start/server/chat-settings'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { createPageQuery } from '../../page-query.ts'
import { useResourceLifetime } from '../../lib/primitives.ts'
import { useMatchedPageScope } from '../../use-matched-page-scope.ts'
import { Alert } from '../../components/alert.tsx'
import { Button } from '../../components/button.tsx'
import { Checkbox } from '../../components/choice-controls.tsx'
import { Field } from '../../components/field.tsx'
import { Input, Select } from '../../components/input.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { LoadingIndicator } from '../../components/loading-indicator.tsx'
import { ChatError, heading, muted, useChatTask } from './shared.tsx'
import { levels, accessLabel, SectionAudience } from './placement.tsx'
import type { SaveSettings } from './settings-model.ts'

export type AccessEditState = 'idle' | 'dirty' | 'saving'
type Permissions = Awaited<ReturnType<typeof getChatPermissions>>
type PermissionQuery = UseQueryResult<Permissions | null>
type DirectGrant = Permissions['grants'][number]
type Subject = Extract<ChatSettingsChange, { type: 'grant' }>['subject']
const permissionsQuery = createPageQuery(
	'getChatPermissions',
	async (options: Parameters<typeof getChatPermissions>[0]) => {
		try {
			return await getChatPermissions(options)
		} catch (error) {
			// Replace the cached roster on denial. A later network failure
			// must not bring it back before a successful read.
			if (
				isPermissionDeniedError(error) ||
				isNotFound(error) ||
				isRedirect(error)
			)
				return null
			throw error
		}
	},
	{ gcTime: 0, staleTime: 0, freshAuthorization: true },
)
export function useChatPermissions(orgSlug: string, roomId?: string) {
	const { actorKey } = useMatchedPageScope()
	const client = useQueryClient()
	const options = permissionsQuery(actorKey, { orgSlug, roomId })
	const query = useQuery(options)
	async function denyAccess() {
		// An older read must not undo a write's confirmed denial.
		await client.cancelQueries({ queryKey: options.queryKey, exact: true })
		client.setQueryData(options.queryKey, null)
	}
	return { query, denyAccess }
}

function PermissionData({
	query,
	children,
}: {
	query: PermissionQuery
	children: (data: Permissions, refresh: () => Promise<unknown>) => ReactNode
}) {
	const retry = (
		<Button
			variant="secondary"
			pending={query.isFetching}
			onClick={() => void query.refetch()}
		>
			Try again
		</Button>
	)
	if (query.isLoadingError || query.data === null)
		return (
			<Stack>
				<ChatError message="Couldn’t load permissions. Check your access and try again." />
				{retry}
			</Stack>
		)
	if (!query.data) return <LoadingIndicator label="Loading permissions" />
	return (
		<Stack gap="sm">
			{query.isRefetchError ? (
				<Alert tone="warning" role="alert">
					<Inline justify="between">
						<span>Couldn’t refresh permissions. Access may have changed.</span>
						{retry}
					</Inline>
				</Alert>
			) : null}
			{children(query.data, () => query.refetch())}
		</Stack>
	)
}

// Keep related controls together for both the custom editor and the
// read-only list of actions available to the current person.
const groupByPermission = {
	'chat:read': 'Reading and notifications',
	'chat:presence': 'Reading and notifications',
	'chat:activity': 'Reading and notifications',
	'chat:subscribe': 'Reading and notifications',
	'chat:download': 'Reading and notifications',
	'chat:events': 'Agents and approvals',
	'chat:trust': 'Agents and approvals',
	'chat:ask': 'Agents and approvals',
	'chat:request_approval': 'Agents and approvals',
	'chat:answer': 'Agents and approvals',
	'chat:approve': 'Agents and approvals',
	'chat:write': 'Messages',
	'chat:thread': 'Messages',
	'chat:react': 'Messages',
	'chat:mention': 'Messages',
	'chat:mention_team': 'Messages',
	'chat:upload': 'Messages',
	'chat:read_stream': 'Streams and recordings',
	'chat:stream': 'Streams and recordings',
	'chat:transcribe': 'Streams and recordings',
	'chat:pause': 'Room management',
	'chat:moderate': 'Room management',
	'chat:import': 'Room management',
	'chat:manage_access': 'Room management',
	'chat:delete': 'Room management',
} satisfies Record<ChatRoomPermission, string>
export function PermissionGroups({
	visible = chatRoomPermissions,
	children,
}: {
	visible?: ReadonlyArray<ChatRoomPermission>
	children: (permission: ChatRoomPermission) => ReactNode
}) {
	const groups = new Map<string, Array<ChatRoomPermission>>()
	for (const permission of visible) {
		const name = groupByPermission[permission]
		const group = groups.get(name)
		if (group) group.push(permission)
		else groups.set(name, [permission])
	}
	return (
		<Stack gap="lg">
			{[...groups].map(([name, permissions]) => (
				<Stack key={name} gap="sm" role="group" aria-label={name}>
					<h4 css={labelCss}>{name}</h4>
					{permissions.map(children)}
				</Stack>
			))}
		</Stack>
	)
}

const descriptions = {
	read: 'Read history, streams and files.',
	use: 'Read, show presence, subscribe and select trusted senders.',
	contribute: 'Participate in conversations, share files and pause the room.',
	manage: 'All permissions, including inviting others and deleting the room.',
}
const rowCss = {
	borderBlockStart: '1px solid ' + colors.borderSubtle,
	paddingBlock: spacing.sm,
	overflowWrap: 'anywhere',
} as const
const labelCss = { ...heading, fontSize: typography.fontSize.sm }

function LevelPicker({
	access,
	change,
	label,
	remove,
	requireRead = false,
}: {
	requireRead?: boolean
	remove?: () => void
	access: ChatAccessLevel
	change: (value: ChatAccessLevel) => void
	label: string
}) {
	const [custom, setCustom] = useState<Array<ChatRoomPermission> | null>(
		Array.isArray(access) ? access : null,
	)
	const advanced = Array.isArray(access)
	return (
		<Stack gap="sm">
			<div
				css={{
					display: 'grid',
					gridTemplateColumns: 'minmax(0,1fr) auto',
					alignItems: 'center',
					gap: spacing.sm,
				}}
			>
				<Field
					label={label}
					description={
						advanced
							? requireRead
								? 'Reading history is required to open a room.'
								: 'Choose at least one action.'
							: descriptions[access]
					}
				>
					<Select
						value={advanced ? 'custom' : access}
						onChange={(e) => {
							const value = e.currentTarget.value
							const preset = grantPresets.find((item) => item === value)
							if (preset) change(preset)
							else if (!advanced) {
								const selected = new Set(
									permissionsForGrantPreset('chat', access),
								)
								change(
									custom ??
										chatRoomPermissions.filter((permission) =>
											selected.has(permission),
										),
								)
							}
						}}
					>
						{grantPresets.map((value) => (
							<option key={value} value={value}>
								{levels[value]}
							</option>
						))}
						<option value="custom">Custom</option>
					</Select>
				</Field>
				{remove ? (
					<Button
						size="xs"
						variant="ghost"
						aria-label={
							'Remove default for ' + label.replace(/^Access for /, '')
						}
						onClick={remove}
					>
						Remove
					</Button>
				) : null}
			</div>
			{advanced ? (
				<PermissionGroups>
					{(permission) => (
						<label
							key={permission}
							css={{
								display: 'flex',
								alignItems: 'start',
								gap: spacing.sm,
								fontSize: typography.fontSize.sm,
								cursor: 'pointer',
							}}
						>
							<Checkbox
								checked={access.includes(permission)}
								disabled={requireRead && permission === 'chat:read'}
								onChange={(e) => {
									const next = e.currentTarget.checked
										? [...access, permission]
										: access.filter((item) => item !== permission)
									setCustom(next)
									change(next)
								}}
							/>
							{chatPermissionDescriptions[permission]}
						</label>
					)}
				</PermissionGroups>
			) : null}
		</Stack>
	)
}

export function SectionPermissions({
	query,
	resetKey,
	rules,
	change,
	invite,
	choose,
	count,
}: {
	query: PermissionQuery
	resetKey: number
	rules: Array<SectionRule>
	change: (next: Array<SectionRule>) => void
	invite: InvitePreset
	choose: (value: InvitePreset) => void
	count: number
}) {
	return (
		<Stack gap="lg">
			<Stack gap="xs">
				<h3 css={heading}>Default permissions</h3>
				<p css={muted}>
					{count === 0
						? 'Choose who can open synced rooms.'
						: 'Changes apply to the full history of ' +
							(count === 1
								? 'one synced room.'
								: count + ' synced rooms.')}{' '}
					Direct grants stay in place. Owners and admins always have access.
				</p>
			</Stack>
			<PermissionData query={query}>
				{(data) => {
					const available = [
						...(data.everyone
							? [{ id: null, name: 'Everyone in this workspace' }]
							: []),
						...data.teams,
					].filter((team) => !rules.some((rule) => rule.teamId === team.id))
					return (
						<Stack gap="md">
							{rules.map((rule, index) => {
								const name = rule.teamId
									? (data.teams.find((team) => team.id === rule.teamId)?.name ??
										'Unavailable team')
									: 'Everyone in this workspace'
								return (
									<Stack key={rule.teamId ?? 'everyone'} gap="sm" css={rowCss}>
										<LevelPicker
											key={resetKey}
											requireRead
											label={'Access for ' + name}
											remove={() =>
												change(rules.filter((item) => item !== rule))
											}
											access={rule.access}
											change={(access) =>
												change(
													rules.map((item, i) =>
														i === index ? { ...item, access } : item,
													),
												)
											}
										/>
									</Stack>
								)
							})}
							{available.length ? (
								<Field label="Add a default">
									<Select
										value=""
										onChange={(event) => {
											const team = available.find(
												(item) =>
													(item.id ?? 'everyone') === event.currentTarget.value,
											)
											if (team)
												change([...rules, { teamId: team.id, access: 'read' }])
										}}
									>
										<option value="" disabled>
											Choose who gets access
										</option>
										{available.map((team) => (
											<option
												key={team.id ?? 'everyone'}
												value={team.id ?? 'everyone'}
											>
												{team.name}
											</option>
										))}
									</Select>
								</Field>
							) : !data.everyone && !data.teams.length ? (
								<p css={muted}>
									In a personal workspace, invite people to individual rooms.
								</p>
							) : null}
							<Field
								label="Default access for new invitations"
								description={descriptions[invite]}
							>
								<Select
									value={invite}
									onChange={(event) => {
										const value = event.currentTarget.value
										if (
											value === 'read' ||
											value === 'use' ||
											value === 'contribute'
										)
											choose(value)
									}}
								>
									{(['read', 'use', 'contribute'] as const).map((key) => (
										<option key={key} value={key}>
											{levels[key]}
										</option>
									))}
								</Select>
							</Field>
						</Stack>
					)
				}}
			</PermissionData>
		</Stack>
	)
}

function accessFor(grant: DirectGrant) {
	if (grant.preset) return grant.preset
	return chatRoomPermissions.filter((permission) =>
		grant.permissions.includes(permission),
	)
}

function useGrantExpiry(expiresAt?: string | null) {
	const deadline = expiresAt ? Date.parse(expiresAt) : Infinity
	const [now, setNow] = useState(Date.now)
	useResourceLifetime(() => {
		if (!Number.isFinite(deadline) || now >= deadline) return () => {}
		const refresh = () => setNow(Date.now())
		// A 30-day grant outlasts the browser's maximum timeout.
		const delay = Math.min(2_147_483_647, Math.max(0, deadline - Date.now()))
		const timer = setTimeout(refresh, delay)
		window.addEventListener('focus', refresh)
		return () => {
			clearTimeout(timer)
			window.removeEventListener('focus', refresh)
		}
	}, [deadline, now])
	return {
		expired: now >= deadline,
		expiredAtSubmit() {
			const current = Date.now()
			if (current < deadline) return false
			setNow(current)
			return true
		},
	}
}

function GrantExpiry({ expiresAt }: { expiresAt: string }) {
	const { expired } = useGrantExpiry(expiresAt)
	return expired
		? ' · Expired'
		: ' · Expires ' + new Date(expiresAt).toLocaleDateString()
}

function GrantEditor({
	roomId,
	grant,
	data,
	save,
	cancel,
	onDirty,
	preset,
}: {
	roomId: string
	grant?: DirectGrant
	data: Permissions
	save: SaveSettings
	cancel: () => void
	onDirty: () => void
	preset: InvitePreset
}) {
	const [target, setTarget] = useState('user')
	const [username, setUsername] = useState('')
	const [access, setAccess] = useState<ChatAccessLevel>(
		grant ? accessFor(grant) : preset,
	)
	const [remove, setRemove] = useState(false)
	const [expiry, setExpiry] = useState<string>()
	const selectedExpiry = expiry ?? (grant?.expiresAt ? 'current' : 'never')
	const task = useChatTask()
	const { expired, expiredAtSubmit } = useGrantExpiry(grant?.expiresAt)
	const member = data.members.find(
		(person) => 'member:' + person.userId === target,
	)
	function subject(): Subject {
		if (grant) return { type: 'existing', grantId: grant.grantId }
		if (target === 'org') return { type: 'org' }
		if (target.startsWith('team:')) return { type: 'team', id: target.slice(5) }
		return {
			type: 'user',
			username: member?.username ?? username.trim(),
			memberId: member?.userId,
		}
	}
	function submit() {
		if (!remove && selectedExpiry === 'current' && expiredAtSubmit()) return
		void task.run(async () => {
			if (remove && grant)
				await save({ type: 'revoke', roomId, grantId: grant.grantId })
			else
				await save({
					type: 'grant',
					roomId,
					subject: subject(),
					access,
					expiresAt:
						!expiry || expiry === 'current'
							? undefined
							: expiry === 'never'
								? null
								: new Date(
										Date.now() + Number(expiry) * 86400000,
									).toISOString(),
				})
		})
	}
	return (
		<Stack
			gap="md"
			onChangeCapture={() => {
				if (!task.pending) onDirty()
			}}
		>
			<Inline justify="between" gap="sm">
				<Button
					variant="ghost"
					size="xs"
					disabled={task.pending}
					onClick={cancel}
				>
					{renderIcon('arrow-left')}Permissions
				</Button>
				{grant && !remove ? (
					<Button
						variant="danger"
						size="xs"
						disabled={task.pending}
						onClick={() => setRemove(true)}
					>
						Remove access
					</Button>
				) : null}
			</Inline>
			<h3 css={{ ...heading, overflowWrap: 'anywhere' }}>
				{remove
					? 'Remove direct access for ' + grant?.label + '?'
					: grant
						? grant.label
						: 'Add room access'}
			</h3>
			{remove ? (
				<p css={muted}>
					Access from the section, teams or workspace still applies.
				</p>
			) : (
				<>
					{!grant ? (
						<>
							{data.everyone || data.teams.length || data.members.length ? (
								<Field label="Share with">
									<Select
										value={target}
										onChange={(e) => setTarget(e.currentTarget.value)}
									>
										<option value="user">Someone by username</option>
										{data.everyone ? (
											<option value="org">Everyone in this workspace</option>
										) : null}
										{data.teams.length ? (
											<optgroup label="Teams">
												{data.teams.map((team) => (
													<option value={'team:' + team.id} key={team.id}>
														{team.name} ({team.memberCount})
													</option>
												))}
											</optgroup>
										) : null}
										{data.members.length ? (
											<optgroup label="Members">
												{data.members
													.filter((person) => person.username)
													.map((person) => (
														<option
															value={'member:' + person.userId}
															key={person.userId}
														>
															@{person.username}
														</option>
													))}
											</optgroup>
										) : null}
									</Select>
								</Field>
							) : null}
							{target === 'user' ? (
								<Field label="Username">
									<Input
										autoComplete="off"
										maxLength={64}
										value={username}
										onChange={(e) => setUsername(e.currentTarget.value)}
										placeholder="@username"
									/>
								</Field>
							) : null}
						</>
					) : null}
					<LevelPicker label="Access" access={access} change={setAccess} />
					<Field
						label="Expires"
						description={
							expired && selectedExpiry === 'current'
								? 'Choose a new expiration to renew access.'
								: undefined
						}
					>
						<Select
							value={selectedExpiry}
							onChange={(e) => setExpiry(e.currentTarget.value)}
						>
							{grant?.expiresAt ? (
								<option value="current" disabled={expired}>
									{expired
										? 'Expired'
										: new Date(grant.expiresAt).toLocaleString()}
								</option>
							) : null}
							<option value="never">Never</option>
							<option value="1">In 24 hours</option>
							<option value="7">In 7 days</option>
							<option value="30">In 30 days</option>
						</Select>
					</Field>
					<p css={muted}>
						{Array.isArray(access) && !access.includes('chat:read')
							? 'They need access to room history from another grant to use these permissions.'
							: 'This includes the full room history. Other grants can give more access.'}
					</p>
				</>
			)}
			{task.error ? <ChatError message={task.error} /> : null}
			<Inline justify="end">
				<Button
					variant="secondary"
					disabled={task.pending}
					onClick={remove ? () => setRemove(false) : cancel}
				>
					Cancel
				</Button>
				<Button
					variant={remove ? 'danger' : 'primary'}
					disabled={
						!remove &&
						(!access.length ||
							(!grant && target === 'user' && !username.trim()) ||
							(expired && selectedExpiry === 'current'))
					}
					pending={task.pending}
					onClick={submit}
				>
					{remove ? 'Remove grant' : grant ? 'Save access' : 'Grant access'}
				</Button>
			</Inline>
		</Stack>
	)
}

export function RoomPermissions({
	orgSlug,
	roomId,
	section,
	teamNames,
	save,
	onEdit,
}: {
	orgSlug: string
	roomId: string
	onEdit: (state: AccessEditState) => void
	section?: ChatSection
	teamNames?: Record<string, string>
	save: SaveSettings
}) {
	const [edit, setEdit] = useState<DirectGrant | 'new' | null>(null)
	const { query } = useChatPermissions(orgSlug, roomId)
	return (
		<PermissionData query={query}>
			{(data, refresh) => {
				if (edit) {
					const cancel = () => {
						onEdit('idle')
						setEdit(null)
					}
					return (
						<GrantEditor
							onDirty={() => onEdit('dirty')}
							data={data}
							roomId={roomId}
							grant={edit === 'new' ? undefined : edit}
							preset={section?.invitePreset ?? 'contribute'}
							save={async (change) => {
								onEdit('saving')
								try {
									await save(change)
									await refresh()
									cancel()
								} catch (error) {
									onEdit('dirty')
									throw error
								}
							}}
							cancel={cancel}
						/>
					)
				}
				return (
					<Stack gap="lg">
						{section ? (
							<Stack gap="xs">
								<h3 css={{ ...heading, overflowWrap: 'anywhere' }}>
									Synced with <bdi>{section.name}</bdi>
								</h3>
								<SectionAudience section={section} teamNames={teamNames} />
								<p css={muted}>
									Section changes apply automatically. Direct grants can give
									more access.
								</p>
							</Stack>
						) : null}
						<Stack gap="sm">
							<Inline justify="between" gap="xs">
								<h3 css={heading}>Direct access</h3>
								<Button size="xs" onClick={() => setEdit('new')}>
									{renderIcon('plus')}Add access
								</Button>
							</Inline>
							<p css={muted}>Workspace owners and admins always have access.</p>
							{data.grants.length ? (
								data.grants.map((grant) => (
									<Inline
										key={grant.grantId}
										css={rowCss}
										justify="between"
										gap="sm"
										wrap={false}
									>
										<Stack gap="xs" css={{ minWidth: 0 }}>
											<bdi css={labelCss}>
												{grant.label}
												{grant.mine ? ' (you)' : ''}
											</bdi>
											<span css={muted}>
												{grant.preset
													? accessLabel(grant.preset)
													: 'Custom (' + grant.permissions.length + ')'}
												{grant.expiresAt ? (
													<GrantExpiry expiresAt={grant.expiresAt} />
												) : null}
											</span>
										</Stack>
										{!grant.mine ? (
											<Button
												variant="secondary"
												size="xs"
												aria-label={'Edit access for ' + grant.label}
												onClick={() => setEdit(grant)}
											>
												Edit
											</Button>
										) : null}
									</Inline>
								))
							) : (
								<p css={muted}>No direct grants.</p>
							)}
						</Stack>
					</Stack>
				)
			}}
		</PermissionData>
	)
}
