import { readFile } from 'node:fs/promises'
import {
	backfillCompletionSql,
	backfillFlagDeadlineMs,
	requiredDataBackfills,
} from '@kody-internal/shared/data-backfill-gate.ts'
import { isExecutedDirectly } from '../node-runtime.ts'

export async function checkRequiredDataBackfills(input: {
	required: ReadonlyArray<string>
	query: (id: string, signal: AbortSignal) => Promise<boolean>
}) {
	const signal = AbortSignal.timeout(backfillFlagDeadlineMs)
	const pending = await Promise.all(
		input.required.map(async (id) =>
			(await input.query(id, signal)) ? null : id,
		),
	)
	const missing = pending.filter((id) => id !== null)
	if (missing.length > 0) {
		throw new Error(`Required data backfills incomplete: ${missing.join(', ')}`)
	}
}

async function main() {
	if (requiredDataBackfills.length === 0) return
	const { WRANGLER_CONFIG, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN } =
		process.env
	if (!WRANGLER_CONFIG || !CLOUDFLARE_ACCOUNT_ID || !CLOUDFLARE_API_TOKEN) {
		throw new Error(
			'Required backfill check needs the generated config and Cloudflare credentials.',
		)
	}
	const config = JSON.parse(await readFile(WRANGLER_CONFIG, 'utf8')) as {
		env?: {
			production?: {
				d1_databases?: Array<{ binding: string; database_id: string }>
			}
		}
	}
	const database = config.env?.production?.d1_databases?.find(
		({ binding }) => binding === 'APP_DB',
	)
	if (!database?.database_id)
		throw new Error('Missing APP_DB in the generated config.')
	const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(CLOUDFLARE_ACCOUNT_ID)}/d1/database/${encodeURIComponent(database.database_id)}/query`
	await checkRequiredDataBackfills({
		required: requiredDataBackfills,
		query: async (id, signal) => {
			const response = await fetch(url, {
				method: 'POST',
				headers: {
					authorization: `Bearer ${CLOUDFLARE_API_TOKEN}`,
					'content-type': 'application/json',
				},
				body: JSON.stringify({ sql: backfillCompletionSql, params: [id] }),
				signal,
			})
			if (!response.ok)
				throw new Error(`Backfill flag check returned HTTP ${response.status}.`)
			const body = (await response.json()) as {
				success: boolean
				result?: Array<{
					success: boolean
					results: Array<{ complete: number }>
				}>
			}
			const result = body.result?.[0]
			if (!body.success || !result?.success)
				throw new Error('Could not read backfill flag.')
			return result.results[0]?.complete === 1
		},
	})
}

if (isExecutedDirectly(import.meta.url)) await main()
