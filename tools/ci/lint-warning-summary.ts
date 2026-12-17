import { appendFileSync, readFileSync } from 'node:fs'
import { isExecutedDirectly } from '../node-runtime.ts'

/**
 * GitHub shows at most 10 warning annotations per step, so Validate
 * writes every oxlint finding, counted by rule, to the step summary.
 * Forward oxlint's GitHub annotations unchanged and count the same findings.
 */
function lintWarningSummary(output: string) {
	const rules = new Map<string, { count: number; first: string }>()
	let total = 0
	for (const line of output.split('\n')) {
		const match = /^::(warning|error) .*?,title=(.*?)::(.+?:\d+:\d+): /.exec(
			line,
		)
		if (!match) continue
		const [, severity, rule, location] = match
		const key = `${severity} \`${rule}\``
		const entry = rules.get(key) ?? { count: 0, first: location! }
		entry.count++
		rules.set(key, entry)
		total++
	}
	if (total === 0) return '### oxlint\n\nNo lint findings.\n'
	const rows = [...rules]
		.sort(([a, x], [b, y]) => y.count - x.count || a.localeCompare(b))
		.map(([key, { count, first }]) => `| ${key} | ${count} | \`${first}\` |`)
	return [
		`### oxlint: ${total} finding${total === 1 ? '' : 's'}`,
		'',
		'Run `npm run lint` locally for the full list.',
		'',
		'| Rule | Count | First |',
		'| --- | ---: | --- |',
		...rows,
		'',
	].join('\n')
}

if (isExecutedDirectly(import.meta.url)) {
	const output = readFileSync(0, 'utf8')
	process.stdout.write(output)
	if (process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, lintWarningSummary(output))
}
