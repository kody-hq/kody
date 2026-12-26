/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'
import {
	createContext,
	useContext,
	useMemo,
	useRef,
	useState,
	type ReactNode,
} from 'react'
import { Alert } from '../../components/alert.tsx'
import { Button } from '../../components/button.tsx'
import { ErrorAgentPromptButton } from '../../components/error-agent-prompt-button.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import { UserAvatar } from '../../components/user-avatar.tsx'
import { buildErrorAgentPrompt } from '#universal/error-agent-prompt.ts'
import type {
	ChatActor,
	ChatMessage,
	ChatSnapshot,
} from '#universal/kody-chat.ts'
import { actorColor } from '#universal/collaboration-color.ts'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'

// A dialog normally restores focus to its opener. Menu items unmount on
// selection, so remember their trigger instead. Leave other openers alone.
export function useMenuDialog(open: boolean) {
	const trigger = useRef<HTMLButtonElement>(null)
	const [viaMenu, setViaMenu] = useState(false)
	if (!open && viaMenu) setViaMenu(false)
	function fromMenu(show: () => void) {
		return () => {
			setViaMenu(true)
			show()
		}
	}
	return { trigger, fromMenu, finalFocus: viaMenu ? trigger : undefined }
}

export const muted: CSSObject = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
	lineHeight: 1.5,
}
export const clipped: CSSObject = {
	display: 'block',
	minWidth: 0,
	overflow: 'hidden',
	textOverflow: 'ellipsis',
	whiteSpace: 'nowrap',
}
export const heading: CSSObject = {
	margin: 0,
	fontFamily: typography.fontFamilyDisplay,
	fontWeight: 700,
	fontSize: typography.fontSize.base,
	letterSpacing: '-0.015em',
	lineHeight: 1.25,
}
export const chatHeader: CSSObject = {
	boxSizing: 'border-box',
	minHeight: 56,
	flexShrink: 0,
	padding: `${spacing.sm} ${spacing.md}`,
	borderBottom: `1px solid ${colors.borderSubtle}`,
}
// The sidebars have rem minimum widths. Fold them away before enlarged
// text leaves too little room for the conversation and its composer.
export const narrowChat = '@container chat (max-width: max(700px, 43.75rem))'
export const singlePaneChat =
	'@container chat (max-width: max(900px, 56.25rem))'
export const compactChat = '@container chat (max-width: max(1000px, 62.5rem))'

export const tightComposer = '@container composer (max-width: 19rem)'
// Keep touch targets usable in a narrow room with enlarged text.
export const tightToolbar: CSSObject = {
	[tightComposer]: {
		gap: 0,
		'& button': { minWidth: 44, minHeight: 44 },
	},
}

// Chat-specific toolbar glyphs use the same stroke weight as the shared icons.
const glyphs = {
	download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
	tab: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM2 9h20M6 6.5h.01M9 6.5h.01',
	thread:
		'M5 3h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 18h7l5 3v-4a2 2 0 0 0 1-2V9M7 7h7M7 10h4',
	stop: 'M6 6h12v12H6z',
	bellOff:
		'M3 3l18 18M6 6a6 6 0 0 0-1 4c0 4-2 5-2 7h14M10 21h4M10 3a6 6 0 0 1 8 6c0 2 .3 3 1 4',
	bell: 'M18 9a6 6 0 0 0-12 0c0 5-2 6-2 8h16c0-2-2-3-2-8M10 21h4',
	hash: 'M10 3 6 21M18 3l-4 18M4 9h17M3 15h17',
	paperclip:
		'm20 11-8.6 8.6a6 6 0 0 1-8.5-8.5l8.3-8.3a4 4 0 0 1 5.7 5.7l-8.3 8.3a2 2 0 0 1-2.8-2.8l8-8',
	mic: 'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 11v1a7 7 0 0 0 14 0v-1M12 19v3',
	camera:
		'M3 7a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM15 10l6-4v12l-6-4',
	send: 'M12 20V4m-7 7 7-7 7 7',
	reply: 'M10 5 3 12l7 7v-4c6 0 9 1 11 4-1-7-4-10-11-10z',
	smile:
		'M20.8 10A9 9 0 1 1 14 3.2M8 14a5 5 0 0 0 8 0M9 10h.01M15 10h.01M19 2v6m-3-3h6',
	question:
		'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9.5 9.5a2.5 2.5 0 1 1 4 2c-1 .7-1.5 1-1.5 2M12 17h.01',
	invite:
		'M15 21v-2a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v2M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M19 8v6m-3-3h6',
	leave: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
	trash: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
}
export function chatIcon(name: keyof typeof glyphs, size = 18) {
	return (
		<svg
			aria-hidden="true"
			focusable="false"
			viewBox="0 0 24 24"
			width={size}
			height={size}
			fill="none"
			stroke="currentColor"
			strokeWidth="1.9"
			strokeLinecap="round"
			strokeLinejoin="round"
			css={{ flexShrink: 0 }}
		>
			<path d={glyphs[name]} />
		</svg>
	)
}

export function handle(username: string) {
	return username.startsWith('@') ? username : `@${username}`
}

export function actorDetails(actor: ChatActor, includeAccount = true) {
	return [
		...new Set([
			includeAccount ? handle(actor.username) : null,
			actor.profile,
			actor.source === 'package'
				? 'package · ' + actor.id.slice(0, 8)
				: actor.source,
		]),
	]
		.filter((text) => text && text !== actor.name)
		.join(' · ')
}

const RoomActors = createContext<ReadonlyMap<string, ChatActor>>(new Map())

// Read current display details by stable room ID without rewriting an event's
// historical authorship or using its old handle for a new mention.
export function useRoomActor(actor: ChatActor) {
	return useContext(RoomActors).get(actor.id) ?? actor
}

// A quoted line can appear in the room, a thread and the next draft at
// the same time. Keep the excerpt anchored across live name changes.
export function ReplyPreview({ message }: { message: ChatMessage }) {
	const actor = useRoomActor(message.actor)
	return (
		<Inline as="span" wrap={false} css={{ flex: 1, textAlign: 'start' }}>
			<bdi
				title={actor.name}
				css={{
					...clipped,
					flex: '0 1 clamp(4rem, 34%, 10rem)',
					color: colors.text,
					fontWeight: 600,
					[tightComposer]: { flex: 1 },
				}}
			>
				{actor.name}
			</bdi>
			<bdi
				css={{
					...clipped,
					flex: 1,
					color: colors.textMuted,
					fontWeight: 450,
					paddingInlineStart: spacing.sm,
					borderInlineStart: '1px solid ' + colors.border,
					[tightComposer]: visuallyHiddenCss,
				}}
			>
				{message.deleted
					? 'Message deleted'
					: message.text || message.attachments[0]?.name}
			</bdi>
		</Inline>
	)
}

// A socket event has the original author, without a viewer-specific image.
// Current photos (including explicit removals) also supersede old page reads.
export function ChatActorProvider({
	snapshot: { self, participants },
	children,
}: {
	snapshot: Pick<ChatSnapshot, 'self' | 'participants'>
	children: ReactNode
}) {
	const actors = useSameEntries(
		useMemo(() => {
			const byId = new Map([[self.id, self]])
			for (const { actor } of participants) byId.set(actor.id, actor)
			return byId
		}, [participants, self]),
	)
	return <RoomActors value={actors}>{children}</RoomActors>
}

// The roster is a new list on every heartbeat, usually around the same
// people. A lookup with the same entries keeps its identity, so only a real
// change re-renders the rows that read it.
export function useSameEntries<Key, Value>(next: Map<Key, Value>) {
	const [kept, keep] = useState(next)
	if (
		kept === next ||
		(kept.size === next.size &&
			[...next].every(
				([key, value]) => kept.has(key) && kept.get(key) === value,
			))
	)
		return kept
	keep(next)
	return next
}

export function Avatar({
	actor,
	online,
	size = 36,
}: {
	actor: ChatActor
	online?: boolean
	size?: number
}) {
	const current = useRoomActor(actor).avatarUrl
	const url = current === undefined ? (actor.avatarUrl ?? null) : current
	const [failedUrl, setFailedUrl] = useState<string | null>(null)
	// A private photo can become visible again under the same cache key.
	if (failedUrl && failedUrl !== url) setFailedUrl(null)
	return (
		<span
			aria-hidden="true"
			onError={url ? () => setFailedUrl(url) : undefined}
			css={{ display: 'inline-flex', position: 'relative', flexShrink: 0 }}
		>
			{actor.kind === 'agent' ? (
				<span
					css={{
						width: size,
						height: size,
						borderRadius: radius.lg,
						display: 'grid',
						placeItems: 'center',
						background: `color-mix(in srgb, ${actorColor(actor.id)} 16%, ${colors.surface})`,
						color: `color-mix(in srgb, ${actorColor(actor.id)} 55%, ${colors.text})`,
					}}
				>
					{renderIcon('robot', { size: `${Math.round(size * 0.55)}px` })}
				</span>
			) : (
				<UserAvatar
					size={size}
					avatarUrl={url === failedUrl ? null : url}
					displayName={actor.name.replace(/^@/, '') || actor.username}
					tint={actorColor(actor.id)}
				/>
			)}
			{online !== undefined ? (
				<span
					css={{
						position: 'absolute',
						insetInlineEnd: -1,
						bottom: -1,
						width: 9,
						height: 9,
						borderRadius: radius.full,
						border: `2px solid ${colors.surface}`,
						background: online ? colors.primary : colors.fieldBorder,
					}}
				/>
			) : null}
		</span>
	)
}

export function ChatEmpty({
	icon,
	title,
	children,
	actions,
	pageTitle = false,
}: {
	icon: ReactNode
	title: string
	children?: ReactNode
	actions?: ReactNode
	pageTitle?: boolean
}) {
	const Heading = pageTitle ? 'h1' : 'h2'
	return (
		<Stack
			align={pageTitle ? 'center' : 'start'}
			css={{
				margin: pageTitle ? 'auto' : 0,
				padding: spacing.lg,
				maxWidth: pageTitle ? '28rem' : '40rem',
				boxSizing: 'border-box',
				textAlign: pageTitle ? 'center' : 'start',
				overflowWrap: 'anywhere',
			}}
		>
			<span
				aria-hidden="true"
				css={{
					display: 'grid',
					placeItems: 'center',
					width: 48,
					height: 48,
					color: colors.primaryText,
					background: colors.primarySoft,
					borderRadius: radius.lg,
				}}
			>
				{icon}
			</span>
			<Stack gap="sm">
				<Heading
					css={{
						...heading,
						fontSize: pageTitle ? '1.75rem' : '1.45rem',
						textWrap: 'balance',
					}}
				>
					{title}
				</Heading>
				{children ? <div css={muted}>{children}</div> : null}
			</Stack>
			{actions ? (
				<Inline justify={pageTitle ? 'center' : 'start'}>{actions}</Inline>
			) : null}
		</Stack>
	)
}

export function useChatTask() {
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	async function run(task: () => Promise<unknown>) {
		if (pending) return
		setPending(true)
		setError(null)
		try {
			await task()
		} catch (cause) {
			setError(
				cause instanceof Error
					? cause.message
					: 'Check your connection and try again.',
			)
		} finally {
			setPending(false)
		}
	}
	return { run, pending, error, setError }
}

export function ChatError({
	message,
	dismiss,
}: {
	message: string
	dismiss?: () => void
}) {
	return (
		<Alert
			tone="error"
			role="alert"
			css={{ overflowWrap: 'anywhere', padding: spacing.sm }}
		>
			<Inline wrap={false} align="start" justify="between">
				<span>{message}</span>
				{dismiss ? (
					<Button
						type="button"
						size="xs"
						variant="ghost"
						iconOnly
						aria-label="Dismiss error"
						onClick={dismiss}
					>
						{renderIcon('close')}
					</Button>
				) : null}
			</Inline>
			<ErrorAgentPromptButton
				variant="chip"
				prompt={buildErrorAgentPrompt({
					activity: 'Using Kody Chat in the browser',
					errorMessage: message,
					nextSteps: [
						'Check my connection and room access. Ask before retrying a message or changing permissions.',
					],
				})}
			/>
		</Alert>
	)
}
