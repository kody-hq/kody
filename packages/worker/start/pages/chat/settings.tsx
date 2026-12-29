/** @jsxImportSource @emotion/react */
import { useState, type ReactNode } from 'react'
import { chatRoomPermissions } from '@kody-internal/shared/org-permissions.ts'
import type { ChatRoomSummary } from '#universal/kody-chat.ts'
import { chatPermissionDescriptions } from '#universal/chat-permissions.ts'
import { isPermissionDeniedError } from '#universal/permission-denied.ts'
import {
	defaultRoomSettings,
	type ChatSection,
	type InvitePreset,
	type SectionRule,
} from '#universal/chat-sections.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Alert } from '../../components/alert.tsx'
import { Button } from '../../components/button.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import {
	Dialog,
	DialogActions,
	type DialogProps,
} from '../../components/dialog.tsx'
import { Field } from '../../components/field.tsx'
import { Input, Textarea } from '../../components/input.tsx'
import { renderIcon, type IconName } from '../../components/icon.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import { LoadingIndicator } from '../../components/loading-indicator.tsx'
import { usePageInvalidation } from '../../page-invalidation.ts'
import {
	type AccessEditState,
	PermissionGroups,
	RoomPermissions,
	SectionPermissions,
	useChatPermissions,
} from './permission-editor.tsx'
import { RoomPlacement } from './placement.tsx'
import { ChatError, clipped, heading, muted, useChatTask } from './shared.tsx'
import type { EditorProps } from './settings-model.ts'

const small = '@media (max-width: 38rem)'
const divider = '1px solid ' + colors.borderSubtle

function SettingsPages({
	title,
	subject,
	pages,
	footer,
	close,
	finalFocus,
	busy,
	dirty,
}: {
	title: string
	subject?: string
	pages: Array<{ label: string; icon: IconName; content: ReactNode }>
	footer?: ReactNode
	close: () => void
	finalFocus?: DialogProps['finalFocus']
	busy: boolean
	dirty: boolean
}) {
	const [active, setActive] = useState(0)
	const [visited, setVisited] = useState([0])
	const [discard, setDiscard] = useState(false)
	const cancel = () => {
		if (!busy) {
			if (dirty) setDiscard(true)
			else close()
		}
	}
	return (
		<Dialog
			open
			aria-label={title}
			finalFocus={finalFocus}
			flush
			onClose={cancel}
			css={{
				width: 'min(49rem, calc(100vw - 2rem))',
				height: 'min(36rem, calc(100dvh - 2rem))',
				display: 'grid',
				gridTemplateRows: 'auto minmax(0,1fr) auto',
				overflow: 'hidden',
				[small]: {
					width: '100%',
					height: '100dvh',
					maxHeight: '100dvh',
					borderRadius: 0,
					border: 0,
					paddingBlock:
						'env(safe-area-inset-top, 0px) env(safe-area-inset-bottom, 0px)',
				},
			}}
		>
			<Inline
				justify="between"
				wrap={false}
				css={{ padding: spacing.md, borderBottom: divider }}
			>
				<Stack gap="xs" css={{ minWidth: 0 }}>
					<h2 css={{ ...heading, fontSize: typography.fontSize.lg }}>
						{title}
					</h2>
					{subject ? <bdi css={{ ...muted, ...clipped }}>{subject}</bdi> : null}
				</Stack>
				<Button
					variant="ghost"
					iconOnly
					aria-label="Close settings"
					onClick={cancel}
					disabled={busy}
				>
					{renderIcon('close')}
				</Button>
			</Inline>
			<div
				css={{
					display: 'grid',
					gridTemplateColumns: '11rem minmax(0,1fr)',
					minHeight: 0,
					[small]: {
						gridTemplateColumns: 'minmax(0,1fr)',
						gridTemplateRows: 'auto minmax(0,1fr)',
					},
				}}
			>
				<nav
					aria-label={title}
					css={{
						background: colors.background,
						borderInlineEnd: divider,
						padding: spacing.sm,
						display: 'flex',
						flexDirection: 'column',
						gap: spacing.xs,
						overflow: 'auto',
						[small]: {
							flexDirection: 'row',
							borderInlineEnd: 0,
							borderBottom: divider,
							padding: spacing.xs,
							gap: 0,
						},
					}}
				>
					{pages.map(({ label, icon }, index) => (
						<Button
							key={label}
							size="sm"
							variant="ghost"
							aria-current={active === index ? 'page' : undefined}
							onClick={() => {
								setActive(index)
								if (!visited.includes(index)) setVisited([...visited, index])
							}}
							css={{
								justifyContent: 'flex-start',
								color: colors.textMuted,
								flexShrink: 0,
								'&[aria-current=page]': {
									background: colors.primarySoft,
									color: colors.primaryText,
								},
								[small]: {
									justifyContent: 'center',
									flex: 1,
									paddingInline: spacing.xs,
									fontSize: typography.fontSize.sm,
									'& svg': { display: 'none' },
								},
							}}
						>
							{renderIcon(icon)}
							{label}
						</Button>
					))}
				</nav>
				{pages.map(({ label, content }, index) => (
					<section
						key={label}
						aria-label={label}
						hidden={index !== active}
						// oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A read-only permissions page needs a keyboard scroll target.
						tabIndex={0}
						css={{
							minWidth: 0,
							minHeight: 0,
							'&:focus-visible': {
								outline: '2px solid ' + colors.primary,
								outlineOffset: -2,
							},
							overscrollBehavior: 'contain',
							overflowY: 'auto',
							padding: spacing.lg,
							[small]: { padding: spacing.md },
						}}
					>
						{visited.includes(index) ? (
							<fieldset
								disabled={busy}
								css={{ margin: 0, padding: 0, minWidth: 0, border: 0 }}
							>
								{content}
							</fieldset>
						) : null}
					</section>
				))}
			</div>
			{footer ? (
				<div css={{ padding: spacing.md, borderTop: divider }}>{footer}</div>
			) : null}
			{discard ? (
				<Dialog
					open
					role="alertdialog"
					title="Discard changes?"
					onClose={() => setDiscard(false)}
				>
					<DialogActions>
						<Button variant="secondary" onClick={() => setDiscard(false)}>
							Keep editing
						</Button>
						<Button variant="danger" onClick={close}>
							Discard changes
						</Button>
					</DialogActions>
				</Dialog>
			) : null}
		</Dialog>
	)
}

function SaveBar({
	error,
	busy,
	disabled,
	label,
	save,
	reset,
}: {
	error: string | null
	busy: boolean
	disabled: boolean
	label: string
	save: () => void
	reset?: () => void
}) {
	return (
		<Stack gap="sm">
			{error ? <ChatError message={error} /> : null}
			<DialogActions>
				{reset ? (
					<Button variant="ghost" disabled={busy} onClick={reset}>
						Reset
					</Button>
				) : null}
				<Button
					pending={busy}
					pendingLabel="Saving…"
					disabled={disabled}
					onClick={save}
				>
					{label}
				</Button>
			</DialogActions>
		</Stack>
	)
}

function SectionSettings({
	orgSlug,
	layout,
	save,
	close,
	section,
	rooms,
}: EditorProps & { section?: ChatSection; rooms: Array<ChatRoomSummary> }) {
	const [name, setName] = useState(section?.name ?? '')
	const [invite, choose] = useState<InvitePreset>(
		section?.invitePreset ?? 'contribute',
	)
	const [rules, change] = useState<Array<SectionRule>>(section?.rules ?? [])
	const [resetKey, setResetKey] = useState(0)
	// Check on open and on activation. The directory also refreshes while
	// the tab stays visible, even if the editor never leaves Overview.
	const { query: permissions, denyAccess } = useChatPermissions(orgSlug)
	const refreshDirectory = usePageInvalidation(['listChat'])
	const [confirm, setConfirm] = useState<'delete' | 'access' | null>(null)
	const deleting = confirm === 'delete'
	const task = useChatTask()
	const permissionChange =
		JSON.stringify(section?.rules ?? []) !== JSON.stringify(rules)
	const changed =
		permissionChange ||
		name.trim() !== (section?.name ?? '') ||
		invite !== (section?.invitePreset ?? 'contribute')
	const count = rooms.filter((room) => layout.rooms[room.id]?.synced).length
	const current = section
		? { id: section.id, revision: section.revision }
		: null
	function commit() {
		void task.run(async () => {
			try {
				await save(
					deleting && current
						? { type: 'removeSection', ...current }
						: { type: 'section', name, current, rules, invitePreset: invite },
				)
				close()
			} catch (error) {
				if (!isPermissionDeniedError(error)) throw error
				await denyAccess()
			}
		})
	}
	function reset() {
		setName(section?.name ?? '')
		change(section?.rules ?? [])
		setResetKey((key) => key + 1)
		choose(section?.invitePreset ?? 'contribute')
		task.setError(null)
	}
	const denied = !layout.canOrganize || permissions.data === null
	if (denied && confirm) setConfirm(null)
	const blocked =
		denied || permissions.isLoadingError ? (
			<Alert tone="warning" role="alert">
				<Inline justify="between">
					<span>
						{denied
							? 'Only workspace owners and admins can manage sections.'
							: 'Couldn’t check section access.'}
					</span>
					<Button
						variant="secondary"
						pending={task.pending || permissions.isFetching}
						onClick={() =>
							void task.run(() =>
								Promise.all([
									permissions.refetch(),
									!layout.canOrganize && refreshDirectory(),
								]),
							)
						}
					>
						Try again
					</Button>
				</Inline>
			</Alert>
		) : permissions.isPending ? (
			<LoadingIndicator label="Checking section access" />
		) : null
	return (
		<>
			<SettingsPages
				title={section ? 'Section settings' : 'Create section'}
				subject={section?.name}
				close={close}
				busy={task.pending}
				dirty={changed}
				pages={[
					{
						label: 'Overview',
						icon: 'folder',
						content: blocked ?? (
							<Stack gap="lg">
								<Field label="Section name">
									<Input
										autoComplete="off"
										value={name}
										maxLength={80}
										required
										onChange={(event) => setName(event.currentTarget.value)}
										placeholder="Engineering"
									/>
								</Field>
								{section ? (
									<Stack gap="sm">
										<h3 css={heading}>Rooms</h3>
										{rooms.length ? (
											rooms.map((room) => (
												<Inline
													key={room.id}
													justify="between"
													css={{ borderTop: divider, paddingTop: spacing.sm }}
													gap="xs"
												>
													<bdi css={{ ...clipped, fontWeight: 550 }}>
														#{room.name}
													</bdi>
													<span css={muted}>
														{layout.rooms[room.id]?.synced
															? 'Synced'
															: 'Separate permissions'}
													</span>
												</Inline>
											))
										) : (
											<p css={muted}>
												Drag a room here or choose this section in room
												settings.
											</p>
										)}
									</Stack>
								) : (
									<p css={muted}>
										Only owners and admins see an empty section. Other people
										see it once they can open a room inside.
									</p>
								)}
								{section ? (
									<Inline css={{ borderTop: divider, paddingTop: spacing.md }}>
										<Button
											variant="danger"
											onClick={() => setConfirm('delete')}
											disabled={task.pending}
										>
											Delete section
										</Button>
									</Inline>
								) : null}
							</Stack>
						),
					},
					{
						label: 'Permissions',
						icon: 'shield',
						content: blocked ?? (
							<SectionPermissions
								query={permissions}
								resetKey={resetKey}
								rules={rules}
								change={change}
								invite={invite}
								choose={choose}
								count={count}
							/>
						),
					},
				]}
				footer={
					!blocked && (
						<SaveBar
							error={task.error}
							busy={task.pending}
							disabled={!changed || !name.trim()}
							label={section ? 'Save changes' : 'Create section'}
							save={() =>
								permissionChange && count ? setConfirm('access') : commit()
							}
							reset={changed ? reset : undefined}
						/>
					)
				}
			/>
			{!blocked && confirm ? (
				<Dialog
					open
					role="alertdialog"
					title={
						deleting
							? 'Delete ' + section?.name + '?'
							: 'Update access for ' +
								count +
								(count === 1 ? ' room?' : ' rooms?')
					}
					onClose={() => {
						if (!task.pending) setConfirm(null)
					}}
				>
					<p css={{ ...muted, overflowWrap: 'anywhere' }}>
						{deleting
							? rooms.length
								? 'Rooms move back to the main list with their messages and direct grants. People who only have access through this section will lose it.'
								: 'This removes the empty section.'
							: 'People who gain access can read previous messages. People who lose their only grant can no longer open these rooms. Direct grants stay in place.'}
					</p>
					{task.error ? <ChatError message={task.error} /> : null}
					<DialogActions>
						<Button
							disabled={task.pending}
							variant="secondary"
							onClick={() => setConfirm(null)}
						>
							Cancel
						</Button>
						<Button
							variant={deleting ? 'danger' : 'primary'}
							pending={task.pending}
							onClick={commit}
						>
							{deleting ? 'Delete section' : 'Apply permissions'}
						</Button>
					</DialogActions>
				</Dialog>
			) : null}
		</>
	)
}

function YourAccess({ room }: { room: ChatRoomSummary }) {
	const permissions = chatRoomPermissions.filter((permission) =>
		room.actions.some((action) => permission === 'chat:' + action),
	)
	return (
		<Stack gap="sm">
			<h3 css={heading}>What you can do in this room</h3>
			<PermissionGroups visible={permissions}>
				{(permission) => (
					<Inline
						gap="sm"
						wrap={false}
						align="start"
						key={permission}
						css={{ fontSize: typography.fontSize.sm }}
					>
						<span css={{ color: colors.primaryText }}>
							{renderIcon('check')}
						</span>
						{chatPermissionDescriptions[permission]}
					</Inline>
				)}
			</PermissionGroups>
		</Stack>
	)
}

function RoomSettings({ editor, orgSlug, layout, save, close }: EditorProps) {
	if (editor.type === 'section') throw new Error('Expected a room.')
	const { room } = editor
	const original = layout.rooms[room.id] ?? defaultRoomSettings
	const sectionFor = (id: string | null) =>
		layout.sections.find((item) => item.id === id)
	const previous = sectionFor(original.sectionId)
	const moving = editor.type === 'move'
	const [section, choose] = useState(
		moving ? sectionFor(editor.sectionId) : previous,
	)
	const [synced, sync] = useState(moving ? !!section : original.synced)
	const [name, setName] = useState(room.name)
	const [topic, setTopic] = useState(original.topic)
	const [accessEdit, setAccessEdit] = useState<AccessEditState>('idle')
	const task = useChatTask()
	const newAccess =
		(section?.id ?? null) !== original.sectionId || synced !== original.synced
	const changed =
		newAccess || name.trim() !== room.name || topic.trim() !== original.topic
	function reset() {
		setName(room.name)
		setTopic(original.topic)
		choose(previous)
		sync(original.synced)
		task.setError(null)
	}
	function submit() {
		void task.run(async () => {
			await save({
				type: 'room',
				id: room.id,
				name,
				topic,
				revision: original.revision,
				...(newAccess
					? {
							placement: section
								? { id: section.id, revision: section.revision, synced }
								: null,
						}
					: {}),
			})
			if (editor.type === 'move') editor.moved?.()
			close()
		})
	}
	const placement = (
		<Stack gap="sm">
			<RoomPlacement
				disabled={task.pending}
				sections={layout.sections}
				teamNames={layout.teamNames}
				section={section}
				synced={synced}
				sync={sync}
				choose={moving ? undefined : choose}
			/>
			{newAccess ? (
				<p css={muted}>
					{original.synced
						? 'Access inherited from ' + previous?.name + ' will end. '
						: ''}
					Direct grants stay in place.
				</p>
			) : null}
		</Stack>
	)
	if (moving)
		return (
			<Dialog
				open
				title={
					section
						? 'Move to ' + section.name + '?'
						: 'Move out of this section?'
				}
				onClose={() => {
					if (!task.pending) close()
				}}
			>
				<p css={{ ...muted, overflowWrap: 'anywhere' }}>
					Moving <bdi>#{room.name}</bdi> changes its location for everyone.
				</p>
				{placement}
				{task.error ? <ChatError message={task.error} /> : null}
				<DialogActions>
					<Button variant="secondary" disabled={task.pending} onClick={close}>
						Cancel
					</Button>
					<Button pending={task.pending} onClick={submit}>
						Move room
					</Button>
				</DialogActions>
			</Dialog>
		)
	const pages = [
		{
			label: 'Overview',
			icon: 'settings' as IconName,
			content: (
				<Stack gap="lg">
					{room.canManage ? (
						<>
							<Field label="Room name">
								<Input
									maxLength={80}
									value={name}
									onChange={(event) => setName(event.currentTarget.value)}
									autoComplete="off"
									required
								/>
							</Field>
							<Field label="Room topic">
								<Textarea
									rows={3}
									css={{ resize: 'vertical' }}
									value={topic}
									placeholder="What’s this room for?"
									maxLength={500}
									onChange={(event) => setTopic(event.currentTarget.value)}
								/>
							</Field>
						</>
					) : (
						<p
							css={{
								...muted,
								overflowWrap: 'anywhere',
								whiteSpace: 'pre-wrap',
							}}
						>
							{original.topic || 'No topic yet.'}
						</p>
					)}
					{layout.canOrganize && layout.sections.length ? (
						placement
					) : previous ? (
						<p css={muted}>
							Section · <bdi>{previous.name}</bdi>
						</p>
					) : null}
					<Inline>
						<CopyTextButton
							value={new URL(room.href, window.location.origin).href}
							idleLabel="Copy room link"
							variant="secondary"
							size="sm"
						/>
					</Inline>
				</Stack>
			),
		},
	]
	if (room.canManage)
		pages.push({
			label: 'Permissions',
			icon: 'shield',
			content: (
				<RoomPermissions
					orgSlug={orgSlug}
					roomId={room.id}
					onEdit={setAccessEdit}
					section={original.synced ? previous : undefined}
					teamNames={layout.teamNames}
					save={save}
				/>
			),
		})
	pages.push({
		label: 'Your access',
		icon: 'user',
		content: <YourAccess room={room} />,
	})
	return (
		<SettingsPages
			title={room.canManage ? 'Room settings' : 'Room details'}
			subject={'#' + room.name}
			pages={pages}
			dirty={changed || accessEdit === 'dirty'}
			close={close}
			busy={task.pending || accessEdit === 'saving'}
			finalFocus={editor.finalFocus}
			footer={
				changed && accessEdit !== 'idle' ? (
					<p css={muted}>
						Save or cancel your permission changes before saving the room.
					</p>
				) : changed ? (
					<SaveBar
						busy={task.pending}
						error={task.error}
						disabled={!name.trim()}
						save={submit}
						reset={reset}
						label="Save changes"
					/>
				) : null
			}
		/>
	)
}

export function ChatSettings(props: EditorProps) {
	const { editor, layout } = props
	if (editor.type === 'section') {
		const id = editor.section?.id
		return (
			<SectionSettings
				{...props}
				section={editor.section}
				rooms={
					id
						? props.rooms.filter(
								(room) => layout.rooms[room.id]?.sectionId === id,
							)
						: []
				}
			/>
		)
	}
	return <RoomSettings {...props} />
}
