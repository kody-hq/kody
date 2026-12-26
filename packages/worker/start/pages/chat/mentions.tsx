/** @jsxImportSource @emotion/react */
import { Fragment, type ReactNode } from 'react'
import { chatMentions } from '@kody-internal/shared/chat-mentions.ts'
import { chatLinks } from '#universal/chat-links.ts'
import type {
	ChatActor,
	ChatBotMention,
	ChatParticipant,
	ChatSnapshot,
} from '#universal/kody-chat.ts'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'
import { renderHighlightedCode } from '../../components/syntax-highlight.tsx'
import { plainHighlightedCode } from '#universal/highlighted-code.ts'
import { workspaceProse } from '../workspace-prose.ts'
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

/**
 * Fenced blocks and inline code in a message, in order. Only these two
 * Markdown forms are read: a message is otherwise plain text.
 */
export function chatCode(text: string) {
	const ranges: Array<{
		start: number
		end: number
		code: string
		lang?: string
	}> = []
	if (!text.includes('`')) return ranges
	// A fence opens and closes on lines of their own. Its range takes the
	// line breaks around it, which the block's own box replaces.
	const fence = /(?:^|\n)```([^\n`]*)\n([\s\S]*?)\n```[^\S\n]*(?:\n|$)/g
	const inline = /`([^`\n]+)`/g
	let from = 0
	const inlineThrough = (to: number) => {
		inline.lastIndex = from
		for (let match; (match = inline.exec(text)) && inline.lastIndex <= to;)
			ranges.push({
				start: match.index,
				end: inline.lastIndex,
				code: match[1]!,
			})
	}
	for (const match of text.matchAll(fence)) {
		inlineThrough(match.index)
		from = match.index + match[0].length
		ranges.push({
			start: match.index,
			end: from,
			code: match[2]!,
			lang: match[1]!.trim(),
		})
	}
	inlineThrough(text.length)
	return ranges
}

const inlineCodeCss = {
	fontFamily: workspaceProse.code.fontFamily,
	background: workspaceProse.code.background,
	borderRadius: radius.sm,
	fontSize: '0.9em',
	paddingInline: spacing.xs,
}

// The block scrolls sideways on its own, so a long line never widens the
// message list.
const codeBlockCss = {
	'& pre': {
		...workspaceProse.code,
		margin: `${spacing.xs} 0`,
		maxWidth: '100%',
		boxSizing: 'border-box' as const,
		overflowX: 'auto' as const,
		whiteSpace: 'pre' as const,
		overflowWrap: 'normal' as const,
		fontSize: '0.8125rem',
		lineHeight: 1.55,
		tabSize: 2,
	},
}

export function messageText(text: string, { links } = chatLinks(text)) {
	const code = chatCode(text)
	if (!code.length) return plainMessageText(text, links)
	const output: Array<ReactNode> = []
	let start = 0
	const plain = (end: number) => {
		if (end <= start) return
		output.push(
			<Fragment key={'text-' + start}>
				{plainMessageText(
					text.slice(start, end),
					links.flatMap((link) =>
						link.start >= start && link.end <= end
							? [{ ...link, start: link.start - start, end: link.end - start }]
							: [],
					),
				)}
			</Fragment>,
		)
	}
	for (const range of code) {
		plain(range.start)
		output.push(
			range.lang === undefined ? (
				<code key={'code-' + range.start} dir="ltr" css={inlineCodeCss}>
					{range.code}
				</code>
			) : (
				<div key={'code-' + range.start} dir="ltr" css={codeBlockCss}>
					{renderHighlightedCode(plainHighlightedCode(range.code, range.lang))}
				</div>
			),
		)
		start = range.end
	}
	plain(text.length)
	return output
}

function plainMessageText(
	text: string,
	links: ReturnType<typeof chatLinks>['links'],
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
					<bdi>{link.href}</bdi>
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

export function botMentionChange(
	bots: ReturnType<typeof joinedBots>,
	previous: ChatBotMention,
) {
	for (const [tag, actor] of bots)
		if (actor.id === previous.participant_id)
			return `@${previous.handle} is now @${tag}`
	return `Bot unavailable · @${previous.handle}`
}

// A draft remembers who each handle meant even while editing temporarily
// removes a token boundary or Undo restores the entire draft. Only an
// explicit pick may switch recipients before the draft is sent.
// Null records a person, so a later bot can never take over their mention.
export function bindBotMentions(
	bots: ReturnType<typeof joinedBots>,
	text: string,
	bindings: Map<string, string | null>,
	selected?: { tag: string; botId: string | null },
) {
	const result: Array<ChatBotMention> = []
	if (!text.includes('@')) return result
	const seen = new Set<string>()
	for (const { handle: name, team } of chatMentions(text)) {
		if (team || seen.has(name)) continue
		seen.add(name)
		if (selected?.tag === handle(name)) bindings.set(name, selected.botId)
		else if (!bindings.has(name)) bindings.set(name, bots.get(name)?.id ?? null)
		const id = bindings.get(name)
		if (id) result.push({ handle: name, participant_id: id })
	}
	return result
}

export function mentionRange(text: string, caret: number) {
	const match =
		/(?:^|[\s,])[([{"'“‘]*(@(?:team\/)?(?:[\p{L}\p{N}\p{M}_-]|[’'](?=\p{L}))*)$/iu.exec(
			text.slice(0, caret),
		)
	if (!match?.[1]) return
	const query = match[1].toLowerCase()
	const start = caret - match[1].length
	const end =
		start +
		(/^@(?:team\/)?(?:[\p{L}\p{N}\p{M}_-]|[’'](?=\p{L}))*/iu.exec(
			text.slice(start),
		)?.[0].length ?? query.length)
	// Don't offer to replace part of a link, email address or Markdown label.
	if (/^[/.]\w/.test(text.slice(end)) || text.startsWith('](', end)) return
	return { query, start, end }
}

export function mentionEdit(
	text: string,
	tag: string,
	start: number,
	end: number,
	source: 'name' | 'suggestion' | 'trigger' = 'name',
) {
	const range =
		source === 'name' && start === end ? mentionRange(text, start) : undefined
	if (range && tag.toLowerCase().startsWith(range.query)) {
		start = range.start
		end = range.end
	}
	const before = text.slice(0, start)
	const after = text.slice(end)
	const left = before && !/(?:^|[\s,])[([{"'“‘]*$/.test(before) ? ' ' : ''
	const trigger = source === 'trigger'
	const separate = trigger
		? /^[\p{L}\p{N}@_-]/u.test(after)
		: !/^[\s,!?;:)}\]"'”’…]|^\.(?![\w-])/.test(after)
	const replacement = left + tag + (separate ? ' ' : '')
	// Leave the caret immediately after a trigger to continue the search.
	// For a finished mention, advance through a single existing space too.
	return {
		start,
		end,
		replacement,
		value: before + replacement + after,
		position:
			start +
			left.length +
			tag.length +
			Number(!trigger && (separate || after.startsWith(' '))),
	}
}

export type MentionOption = {
	tag: string
	actor?: ChatActor
	unavailable?: boolean
}

type Roster = Pick<ChatSnapshot, 'room' | 'participants' | 'teamSlugs'>

function mentionDirectory({ room, participants, teamSlugs }: Roster) {
	const directory = new Map<string, ChatActor | undefined>()
	if (room.actions.includes('mention')) {
		for (const participant of participants) {
			const tag = mentionHandle(participant)
			if (tag && !directory.has(tag)) directory.set(tag, participant.actor)
		}
	}
	if (room.actions.includes('mention_team'))
		for (const slug of teamSlugs) directory.set('@team/' + slug, undefined)
	return directory
}

// Keep the rows under the pointer and keyboard highlight still until the
// sender edits the query. Never substitute a new owner for a visible handle.
export function refreshSuggestions(
	matches: ReturnType<typeof mentionSuggestions>,
	current: Roster,
) {
	if (!matches) return null
	const directory = mentionDirectory(current)
	const options = matches.options.map((option): MentionOption => {
		const { actor, tag } = option
		const available = directory.has(tag) && directory.get(tag)?.id === actor?.id
		return available ? option : { ...option, unavailable: true }
	})
	return { ...matches, options }
}

export function foldMention(value: string) {
	return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

// Only continue an open search. Once a suggestion was picked or dismissed,
// words after its handle belong to the message, even if they match a name.
export function continueNameSearch(
	firstWord: ReturnType<typeof mentionSuggestions>,
	text: string,
	caret: number,
) {
	if (!firstWord) return null
	const { start } = firstWord
	const typed = text.slice(start, caret)
	const space = typed.indexOf(' ')
	const query = typed.toLowerCase()
	if (
		space < 2 ||
		!query.startsWith(firstWord.query) ||
		mentionRange(text, start + space)?.start !== start ||
		/^[\p{L}\p{M}\p{N}_-]/u.test(text.slice(caret))
	)
		return null
	const name = foldMention(query.slice(1))
	const exact: Array<MentionOption> = []
	const partial: Array<MentionOption> = []
	for (const option of firstWord.options) {
		if (!option.actor) continue
		const display = foldMention(option.actor.name)
		if (display === name) exact.push(option)
		else if (display.startsWith(name)) partial.push(option)
	}
	if (!exact.length && !partial.length) return null
	return { query, start, end: caret, options: [...exact, ...partial] }
}

function matchScore(query: string, name: string, actor?: ChatActor) {
	if (!query || name === query) return 0
	const labels = actor
		? [foldMention(actor.name)]
		: [name.slice('team/'.length)]
	if (actor?.kind === 'agent' && actor.profile)
		labels.push(foldMention(actor.profile))
	if (labels.includes(query)) return 1
	if (name.startsWith(query)) return 2
	if (labels.some((label) => label.startsWith(query))) return 3
	const fields = [name, ...labels]
	if (
		fields.some((field) =>
			field.split(/[\s._/-]+/).some((part) => part.startsWith(query)),
		)
	)
		return 4
	if (query.length >= 3 && fields.some((field) => field.includes(query)))
		return 5
	return -1
}

// Search in the room's already visible roster. Never look up a draft remotely.
export function mentionSuggestions(
	snapshot: Roster & Partial<Pick<ChatSnapshot, 'self'>>,
	text: string,
	caret: number | null,
	recent: ReadonlyMap<string, number> = new Map(),
) {
	if (caret === null) return null
	const range = mentionRange(text, caret)
	if (!range) return null
	const query = foldMention(range.query.slice(1))
	const matches: Array<MentionOption & { score: number; order: number }> = []
	for (const [tag, actor] of mentionDirectory(snapshot)) {
		const name = tag.slice(1)
		const score = matchScore(query, name, actor)
		if (score < 0) continue
		const order = !actor
			? recent.size + 2
			: actor.id === snapshot.self?.id
				? recent.size + 1
				: (recent.get(actor.id) ?? recent.size)
		matches.push({ tag, actor, score, order })
	}
	matches.sort((a, b) => a.score - b.score || a.order - b.order)
	if (!matches.length) return null
	// On a bare @, leave room for every kind of addressee. A search always
	// ranks the closest matches first, even if they all have the same kind.
	if (!query) {
		const first = new Set<MentionOption>()
		for (const kind of ['human', 'agent', undefined]) {
			const option = matches.find((option) => option.actor?.kind === kind)
			if (option) first.add(option)
		}
		// Keep the first few rows personal, then surface any missing kind
		// without hiding less frequent participants from touch browsing.
		const ordered = new Set([...matches.slice(0, 4), ...first, ...matches])
		return { ...range, options: [...ordered] }
	}
	return { ...range, options: matches }
}
