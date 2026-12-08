import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { ensureEntitlementTestSchema } from '#worker/entitlements/test-schema.ts'
import { ensureUserStorageBucketsTestSchema } from '#worker/storage-buckets/test-schema.ts'
import { ensureUsageRollupsTestSchema } from '#worker/usage/test-schema.ts'
import {
	createExecuteStorageId,
	createStorageKodyTools,
} from './storage-runner.ts'

const overSizeValue = 'x'.repeat(9 * 1024 * 1024)

async function writableTools() {
	await ensureEntitlementTestSchema(env.APP_DB)
	await ensureUserStorageBucketsTestSchema(env.APP_DB)
	await ensureUsageRollupsTestSchema(env.APP_DB)
	resetIsolateState()
	const tools = createStorageKodyTools({
		env,
		userId: ownerIdFromStored(`storage-limits-${crypto.randomUUID()}`),
		storageId: createExecuteStorageId(),
		writable: true,
	})
	const { storageSet, storageSqlBatch } = tools
	if (!storageSet || !storageSqlBatch) {
		throw new Error('Expected writable storage tools.')
	}
	await tools.storageSql({
		query: 'create table if not exists notes (body text)',
	})
	return { ...tools, storageSet, storageSqlBatch }
}

test('a value over 8 MiB fails with a named storage limit error and is not stored', async () => {
	const tools = await writableTools()
	await expect(
		tools.storageSet({ key: 'big', value: overSizeValue }),
	).rejects.toThrow(
		/^Storage limit exceeded: one string, BLOB, or row .* at most 8 MiB\..* string or blob too big: SQLITE_TOOBIG$/,
	)
	await expect(tools.storageGet({ key: 'big' })).resolves.toEqual({
		key: 'big',
		value: null,
	})
	await expect(
		tools.storageSql({
			query: 'insert into notes values (?)',
			params: [overSizeValue],
		}),
	).rejects.toThrow(/at most 8 MiB.* string or blob too big: SQLITE_TOOBIG$/)
	await expect(
		tools.storageSql({ query: 'select count(*) as n from notes' }),
	).resolves.toMatchObject({ rows: [{ n: 0 }] })
})

test('a SQL statement over 100,000 bytes fails with a named storage limit error', async () => {
	const tools = await writableTools()
	const select = (bytes: number) => {
		const filler = 'x'.repeat(bytes - "select '' as s".length)
		return `select '${filler}' as s`
	}
	expect(select(100_000)).toHaveLength(100_000)
	await expect(
		tools.storageSql({ query: select(100_000) }),
	).resolves.toMatchObject({ rowCount: 1 })
	await expect(tools.storageSql({ query: select(100_001) })).rejects.toThrow(
		/^Storage limit exceeded: one SQL statement can be at most 100,000 bytes\..* statement too long: SQLITE_TOOBIG$/,
	)
})

test('a SQL statement with more than 100 bound parameters fails with a named storage limit error', async () => {
	const tools = await writableTools()
	const select = (count: number) => ({
		query: `select ${Array.from({ length: count }, () => '?').join(', ')}`,
		params: Array.from({ length: count }, (_, index) => index),
	})
	await expect(tools.storageSql(select(100))).resolves.toMatchObject({
		rowCount: 1,
	})
	await expect(tools.storageSql(select(101))).rejects.toThrow(
		/^Storage limit exceeded: one SQL statement can bind at most 100 parameters\..* too many SQL variables .*: SQLITE_ERROR$/,
	)
})

test('an oversized row in sqlBatch names the statement index and rolls back the batch', async () => {
	const tools = await writableTools()
	await expect(
		tools.storageSqlBatch({
			statements: [
				{ query: 'insert into notes values (?)', params: ['small'] },
				{ query: 'insert into notes values (?)', params: [overSizeValue] },
			],
		}),
	).rejects.toThrow(
		/^packageStorage\(\)\.sqlBatch statement index 1: Storage limit exceeded: .*at most 8 MiB/,
	)
	await expect(
		tools.storageSql({ query: 'select count(*) as n from notes' }),
	).resolves.toMatchObject({ rows: [{ n: 0 }] })
})
