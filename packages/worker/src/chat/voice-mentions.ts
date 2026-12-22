import type { ChatBotMention, ChatCue } from '#universal/kody-chat.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { ChatMembers } from './participants.ts'

// Only a producer with explicit targets opts into this. Names inside ordinary
// conversation, quoted text, and speaker labels are never mention tokens.
export function callsBot(text: string, handle: string) {
	const normalized = text
		.replace(
			/“[^”]*(?:”|$)|"[^"]*(?:"|$)|\x60[^\x60]*(?:\x60|$)|‘[^’]*(?:’|$)/g,
			'…',
		)
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
	const name = handle.replaceAll('-', ' ')
	for (const sentence of normalized.split(/[.!?。！？]\s+|\n+/)) {
		const start = sentence
			.trimStart()
			.replace(/^(?:hey|hi|okay|ok)[, ]+/, '')
			.replace(/^@/, '')
			.replace(/[-\t ]+/g, ' ')
		if (!start.startsWith(name)) continue
		const rest = start.slice(name.length)
		// Recognizers often omit punctuation. In that case require a clear
		// request or question after the name, never just "Marley is here".
		if (
			/^\s*[,，:—–]\s*\S/.test(rest) ||
			/^ (?:please|can you|could you|would you|will you|do you|did you|what|when|where|why|who|how|give us|tell us|summarize|recap|remind us)\b/.test(
				rest,
			)
		)
			return true
	}
	return false
}

export function sameBotMentions(
	a?: Array<ChatBotMention>,
	b?: Array<ChatBotMention>,
) {
	return (
		a?.length === b?.length &&
		(!a ||
			a.every(
				(bot, i) =>
					bot.handle === b?.[i]?.handle &&
					bot.participant_id === b?.[i]?.participant_id,
			))
	)
}

type Selection = { targets: string; origin: number }
function selection(sql: SqlStorage, stream: string) {
	return sql
		.exec<Selection>(
			'SELECT targets,origin FROM voice_targets WHERE stream=?',
			stream,
		)
		.toArray()[0]
}

export function sameVoiceTargets(
	sql: SqlStorage,
	stream: string,
	targets?: Array<ChatBotMention>,
) {
	const stored = selection(sql, stream)
	return sameBotMentions(
		stored ? (JSON.parse(stored.targets) as Array<ChatBotMention>) : undefined,
		targets,
	)
}

function recordingTimes(sql: SqlStorage, source: string) {
	return sql
		.exec<{ at: string; ended: number; last: string }>(
			`SELECT json_extract(first.event,'$.at') AS at, s.ended, json_extract(last.event,'$.at') AS last
				 FROM streams s JOIN stream_parts a ON a.stream=s.id AND a.part=0
				 JOIN events first ON first.sequence=a.sequence
				 JOIN stream_parts b ON b.stream=s.id AND b.part=s.last_index
				 JOIN events last ON last.sequence=b.sequence WHERE s.id=?`,
			source,
		)
		.one()
}

// Called once per committed part inside the room transaction. The registration
// is private to the producer. Only actual calls appear on the public event.
export function voiceMentions({
	members,
	stream,
	cues,
	targets,
	canMention,
	publisher,
	source,
	now,
}: {
	members: ChatMembers
	stream: string
	cues: Array<ChatCue>
	targets?: Array<ChatBotMention>
	canMention: boolean
	publisher: string
	source?: string
	now: number
}) {
	const { sql } = members
	if (!canMention) {
		if (targets)
			throw new McpCallerError('Spoken mentions require chat:mention.')
		return
	}
	let enabled: Array<ChatBotMention>
	let origin: number
	let joined: Map<string, string> | undefined
	if (targets) {
		joined = members.joinedBots()
		if (
			new Set(targets.map((t) => t.handle)).size !== targets.length ||
			targets.some(
				(t) =>
					t.participant_id === publisher ||
					joined!.get(t.participant_id) !== t.handle,
			)
		)
			throw new McpCallerError(
				'Choose each joined bot once using its current handle and participant ID.',
			)
		enabled = targets
		origin = now - cues.at(-1)!.end_ms
		if (source) {
			const recording = recordingTimes(sql, source)
			if (recording.ended && now - Date.parse(recording.last) > 30_000)
				throw new McpCallerError(
					'Spoken mentions are only available during a live meeting.',
				)
			origin = Date.parse(recording.at)
		}
		sql.exec(
			'INSERT INTO voice_targets(stream,targets,origin) VALUES(?,?,?)',
			stream,
			JSON.stringify(targets),
			origin,
		)
	} else {
		const stored = selection(sql, stream)
		if (!stored) return
		enabled = JSON.parse(stored.targets) as Array<ChatBotMention>
		origin = stored.origin
	}

	const current = cues.filter((cue) => {
		const age = now - origin - cue.end_ms
		return age >= -15_000 && age <= 90_000
	})
	const addressed = enabled.filter((target) =>
		current.some((cue) => callsBot(cue.text, target.handle)),
	)
	if (!addressed.length) return
	// A linked transcriber can catch up for a long time after the call.
	// Store those captions even after the window for live requests closes.
	if (source && !targets) {
		const recording = recordingTimes(sql, source)
		if (recording.ended && now - Date.parse(recording.last) > 30_000) return
	}
	const calls: Array<ChatBotMention> = []
	for (const target of addressed) {
		// Recheck a name only when spoken. A departure, Stop or rename never
		// redirects the request to a newly joined bot with the same handle.
		joined ??= members.joinedBots()
		if (joined.get(target.participant_id) !== target.handle) continue
		// Coalesce repeated recognition and overlapping producers across the
		// whole room. At most one timestamp per bot survives a recording.
		const update = sql.exec(
			`INSERT INTO voice_calls(actor,at) VALUES(?,?)
			ON CONFLICT(actor) DO UPDATE SET at=excluded.at WHERE voice_calls.at<=excluded.at-30000`,
			target.participant_id,
			now,
		)
		if (update.rowsWritten) calls.push(target)
	}
	return calls.length ? calls : undefined
}
