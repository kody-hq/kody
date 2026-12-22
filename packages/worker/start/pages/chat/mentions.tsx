/** @jsxImportSource @emotion/react */
import type { ReactNode } from 'react'
import { chatMentions } from '@kody-internal/shared/chat-mentions.ts'
import { chatLinks } from '#universal/chat-links.ts'
import type {
	ChatBotMention,
	ChatParticipant,
	ChatSnapshot,
} from '#universal/kody-chat.ts'
import { colors, radius } from '#universal/styles/tokens.ts'
import { handle } from './shared.tsx'

export function restrictedMention(room: ChatSnapshot['room'], text: string) {
	if (
		!text.includes('@') ||
		(room.actions.includes('mention') && room.actions.includes('mention_team'))
	)
		return
	for (const { mention } of chatMentions(text)) {
		if (
			!room.actions.includes(
				/^@team\//i.test(mention) ? 'mention_team' : 'mention',
			)
		)
			return mention
	}
}

export function messageText(
	text: string,
	{ links, previews } = chatLinks(text),
) {
	if (!text.includes('@') && !links.length) return text
	const output: Array<ReactNode> = []
	let start = 0
	let nextLink = 0
	function through(offset: number) {
		for (; nextLink < links.length; nextLink++) {
			const link = links[nextLink]!
			if (link.end > offset) break
			if (link.start < start) continue
			const preview = previews.find((item) => item.href === link.href)
			output.push(text.slice(start, link.start))
			output.push(
				<a
					key={'link-' + link.start}
					href={link.href}
					target="_blank"
					rel="noopener noreferrer nofollow ugc"
					css={{
						color: colors.primaryText,
						textDecoration: 'underline',
						textUnderlineOffset: '0.15em',
					}}
				>
					<bdi>
						{preview?.target.kind === 'x'
							? preview.target.url.slice(8)
							: link.href}
					</bdi>
				</a>,
			)
			start = link.end
		}
	}
	for (const { mention, end } of chatMentions(text)) {
		through(end - mention.length)
		output.push(text.slice(start, end - mention.length))
		output.push(
			<span
				key={end}
				css={{
					background: colors.primarySoft,
					color: colors.primaryText,
					fontWeight: 650,
					borderRadius: radius.sm,
				}}
			>
				{mention}
			</span>,
		)
		start = end
	}
	through(text.length)
	if (!start) return text
	output.push(text.slice(start))
	return output
}

export function mentionHandle({ actor, stopped, botHandle }: ChatParticipant) {
	if (stopped || actor.source === 'system') return
	if (actor.kind === 'human') return handle(actor.username)
	if (botHandle) return handle(botHandle)
}

export function joinedBots(participants: ChatSnapshot['participants']) {
	const bots = new Map<string, ChatParticipant['actor']>()
	for (const { actor, botHandle, stopped } of participants)
		if (actor.kind === 'agent' && botHandle && !stopped)
			bots.set(botHandle, actor)
	return bots
}

// Bind a typed handle once, while editing, and keep the same actor through
// subsequent keystrokes, a roster refresh, and a failed send. Selecting a
// suggestion explicitly can replace a stale binding.
export function bindBotMentions(
	bots: ReturnType<typeof joinedBots>,
	text: string,
	previous: Array<ChatBotMention>,
	selected?: string,
	previousText = '',
) {
	if (!text.includes('@')) return []
	const names = new Set<string>()
	for (const part of chatMentions(text)) if (!part.team) names.add(part.handle)
	const retained = new Map(previous.map((item) => [item.handle, item]))
	const priorNames = new Set<string>()
	if (previousText.includes('@'))
		for (const part of chatMentions(previousText))
			if (!part.team) priorNames.add(part.handle)
	const result: Array<ChatBotMention> = []
	for (const name of names) {
		const old = retained.get(name)
		const bot = bots.get(name)
		if (old && selected !== handle(name)) result.push(old)
		else if (bot && (!priorNames.has(name) || selected === handle(name)))
			result.push({ handle: name, participant_id: bot.id })
	}
	return result
}

function mentionRange(text: string, caret: number) {
	const match = /(?:^|[\s,])[([{"'“‘]*(@(?:team\/)?[a-z0-9-]*)$/i.exec(
		text.slice(0, caret),
	)
	if (!match?.[1]) return
	const query = match[1].toLowerCase()
	const start = caret - query.length
	const end =
		start +
		(/^@(?:team\/)?[a-z0-9-]*/i.exec(text.slice(start))?.[0].length ??
			query.length)
	return { query, start, end }
}

export function mentionEdit(
	text: string,
	tag: string,
	start: number,
	end: number,
	suggestion = false,
) {
	const range =
		!suggestion && start === end ? mentionRange(text, start) : undefined
	if (range && tag.toLowerCase().startsWith(range.query)) {
		start = range.start
		end = range.end
	}
	const before = text.slice(0, start)
	const after = text.slice(end)
	const left = before && !/(?:^|[\s,])[([{"'“‘]*$/.test(before) ? ' ' : ''
	const right = /^[\s,!?;:)}\]"'”’…]|^\.(?![\w-])/.test(after) ? '' : ' '
	const prefix = before + left + tag + right
	return {
		value: prefix + after,
		position: prefix.length + Number(after.startsWith(' ')),
	}
}

export function mentionSuggestions(
	snapshot: Pick<ChatSnapshot, 'room' | 'participants' | 'teamSlugs'>,
	text: string,
	caret: number | null,
) {
	if (caret === null) return null
	const range = mentionRange(text, caret)
	if (!range) return null
	const { query, start, end } = range
	const matches = (option: string) => option.toLowerCase().startsWith(query)
	const people = new Set<string>()
	const bots = new Set<string>()
	if (snapshot.room.actions.includes('mention')) {
		for (const participant of snapshot.participants) {
			const tag = mentionHandle(participant)
			if (!tag) continue
			const { actor } = participant
			if (actor.kind === 'human') {
				if (matches(tag)) people.add(tag)
			} else if (
				matches(tag) ||
				matches(handle(actor.name)) ||
				(actor.profile && matches(handle(actor.profile)))
			)
				bots.add(tag)
		}
	}
	const teams = snapshot.room.actions.includes('mention_team')
		? snapshot.teamSlugs.map((slug) => `@team/${slug}`).filter(matches)
		: []
	// Keep both bots and team syntax discoverable in a room with many people.
	const places = teams.length ? 7 : 8
	const options = [...people].slice(0, places - Number(bots.size > 0))
	options.push(...[...bots].slice(0, places - options.length))
	options.push(...teams.slice(0, 8 - options.length))
	if (!options.length) return null
	return { options, start, end }
}
