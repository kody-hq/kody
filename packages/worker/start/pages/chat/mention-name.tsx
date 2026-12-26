/** @jsxImportSource @emotion/react */
import {
	createContext,
	useContext,
	useMemo,
	type ReactNode,
	type RefObject,
} from 'react'
import type { ChatActor, ChatSnapshot } from '#universal/kody-chat.ts'
import { MessageEdits } from './edit-message.tsx'
import { Button } from '../../components/button.tsx'
import type { ComposerHandle } from './composer.tsx'
import { mentionHandle } from './mentions.tsx'
import {
	actorDetails,
	clipped,
	handle,
	useRoomActor,
	useSameEntries,
} from './shared.tsx'

type Target = {
	composer: RefObject<ComposerHandle | null>
	handles: Map<string, string>
	people: Map<string, ChatActor>
}
const Destination = createContext<Target | undefined>(undefined)
const Dismiss = createContext<(() => void) | undefined>(undefined)

// The nearest composer owns the selection, even if a message is rendered
// through a portal. A historical display name never chooses the recipient.
export function MentionProvider({
	snapshot: { room, participants, paused, events },
	composer,
	thread = false,
	children,
}: {
	snapshot: ChatSnapshot
	composer: Target['composer']
	thread?: boolean
	children: ReactNode
}) {
	const allowed =
		!paused &&
		room.actions.includes('mention') &&
		(thread ? room.actions.includes('thread') : room.canWrite)
	const roster = useMemo(() => {
		const handles = new Map<string, string>()
		const people = new Map<string, ChatActor>()
		for (const participant of participants) {
			const tag = mentionHandle(participant)
			if (tag) handles.set(participant.actor.id, tag)
			if (tag && participant.actor.kind === 'human')
				people.set(participant.actor.username, participant.actor)
		}
		return { handles, people }
	}, [participants])
	const handles = useSameEntries(roster.handles)
	const people = useSameEntries(roster.people)
	const target = useMemo(
		() => (allowed ? { handles, composer, people } : undefined),
		[allowed, handles, composer, people],
	)
	return (
		<MessageEdits thread={thread} events={thread ? undefined : events}>
			<Destination value={target}>{children}</Destination>
		</MessageEdits>
	)
}

export function DismissOnMention({
	close,
	children,
}: {
	close: () => void
	children: ReactNode
}) {
	return <Dismiss value={close}>{children}</Dismiss>
}

export function MentionDetails({ actor: author }: { actor: ChatActor }) {
	const actor = useRoomActor(author)
	const person = useContext(Destination)?.people.get(actor.username)
	if (!person) return <bdi>{actorDetails(actor)}</bdi>
	const details = actorDetails(actor, false)
	return (
		<>
			<MentionName actor={person} displayHandle={person.username} />
			{details ? (
				<>
					{' '}
					· <bdi>{details}</bdi>
				</>
			) : null}
		</>
	)
}

export function MentionName({
	actor: author,
	displayHandle,
	compact = false,
}: {
	actor: ChatActor
	displayHandle?: string
	compact?: boolean
}) {
	const actor = useRoomActor(author)
	const target = useContext(Destination)
	const close = useContext(Dismiss)
	const tag = target?.handles.get(actor.id)
	const name = (
		<bdi>{displayHandle ? (tag ?? handle(displayHandle)) : actor.name}</bdi>
	)
	if (!target || !tag)
		return compact ? (
			<span css={clipped} title={actor.name}>
				{name}
			</span>
		) : (
			name
		)
	return (
		<Button
			variant="ghost"
			type="button"
			size="xs"
			title={
				(compact ? actor.name + ' · ' : '') +
				'Mention ' +
				tag +
				' · ' +
				actorDetails(actor)
			}
			aria-label={(displayHandle ? 'Insert ' : 'Mention ') + tag}
			css={{
				display: 'inline',
				font: 'inherit',
				color: 'inherit',
				verticalAlign: 'baseline',
				textAlign: 'inherit',
				whiteSpace: 'normal',
				overflowWrap: 'anywhere',
				...(compact && { ...clipped, maxWidth: '100%' }),
				minHeight: 0,
				padding: 0,
				'&:hover': { textDecoration: 'underline' },
			}}
			onMouseDown={(event) => event.preventDefault()}
			onClick={() => {
				close?.()
				target.composer.current?.mention(
					tag,
					actor.kind === 'agent' ? actor.id : null,
				)
			}}
		>
			{name}
		</Button>
	)
}
