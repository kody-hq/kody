/** @jsxImportSource @emotion/react */
import { useRef, useState } from 'react'
import { useLayoutMeasure } from '../../lib/primitives.ts'
import { readRoomOrder, saveRoomOrder } from '../../chat-order.ts'
import { useHydrated } from '../../components/use-hydrated.ts'
import type { ChatLayout, ChatSection } from '#universal/chat-sections.ts'
import type { ChatEditor, SaveSettings } from './settings-model.ts'
import { useSectionOrder } from './section-order.ts'
import { RoomPlacement } from './placement.tsx'
import { Badge } from '../../components/badge.tsx'
import { Button } from '../../components/button.tsx'
import { Dialog, DialogActions } from '../../components/dialog.tsx'
import { Field } from '../../components/field.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { Input } from '../../components/input.tsx'
import { Inline, Stack, stackCss } from '../../components/layout.tsx'
import { UserAvatar } from '../../components/user-avatar.tsx'
import type { ChatRoomSummary } from '#universal/kody-chat.ts'
import { getControlCornerCss } from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { workspaceBadgeLimit } from '#universal/chat-order.ts'
import { listChat } from '#start/server/chat'
import { MoveButtons, ReorderButton, type useRoomOrder } from './room-order.tsx'
import { performChatAction } from './session.ts'
import {
	ChatError,
	chatHeader,
	chatIcon,
	clipped,
	handle,
	heading,
	muted,
	useChatTask,
} from './shared.tsx'

type Kind = ChatRoomSummary['kind']

export function ConversationList({
	order,
	orderKey,
	layout,
	edit,
	save,
	refreshError,
	orgSlug,
	rooms,
	hasDraft,
	roomId,
	canCreate,
	canDirect,
	onRefresh,
	onCreate,
	onSelect,
	onClose,
}: {
	order: ReturnType<typeof useRoomOrder>
	orderKey: string | null
	layout: ChatLayout
	edit: (value: ChatEditor) => void
	save: SaveSettings
	refreshError: boolean
	orgSlug: string
	rooms: Array<ChatRoomSummary>
	hasDraft: (room: ChatRoomSummary) => boolean
	roomId?: string
	canCreate: boolean
	canDirect: boolean
	onRefresh: (rooms: Array<ChatRoomSummary>, layout?: ChatLayout) => void
	onCreate: (kind: Kind, section?: ChatSection) => void
	onSelect: (id: string) => void
	onClose?: () => void
}) {
	const [editing, setEditing] = useState(false)
	const [onlyUnread, setOnlyUnread] = useState(false)
	const unread = rooms.filter((room) => room.unreadCount)
	const [filter, setFilter] = useState('')
	const hydrated = useHydrated()
	const collapseKey = orderKey ? orderKey + '.collapsed' : null
	const [collapsed, setCollapsed] = useState(() => readRoomOrder(collapseKey))
	function toggle(key: string) {
		const next = collapsed.includes(key)
			? collapsed.filter((id) => id !== key)
			: [...collapsed, key]
		if (collapseKey) saveRoomOrder(collapseKey, next)
		setCollapsed(next)
	}
	const list = useRef<HTMLDivElement>(null)
	const standalone = !roomId && !onClose
	const Heading = standalone ? 'h1' : 'h2'
	const task = useChatTask()
	const query = filter.trim().toLowerCase()
	const full = !query && !onlyUnread
	const { sections, canOrganize } = layout
	const sectionOrder = useSectionOrder(layout, order, save, edit, full)
	const arranging = full && editing
	const sectionOf = (id: string) => layout.rooms[id]?.sectionId ?? null
	const sectionNames = new Map(sections.map((s) => [s.id, s.name]))
	const roomIndexes = new Map(
		order.rooms.map((room, index) => [room.id, index]),
	)
	const error = task.error ?? sectionOrder.task.error
	// Reveal the current room when opening the drawer or finishing a search.
	// Directory refreshes must not pull the list back while someone browses.
	useLayoutMeasure(() => {
		if (query) return
		list.current
			?.querySelector('[aria-current="page"]')
			?.scrollIntoView({ block: 'nearest' })
	}, [roomId, query])
	const groups = new Map<string, Array<ChatRoomSummary>>()
	for (const room of onlyUnread ? unread : rooms) {
		const sectionId = sectionOf(room.id)
		if (query) {
			const text = [
				room.name,
				handle(room.orgSlug),
				sectionNames.get(sectionId ?? ''),
				layout.rooms[room.id]?.topic,
			]
			if (!text.join(' ').toLowerCase().includes(query)) continue
		}
		const key = room.kind === 'direct' ? 'direct' : (sectionId ?? 'room')
		const group = groups.get(key)
		if (group) group.push(room)
		else groups.set(key, [room])
	}
	return (
		<nav
			aria-label="Conversations"
			css={{
				display: 'flex',
				flexDirection: 'column',
				height: '100%',
				minHeight: 0,
			}}
		>
			<Inline
				justify="between"
				wrap={false}
				css={{ ...chatHeader, paddingInline: spacing.sm, gap: spacing.xs }}
			>
				<Inline gap="xs" wrap={false}>
					<Heading
						css={{ ...heading, ...(standalone ? { fontSize: '1.5rem' } : {}) }}
					>
						Chat
					</Heading>
					<Badge tone="warning">Experimental</Badge>
				</Inline>
				<Inline gap="xs" wrap={false} css={{ flexShrink: 0 }}>
					<Button
						iconOnly
						variant="ghost"
						size="xs"
						aria-label="Refresh conversations"
						title="Refresh conversations"
						pending={task.pending}
						onClick={() =>
							void task.run(async () => {
								const result = await listChat({
									data: {
										orgSlug,
										order: order.rooms
											.slice(0, workspaceBadgeLimit)
											.map((room) => room.id),
									},
								})
								onRefresh(result.rooms, result.layout)
							})
						}
					>
						{renderIcon('refresh', { size: '14px' })}
					</Button>
					{onClose ? (
						<Button
							iconOnly
							variant="ghost"
							aria-label="Close conversations"
							onClick={onClose}
						>
							{renderIcon('close')}
						</Button>
					) : null}
				</Inline>
			</Inline>
			{error ? (
				<ChatError
					message={error}
					dismiss={() => {
						task.setError(null)
						sectionOrder.task.setError(null)
					}}
				/>
			) : null}
			{refreshError ? (
				<ChatError message="Saved. Refresh conversations to see the changes." />
			) : null}
			{unread.length || onlyUnread ? (
				<Inline css={{ paddingInline: spacing.sm, paddingTop: spacing.sm }}>
					<Button
						size="xs"
						variant={onlyUnread ? 'secondary' : 'ghost'}
						aria-pressed={onlyUnread}
						onClick={() => setOnlyUnread(!onlyUnread)}
					>
						Unread <Badge tone="accent">{unread.length}</Badge>
						{onlyUnread ? renderIcon('close', { size: '14px' }) : null}
					</Button>
				</Inline>
			) : null}
			{rooms.length > (standalone || onClose ? 1 : 6) ||
			filter ||
			sections.length > 0 ? (
				<div css={{ padding: spacing.sm, paddingBottom: 0 }}>
					<Input
						type="search"
						size="sm"
						aria-label="Filter conversations"
						placeholder="Find a conversation"
						value={filter}
						onChange={(event) => setFilter(event.currentTarget.value)}
						onKeyDown={(event) => {
							if (event.nativeEvent.isComposing) return
							if (event.key === 'Escape' && filter) {
								event.preventDefault()
								event.stopPropagation()
								setFilter('')
							}
							if (event.key === 'Enter' && query) {
								event.preventDefault()
								list.current
									?.querySelector<HTMLElement>('[data-conversation]')
									?.click()
							}
						}}
					/>
				</div>
			) : null}
			<Stack
				ref={list}
				gap="md"
				css={{
					padding: spacing.sm,
					overflowY: 'auto',
					overscrollBehavior: 'contain',
				}}
			>
				{onlyUnread && !unread.length ? (
					<p role="status" css={{ ...muted, padding: spacing.sm }}>
						No unread conversations
					</p>
				) : query && !groups.size ? (
					<p role="status" css={{ ...muted, padding: spacing.sm }}>
						No matching conversations
					</p>
				) : null}
				{[null, ...sections, 'direct' as const].map((entry) => {
					const direct = entry === 'direct'
					const section = entry === 'direct' ? null : entry
					const key = section?.id ?? (direct ? 'direct' : 'room')
					const title = direct ? 'Direct messages' : (section?.name ?? 'Rooms')
					const label = direct
						? 'New direct message'
						: section
							? 'Create room in ' + section.name
							: 'Create room'
					const group = groups.get(key) ?? []
					const canAdd = direct
						? canDirect
						: section
							? canCreate && canOrganize
							: canCreate
					if (
						!group.length &&
						(!full ||
							(!canAdd &&
								(!canOrganize || direct) &&
								(entry !== null || order.rooms.length < 2)))
					)
						return null
					if (!group.length && direct)
						return (
							<Button
								key={key}
								variant="ghost"
								css={{
									justifyContent: 'start',
									paddingInline: spacing.sm,
									color: colors.textMuted,
								}}
								onClick={() => onCreate('direct')}
							>
								{renderIcon('plus', { size: '14px' })}
								{label}
							</Button>
						)
					const collapsible =
						full && !!group.length && (group.length > 1 || !!section)
					const folded =
						collapsible && hydrated && !arranging && collapsed.includes(key)
					const canReorder =
						!direct &&
						full &&
						!folded &&
						(group.length > 1 || (canOrganize && sections.length > 0))
					const visible = folded
						? group.filter(
								(item) =>
									item.id === roomId || item.unreadCount || hasDraft(item),
							)
						: group
					const index = section ? sections.indexOf(section) : -1
					return (
						<Stack
							as="section"
							key={key}
							gap="xs"
							data-chat-section={key}
							{...(direct ? {} : sectionOrder.dropZone(section?.id ?? null))}
						>
							<Inline
								justify="between"
								gap="xs"
								wrap={false}
								css={{ minWidth: 0 }}
							>
								<h3
									{...(section ? sectionOrder.handle(section.id) : {})}
									title={title}
									css={{
										...heading,
										...clipped,
										flex: 1,
										color: colors.textMuted,
										fontSize: typography.fontSize.sm,
										paddingInlineStart: collapsible ? 0 : spacing.sm,
										...(section && canOrganize && full && sections.length > 1
											? {
													cursor: 'grab',
													'& button': { cursor: 'grab' },
													'&:active': { cursor: 'grabbing' },
												}
											: {}),
									}}
								>
									{collapsible ? (
										<Button
											variant="ghost"
											size="xs"
											aria-expanded={!folded}
											onClick={() => toggle(key)}
											css={{
												maxWidth: '100%',
												color: 'inherit',
												font: 'inherit',
												letterSpacing: 'inherit',
												paddingInline: spacing.xs,
												gap: spacing.xs,
											}}
										>
											{renderIcon(folded ? 'chevron-right' : 'chevron-down', {
												size: '10px',
											})}
											<bdi css={clipped}>{title}</bdi>
										</Button>
									) : (
										<bdi>{title}</bdi>
									)}
								</h3>
								<Inline gap="xs" wrap={false} css={{ flexShrink: 0, gap: 0 }}>
									{!entry &&
									full &&
									(order.rooms.length > 1 ||
										(canOrganize && sections.length > 1)) ? (
										<ReorderButton
											label="Reorder rooms"
											active={editing}
											toggle={() => setEditing(!editing)}
										/>
									) : null}
									{!entry && canOrganize && full && !arranging ? (
										<Button
											variant="ghost"
											size="xs"
											iconOnly
											aria-label="Create section"
											title="Create section"
											onClick={() => edit({ type: 'section' })}
										>
											{renderIcon('folder', { size: '14px' })}
										</Button>
									) : null}
									{section && canOrganize && !arranging ? (
										<Button
											variant="ghost"
											size="xs"
											iconOnly
											aria-label={'Section settings for ' + title}
											title="Section settings"
											onClick={() => edit({ type: 'section', section })}
										>
											{renderIcon('settings', { size: '14px' })}
										</Button>
									) : null}
									{!import.meta.env.SSR &&
									arranging &&
									section &&
									canOrganize &&
									sections.length > 1 ? (
										<MoveButtons order={sectionOrder} index={index} />
									) : null}
									{canAdd && !arranging ? (
										<Button
											variant="ghost"
											size="xs"
											iconOnly
											aria-label={label}
											title={label}
											onClick={() =>
												onCreate(
													direct ? 'direct' : 'room',
													section ?? undefined,
												)
											}
										>
											{renderIcon('plus', { size: '14px' })}
										</Button>
									) : null}
								</Inline>
							</Inline>
							{!group.length && section ? (
								<p
									css={{
										...muted,
										paddingInline: spacing.sm,
										fontSize: typography.fontSize.xs,
									}}
								>
									No rooms
								</p>
							) : null}
							{visible.map((room, localIndex) => {
								const index = roomIndexes.get(room.id) ?? -1
								const external = room.orgSlug !== orgSlug
								const selected = !external && room.id === roomId
								const draft = !external && hasDraft(room)
								const content = (
									<>
										{direct ? (
											<UserAvatar
												displayName={room.name.replace(/^@/, '')}
												avatarUrl={null}
												size={24}
												variant="well"
											/>
										) : (
											chatIcon('hash')
										)}
										<span css={{ ...clipped, textAlign: 'start' }}>
											<bdi>{room.name}</bdi>
											{external ? (
												<span
													css={{
														...clipped,
														color: colors.textMuted,
														fontSize: typography.fontSize.xs,
													}}
												>
													{handle(room.orgSlug)}
												</span>
											) : null}
										</span>
										{draft ? (
											<span
												title="Unsent draft"
												aria-hidden="true"
												css={{
													display: 'inline-flex',
													color: colors.textMuted,
													marginInlineStart: 'auto',
												}}
											>
												{renderIcon('edit', { size: '14px' })}
											</span>
										) : null}
										{room.unreadCount ? (
											<Badge
												tone="accent"
												aria-label={`${room.unreadCount} unread`}
												css={{ marginInlineStart: draft ? 0 : 'auto' }}
											>
												{room.unreadCount > 99 ? '99+' : room.unreadCount}
											</Badge>
										) : null}
									</>
								)
								const canEdit =
									!direct && room.canManage && !external && !arranging
								const rowStyle = {
									fontWeight: room.unreadCount || selected ? 650 : 450,
									color: room.unreadCount ? colors.text : colors.textMuted,
									width: '100%',
									minWidth: 0,
									justifyContent: 'flex-start',
									paddingInline: spacing.sm,
									gap: spacing.sm,
									'&[aria-current=page]': {
										background: canEdit ? 'transparent' : colors.primarySoft,
										color: colors.primaryText,
									},
								}
								const row = external ? (
									<Button
										data-conversation=""
										key={room.id}
										href={room.href}
										variant="ghost"
										css={rowStyle}
										title={room.name}
									>
										{content}
									</Button>
								) : (
									<Button
										data-conversation=""
										key={room.id}
										variant="ghost"
										css={rowStyle}
										aria-current={selected ? 'page' : undefined}
										aria-description={draft ? 'Unsent draft' : undefined}
										title={room.name}
										onClick={() => {
											setFilter('')
											onSelect(room.id)
										}}
									>
										{content}
									</Button>
								)
								if (direct) return row
								const arrows = arranging && group.length > 1
								return (
									<div
										key={room.id}
										{...(canReorder
											? order.dragProps(index, sectionOrder.transfer)
											: {})}
										css={{
											display: 'grid',
											gridTemplateColumns: 'minmax(0,1fr) auto',
											alignItems: 'center',
											position: 'relative',
											...(selected && canEdit
												? {
														background: colors.primarySoft,
														...getControlCornerCss(),
													}
												: {}),
											'@media (hover:hover) and (pointer:fine) and (min-width: 44rem)':
												{
													'&:not(:hover):not(:focus-within) [data-room-settings]':
														{ opacity: 0 },
												},
										}}
									>
										{row}
										{canEdit ? (
											<Button
												variant="ghost"
												size="xs"
												data-room-settings=""
												iconOnly
												aria-label={'Room settings for ' + room.name}
												title="Room settings"
												onClick={() => edit({ type: 'room', room })}
												css={{ color: colors.textMuted }}
											>
												{renderIcon('settings', { size: '14px' })}
											</Button>
										) : null}
										{!import.meta.env.SSR && arrows ? (
											<MoveButtons
												order={{
													rooms: group,
													move: (from, to) =>
														order.move(
															roomIndexes.get(group[from]!.id)!,
															roomIndexes.get(group[to]!.id)!,
														),
												}}
												index={localIndex}
											/>
										) : null}
									</div>
								)
							})}
						</Stack>
					)
				})}
			</Stack>
		</nav>
	)
}

export function RoomDialog({
	teamNames,
	sections,
	initialSection,
	save,
	orgSlug,
	kind,
	onClose,
	onCreated,
}: {
	orgSlug: string
	sections?: Array<ChatSection>
	teamNames?: Record<string, string>
	initialSection?: ChatSection
	save?: SaveSettings
	kind: Kind
	onClose: () => void
	onCreated: (room: ChatRoomSummary) => void
}) {
	const direct = kind === 'direct'
	const [section, choose] = useState(initialSection)
	const [synced, sync] = useState(!!initialSection)
	const [name, setName] = useState('')
	const task = useChatTask()
	return (
		<Dialog
			open
			onClose={() => {
				if (!task.pending) onClose()
			}}
			title={direct ? 'New direct message' : 'Create room'}
			description={
				direct
					? 'Only the two of you and your connected agents can take part.'
					: undefined
			}
		>
			<form
				css={stackCss()}
				onSubmit={(event) => {
					event.preventDefault()
					void task.run(async () => {
						if (!direct && section && save) {
							await save({
								type: 'createRoom',
								name: name.trim(),
								placement: {
									id: section.id,
									revision: section.revision,
									synced,
								},
							})
							return
						}
						const result = await performChatAction(orgSlug, {
							type: 'create',
							kind,
							...(direct
								? { username: name.trim(), name: handle(name.trim()) }
								: { name: name.trim() }),
						})
						if (!('room' in result))
							throw new Error(
								'Refresh the conversation list to find your new room.',
							)
						onCreated(result.room)
					})
				}}
			>
				<Field label={direct ? 'Username' : 'Room name'}>
					<Input
						required
						autoComplete="off"
						value={name}
						maxLength={direct ? 64 : 80}
						placeholder={direct ? '@username' : 'Project planning'}
						onChange={(event) => setName(event.currentTarget.value)}
					/>
				</Field>
				{!direct && sections?.length ? (
					<RoomPlacement
						teamNames={teamNames}
						sections={sections}
						section={section}
						choose={choose}
						sync={sync}
						synced={synced}
						creating
					/>
				) : null}
				{task.error ? <ChatError message={task.error} /> : null}
				<DialogActions>
					<Button
						type="button"
						variant="secondary"
						disabled={task.pending}
						onClick={onClose}
					>
						Cancel
					</Button>
					<Button
						type="submit"
						pending={task.pending}
						disabled={!name.trim()}
						pendingLabel={direct ? 'Starting…' : 'Creating…'}
					>
						{direct ? 'Start conversation' : 'Create room'}
					</Button>
				</DialogActions>
			</form>
		</Dialog>
	)
}
