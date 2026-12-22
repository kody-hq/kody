/** @jsxImportSource @emotion/react */
import type { ReactNode } from 'react'
import { isValidHandle } from '@kody-internal/shared/handle-rules.ts'
import type { ChatSnapshot } from '#universal/kody-chat.ts'
import { colors, radius } from '#universal/styles/tokens.ts'
import { handle } from './shared.tsx'

export function messageText(text: string) {
	if (!text.includes('@')) return text
	const output: Array<ReactNode> = []
	let start = 0
	// Use the same boundaries as chat delivery. URLs, markdown links and email
	// addresses stay ordinary text, even when they contain a known handle.
	const plain = text.replace(
		/\[[^[\]\n]*\]\([^()\n]*\)|(?:https?:\/\/|mailto:|www\.)\S+/gi,
		(link) => ' '.repeat(link.length),
	)
	const tokens =
		/(?:^|[\s,])[([{"'“‘]*(@(?:team\/)?([a-z0-9-]+))(?=$|[\s,!?;:)}\]"'”’…]|\.(?![\w-]))/gi
	for (const match of plain.matchAll(tokens)) {
		const mention = match[1]
		if (!mention || !match[2] || !isValidHandle(match[2])) continue
		const end = match.index + match[0].length
		output.push(text.slice(start, end - mention.length))
		output.push(
			<span
				key={match.index}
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
	if (!start) return text
	output.push(text.slice(start))
	return output
}

export function mentionSuggestions(
	snapshot: Pick<ChatSnapshot, 'participants' | 'teamSlugs'>,
	text: string,
	caret: number | null,
) {
	if (caret === null) return null
	const match = /(?:^|[\s,])[([{"'“‘]*(@(?:team\/)?[a-z0-9-]*)$/i.exec(
		text.slice(0, caret),
	)
	if (!match?.[1]) return null
	const query = match[1].toLowerCase()
	const start = caret - query.length
	const people = new Set(
		snapshot.participants.map(({ actor }) => handle(actor.username)),
	)
	const matches = (option: string) => option.toLowerCase().startsWith(query)
	const teams = snapshot.teamSlugs
		.map((slug) => `@team/${slug}`)
		.filter(matches)
	// Keep the team syntax discoverable even in a room with many people.
	const options = [
		...[...people].filter(matches).slice(0, teams.length ? 7 : 8),
		...teams,
	].slice(0, 8)
	if (!options.length) return null
	return {
		options,
		start,
		end:
			start +
			(/^@(?:team\/)?[a-z0-9-]*/i.exec(text.slice(start))?.[0].length ??
				query.length),
	}
}
