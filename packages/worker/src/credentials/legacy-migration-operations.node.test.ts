import { expect, test } from 'vitest'
import { scanProvenMigrationOperations } from './legacy-migration-operations.ts'

test('detects unsupported operations and wider hosts through destructured methods', async () => {
	const operations = await scanProvenMigrationOperations({
		'index.ts': `
			import { credential } from 'kody:runtime'
			export async function run(operation: unknown) {
				const { sign: signMail } = await credential('mail')
				const { fetch: send } = await credential('calendar')
				await signMail(operation)
				return send(new URL('https://other.example/calendar'))
			}
		`,
	})
	expect(operations.get('mail')?.unsupported).toBe(true)
	expect(operations.get('calendar')?.hosts).toEqual(new Set(['other.example']))
})

test('treats shadowed destination constructors as dynamic', async () => {
	const operations = await scanProvenMigrationOperations({
		'index.ts': `
			import { credential } from 'kody:runtime'
			import { Request } from './wrapper.ts'
			export async function run(URL: typeof globalThis.URL) {
				const client = await credential('mail')
				await client.fetch(new URL('https://unproven.example'))
				return client.fetch(new Request('https://also-unproven.example'))
			}
		`,
	})
	expect(operations.get('mail')).toEqual({
		hosts: new Set(),
		unsupported: false,
	})
})
