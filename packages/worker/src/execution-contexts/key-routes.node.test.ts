import {
	ecpSignatureHeader,
	formatEcpSignatureHeader,
	signEcpHttpRequest,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import { expect, test, vi } from 'vitest'
import {
	handleExecutionContextKeyRoute,
	isExecutionContextKeyRoute,
} from './key-routes.ts'

test('only the registered machine key can read the runner operator', async () => {
	const ec = 'ec_fixture'
	const operator = 'a'.repeat(64)
	const path = '/v1/execution-contexts/login'
	const url = new URL(path, 'https://api.example.test')
	const keys = await crypto.subtle.generateKey('Ed25519', true, [
		'sign',
		'verify',
	])
	const other = await crypto.subtle.generateKey('Ed25519', true, [
		'sign',
		'verify',
	])
	const row = {
		id: ec,
		operator_user_id: operator,
		public_key_jwk: JSON.stringify(
			await crypto.subtle.exportKey('jwk', keys.publicKey),
		),
		revoked_at: null as string | null,
	}
	const consumeMachineNonce = vi.fn().mockResolvedValue({ ok: true })
	const env = {
		APP_DB: {
			prepare: () => ({ bind: () => ({ first: async () => row }) }),
		},
		EXECUTION_CONTEXT_SESSION: {
			idFromName: (id: string) => id,
			get: () => ({ consumeMachineNonce }),
		},
	} as unknown as Env
	async function request(key?: typeof keys.privateKey) {
		const headers = new Headers()
		if (key) {
			const signature = await signEcpHttpRequest({
				ec,
				method: 'GET',
				pathAndQuery: path,
				body: '',
				privateKey: key,
			})
			headers.set(ecpSignatureHeader, formatEcpSignatureHeader(signature))
		}
		return handleExecutionContextKeyRoute({
			request: new Request(url, { headers }),
			url,
			env,
			appOrigin: url.origin,
			waitUntil: () => {},
		})
	}
	expect(isExecutionContextKeyRoute('GET', path)).toBe(true)
	await expect(request()).rejects.toMatchObject({ status: 401 })
	await expect(request(other.privateKey)).rejects.toMatchObject({ status: 401 })
	expect(consumeMachineNonce).not.toHaveBeenCalled()
	const response = await request(keys.privateKey)
	expect(response.headers.get('Cache-Control')).toBe('private, no-store')
	await expect(response.json()).resolves.toEqual({ operatorUserId: operator })
	expect(consumeMachineNonce).toHaveBeenCalledTimes(1)
	row.revoked_at = new Date().toISOString()
	await expect(request(keys.privateKey)).rejects.toMatchObject({ status: 403 })
})
