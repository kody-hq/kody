import { readFile } from 'node:fs/promises'

const stdinPath = '-'
const objectExample = '{"query":"email"}'

/**
 * Params object for `kody execute` / `kody api` / `kody package publish` from
 * `--params <json>` or `--params-file <path>`; `-` reads either from stdin.
 * Returns undefined when neither flag is set.
 */
export async function readParamsFlags(values: {
	params?: unknown
	'params-file'?: unknown
}): Promise<Record<string, unknown> | undefined> {
	const inline = typeof values.params === 'string' ? values.params : undefined
	const file =
		typeof values['params-file'] === 'string'
			? values['params-file']
			: undefined
	if (inline !== undefined && file !== undefined) {
		throw new Error(
			'Pass params one way: --params <json> inline, or --params-file <path> (use - for stdin).',
		)
	}
	if (inline === stdinPath || file === stdinPath) {
		return parseParamsJson(await readStdin(), 'stdin params')
	}
	if (file !== undefined) {
		if (!file.trim()) {
			throw new Error('Pass a path to --params-file, or - to read stdin.')
		}
		let text: string
		try {
			text = await readFile(file, 'utf8')
		} catch (error) {
			throw new Error(
				`Could not read --params-file ${file}: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
		return parseParamsJson(text, `--params-file ${file}`)
	}
	if (inline !== undefined) return parseParamsJson(inline, '--params')
	return undefined
}

/** True when `--params -` or `--params-file -` reads stdin. */
export function paramsReadStdin(values: {
	params?: unknown
	'params-file'?: unknown
}): boolean {
	return values.params === stdinPath || values['params-file'] === stdinPath
}

function parseParamsJson(
	text: string,
	source: string,
): Record<string, unknown> {
	let parsed: unknown
	try {
		parsed = JSON.parse(text)
	} catch (error) {
		throw new Error(
			`${source} must be valid JSON (${error instanceof Error ? error.message : String(error)}). Pass one JSON object, e.g. ${objectExample}.`,
		)
	}
	if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error(
			`${source} must be a JSON object, e.g. ${objectExample} (got ${parsed === null ? 'null' : Array.isArray(parsed) ? 'an array' : typeof parsed}).`,
		)
	}
	return parsed as Record<string, unknown>
}

export async function readStdin(): Promise<string> {
	const chunks: Array<Buffer> = []
	for await (const chunk of process.stdin) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
	}
	return Buffer.concat(chunks).toString('utf8')
}
