import { expect, test } from 'vitest'
import { provisionLogLake, type LogLakeApi } from './provision.ts'

/** Enough of the Cloudflare API to remember what was created. */
function fakeCloudflare() {
	const created: Array<{ path: string; body: unknown }> = []
	const paths = new Set<string>()
	const lists: Record<string, Array<{ id: string; name: string }>> = {
		streams: [],
		sinks: [],
		pipelines: [],
	}
	let catalogStatus = 'active'
	const api: LogLakeApi = async (method, path, body) => {
		const type = /^\/pipelines\/v1\/(\w+)/.exec(path)?.[1]
		if (method === 'GET') {
			if (type) return { status: 200, result: lists[type] }
			const status = path.startsWith('/r2-catalog/') ? catalogStatus : 'ok'
			return paths.has(path)
				? { status: 200, result: { status } }
				: { status: 404, result: null }
		}
		created.push({ path, body })
		const name = (body as { name?: string } | undefined)?.name ?? ''
		if (type) {
			const item = { id: `${type}-id`, name }
			lists[type]!.push(item)
			return { status: 200, result: item }
		}
		if (path.endsWith('/enable')) catalogStatus = 'active'
		paths.add(
			path === '/r2/buckets' ? `${path}/${name}` : path.replace('/enable', ''),
		)
		return { status: 200, result: null }
	}
	return {
		api,
		created,
		disableCatalog() {
			catalogStatus = 'inactive'
		},
	}
}

const run = (
	api: LogLakeApi,
	options: { apply: boolean; catalogToken?: string },
) => {
	const lines: Array<string> = []
	return provisionLogLake({
		environment: 'production',
		accountId: 'test-account',
		api,
		apply: options.apply,
		catalogToken: options.catalogToken,
		log: (line) => lines.push(line),
	}).then((result) => ({ ...result, lines }))
}

test('lists the steps without --apply, creates them once, then does nothing', async () => {
	const { api, created } = fakeCloudflare()
	const plan = await run(api, { apply: false })
	expect(plan.lines).toEqual([
		'would create bucket kody-logs',
		'would create catalog for kody-logs',
		'would create stream kody_logs',
		'would create sink kody_logs_org_audit_sink',
		'would create pipeline kody_logs_org_audit',
	])
	expect(created).toEqual([])

	const first = await run(api, { apply: true, catalogToken: 'test-token' })
	expect(first.streamId).toBe('streams-id')
	expect(created).toHaveLength(5)
	expect(created[3]!.body).toMatchObject({
		config: {
			account_id: 'test-account',
			bucket: 'kody-logs',
			table_name: 'org_audit',
			token: 'test-token',
		},
	})
	expect(created.at(-1)!.body).toEqual({
		name: 'kody_logs_org_audit',
		sql: "INSERT INTO kody_logs_org_audit_sink SELECT * FROM kody_logs WHERE kind = 'org_audit'",
	})
	expect(JSON.stringify(first.lines)).not.toContain('test-token')

	const second = await run(api, { apply: true })
	expect(second).toEqual({ streamId: 'streams-id', lines: [] })
	expect(created).toHaveLength(5)
})

test('a disabled catalog is enabled again', async () => {
	const { api, disableCatalog } = fakeCloudflare()
	await run(api, { apply: true, catalogToken: 'test-token' })
	disableCatalog()
	const again = await run(api, { apply: true })
	expect(again.lines).toEqual(['create catalog for kody-logs'])
	expect((await run(api, { apply: true })).lines).toEqual([])
})

test('a missing catalog token stops before anything is created', async () => {
	const { api, created } = fakeCloudflare()
	await expect(run(api, { apply: true })).rejects.toThrow(
		'LOG_LAKE_CATALOG_TOKEN',
	)
	expect(created).toEqual([])
})

test('refused access is an error, not a missing resource', async () => {
	const refused: LogLakeApi = async () => ({ status: 403, result: null })
	await expect(run(refused, { apply: true })).rejects.toThrow(
		'Listing streams failed: 403',
	)
})
