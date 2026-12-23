import { isCanonicalHandle, normalizeHandle } from './handle-rules.ts'

export const chatAgentNamePattern = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._’'-]*$/u
export const maxBotMentions = 8

/** Offsets refer to the original draft. URLs, Markdown links and email addresses
 * are ordinary text, even when they contain a participant's handle. */
export function* chatMentions(text: string) {
	const plain = text.replace(
		/\[[^[\]\n]*\]\([^()\n]*\)|(?:https?:\/\/|mailto:|www\.)\S+/gi,
		(link) => ' '.repeat(link.length),
	)
	const tokens =
		/(?:^|[\s,])[([{"'“‘]*(@(team\/)?([a-z0-9-]+))(?=$|[\s,!?;:)}\]"'”’…]|\.(?![\w-]))/gi
	for (const match of plain.matchAll(tokens)) {
		const mention = match[1]
		const handle = normalizeHandle(match[3])
		if (!mention || !isCanonicalHandle(handle)) continue
		yield {
			mention,
			handle,
			team: !!match[2],
			end: match.index + match[0].length,
		}
	}
}
