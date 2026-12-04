import type { ToolCallResult } from './tool-result.js'

/**
 * Marks a CLI run that happened on this machine (local workerd or local Kody).
 * Local runs never count against hosted usage, so the `ranOn` and `usage` that
 * local Kody reports for its own seeded account are replaced, not passed on.
 */
export function withLocalRanOn<T extends ToolCallResult>(
	result: T,
	via?: string,
): T {
	const structured = isRecord(result.structuredContent)
		? result.structuredContent
		: {}
	const { usage: _usage, ranOn: reported, ...rest } = structured
	const reportedName =
		isRecord(reported) && typeof reported.name === 'string'
			? reported.name
			: null
	const isReportedLine = (text: string | undefined) =>
		reportedName !== null &&
		typeof text === 'string' &&
		(text.startsWith(`Ran on ${reportedName}`) ||
			text.startsWith(`Running on ${reportedName}`))
	return {
		...result,
		content: [
			...result.content.filter(
				(part) => !(part.type === 'text' && isReportedLine(part.text)),
			),
			{
				type: 'text',
				text: via ? `Ran on this machine, via ${via}.` : 'Ran on this machine.',
			},
		],
		structuredContent: {
			...rest,
			ranOn: {
				kind: 'local',
				id: 'local',
				name: 'this machine',
				...(via ? { via } : {}),
			},
		},
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}
