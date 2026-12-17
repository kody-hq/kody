import './test-globals.ts'
import { expect, test } from 'vitest'
import { getPackageAppSandboxBridgeMethods } from '../package-app-bridge-methods.ts'
import {
	modulesContainUnboundPackagesInvokeAccess,
	parseUnboundRuntimeHelperMessage,
} from '../unbound-runtime-helpers.ts'
import { settledBridge, type RawRuntimeBridge } from './bridge.ts'
import { enrichUnboundPackagesInvokeError } from './errors.ts'
import { scrubPackageAppSetCookies } from './set-cookie.ts'

test('settled bridge exposes exactly the allowlisted methods and rethrows refusals', async () => {
	const calls: Array<{ method: string; args: Array<unknown> }> = []
	const raw: RawRuntimeBridge & { secretInternal: () => string } = {
		async settle(method, args) {
			calls.push({ method, args })
			return method === 'packageSecretGet'
				? { ok: false, error: new Error('denied') }
				: { ok: true, value: `${method}:ok` }
		},
		secretInternal: () => 'never reachable',
	}
	const bridge = settledBridge(raw) as unknown as Record<
		string,
		((...args: Array<unknown>) => Promise<unknown>) | undefined
	>
	for (const method of getPackageAppSandboxBridgeMethods()) {
		expect(typeof bridge[method]).toBe('function')
	}
	expect(bridge.settle).toBeUndefined()
	expect(bridge.secretInternal).toBeUndefined()
	expect(bridge.then).toBeUndefined()
	await expect(bridge.storageGet?.({ key: 'a' })).resolves.toBe('storageGet:ok')
	await expect(bridge.packageSecretGet?.({ alias: 'a' })).rejects.toThrow(
		'denied',
	)
	expect(calls).toEqual([
		{ method: 'storageGet', args: [{ key: 'a' }] },
		{ method: 'packageSecretGet', args: [{ alias: 'a' }] },
	])
})

test('the sandbox reconstructs caller error metadata from a settled capability call', async () => {
	const bridge = settledBridge({
		async settle() {
			return {
				ok: false,
				error: new Error('Not delivered.'),
				callerError: {
					name: 'McpCallerError',
					code: 'email_destination_unverified',
					message: 'Not delivered.',
				},
			}
		},
	})
	const error = await bridge
		.callCapability({ name: 'emailSend' })
		.catch((error: unknown) => error)
	expect(error).toBeInstanceOf(Error)
	expect(error).toMatchObject({
		name: 'McpCallerError',
		code: 'email_destination_unverified',
		message: 'Not delivered.',
	})
	expect(Object.getOwnPropertyNames(error)).toEqual(
		expect.arrayContaining(['name', 'code']),
	)
})

test('wrapper rewrites a null packages.invoke error when the app can hit it', async () => {
	expect(
		await modulesContainUnboundPackagesInvokeAccess({
			'entry.js': `import { packages } from 'kody:runtime'
export default async () => await packages.invoke('kody:@owner/pkg/export', { params: {} })`,
		}),
	).toBe(true)
	const bare = "Cannot read properties of null (reading 'invoke')"
	const enriched = enrichUnboundPackagesInvokeError(
		new TypeError(bare),
	) as Error
	expect(enriched).toBeInstanceOf(Error)
	expect(enriched.name).toBe('TypeError')
	expect(parseUnboundRuntimeHelperMessage(enriched.message)).toBe('packages')
	expect(enriched.message).toContain(bare)
	expect(enriched.message).toContain('packages.invoke')
	const unrelated = new Error('other')
	expect(enrichUnboundPackagesInvokeError(unrelated)).toBe(unrelated)
})

test('wrapper scrubber strips unsafe cookie domains', () => {
	const result = scrubPackageAppSetCookies(
		new Response(null, {
			headers: {
				'Set-Cookie': 'toss=1; Domain=kody.run; Path=/',
			},
		}),
		'alice.kody.run',
	)
	expect(result.stripped).toEqual([{ cookieName: 'toss', domain: 'kody.run' }])
	expect(result.dropped).toEqual([])
	expect(result.response.headers.getSetCookie()).toEqual(['toss=1; Path=/'])
})

test('wrapper scrubber returns no dropped names for untouched responses', () => {
	const response = new Response('ok')
	const result = scrubPackageAppSetCookies(response, 'alice.kody.run')
	expect(result.response).toBe(response)
	expect(result.dropped).toEqual([])
})

test('clock shim shifts Date by the configured offset', async () => {
	const RealDate = globalThis.Date
	try {
		await import('./clock.ts')
		const realNow = RealDate.now()
		expect(Date.now() - realNow).toBeGreaterThanOrEqual(86_400_000)
		expect(Date.now() - realNow).toBeLessThan(86_400_000 + 5_000)
		expect(new Date(0).getTime()).toBe(0)
		expect(new Date().getTime() - realNow).toBeGreaterThanOrEqual(86_400_000)
	} finally {
		globalThis.Date = RealDate
	}
})
