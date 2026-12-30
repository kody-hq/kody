import { stripVTControlCharacters } from 'node:util'
import { z } from 'zod'

const pattern = z.string().transform((source) => new RegExp(source, 'm'))

export const evalSetSchema = z.strictObject({
	traps: z
		.array(
			z.strictObject({ id: z.string(), about: z.string(), output: pattern }),
		)
		.min(1),
	cases: z
		.array(
			z.strictObject({
				id: z.string().regex(/^[a-z0-9-]+$/),
				prompt: z.string().min(1),
				/** Each must match the output of some tool call. */
				output: z.array(pattern).default([]),
				/** Each must match the final answer. */
				answer: z.array(pattern).default([]),
				/** Commands that must succeed in the checkout afterwards. */
				verify: z.array(z.array(z.string()).min(1)).default([]),
			}),
		)
		.min(1),
})
export type EvalSet = z.infer<typeof evalSetSchema>
export type EvalCase = EvalSet['cases'][number]

type Session = {
	calls: Array<{ command: string; output: string; failed: boolean }>
	answer: string
	finished: boolean
}

const eventSchema = z.discriminatedUnion('type', [
	z.looseObject({
		type: z.literal('assistant'),
		message: z.looseObject({
			content: z.array(
				z.looseObject({
					type: z.string(),
					id: z.string().optional(),
					input: z.unknown().optional(),
				}),
			),
		}),
	}),
	z.looseObject({
		type: z.literal('user'),
		message: z.looseObject({
			content: z.array(
				z.looseObject({
					type: z.string(),
					tool_use_id: z.string().optional(),
					content: z
						.union([
							z.string(),
							z.array(z.looseObject({ text: z.string().optional() })),
						])
						.optional(),
					is_error: z.boolean().nullish(),
				}),
			),
		}),
	}),
	z.looseObject({
		type: z.literal('result'),
		subtype: z.string(),
		result: z.string().default(''),
	}),
])

/** Reads the output of `claude --print --output-format stream-json`. */
export function readSession(jsonLines: string): Session {
	const commands = new Map<string, string>()
	const session: Session = { calls: [], answer: '', finished: false }
	for (const line of jsonLines.split('\n')) {
		if (!line.startsWith('{')) continue
		const event = eventSchema.safeParse(parseJson(line)).data
		if (event?.type === 'assistant') {
			for (const part of event.message.content) {
				if (part.type === 'tool_use' && part.id) {
					commands.set(part.id, JSON.stringify(part.input))
				}
			}
		} else if (event?.type === 'user') {
			for (const part of event.message.content) {
				if (part.type !== 'tool_result') continue
				const content = part.content ?? ''
				session.calls.push({
					command: commands.get(part.tool_use_id ?? '') ?? '',
					output: stripVTControlCharacters(
						typeof content === 'string'
							? content
							: content.map((item) => item.text ?? '').join('\n'),
					),
					failed: part.is_error === true,
				})
			}
		} else if (event?.type === 'result') {
			session.finished = event.subtype === 'success'
			session.answer = event.result
		}
	}
	return session
}

/** A trial passes when the task got done and no call hit a known trap. */
export function scoreSession(
	session: Session,
	evalCase: EvalCase,
	traps: EvalSet['traps'],
) {
	const hits = traps.flatMap((trap) =>
		session.calls
			.filter((call) => trap.output.test(call.output))
			.map((call) => ({ trap: trap.id, command: call.command })),
	)
	const done =
		session.finished &&
		evalCase.answer.every((expected) => expected.test(session.answer)) &&
		evalCase.output.every((expected) =>
			session.calls.some((call) => expected.test(call.output)),
		)
	return {
		done,
		hits,
		passed: done && hits.length === 0,
		calls: session.calls.length,
		failedCalls: session.calls.filter((call) => call.failed).length,
	}
}

function parseJson(line: string): unknown {
	try {
		return JSON.parse(line)
	} catch {
		return null
	}
}
