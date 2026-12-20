import { channel } from 'node:diagnostics_channel'
import {
	applyD1Migrations,
	createExecutionContext,
	type D1Migration,
	waitOnExecutionContext,
} from 'cloudflare:test'
import { env, exports as workerExports } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import {
	mintApiToken,
	apiTokenLifetimeAliases,
} from '#worker/api-tokens/service.ts'
import { seedAccount } from '#worker/test-support/workers-seed.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import { workloadChannelName } from '#worker/usage/workload-trace.ts'
import { handleOpenApiRequest } from './http-handler.ts'

test('the hosted run records bounded dispatch sizes and a keyed replay skips dispatch', async () => {
	silenceIncidentalRuntimeWarnings()
	const bindings = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
		TEST_AUDIT_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(env.APP_DB, bindings.TEST_MIGRATIONS)
	await applyD1Migrations(env.AUDIT_DB, bindings.TEST_AUDIT_MIGRATIONS)
	const email = 'fixture-execute@example.com'
	const userId = testStableUserIdFromEmail(email)
	await seedAccount({ db: env.APP_DB, email, username: 'fixture-execute' })
	const { token } = await mintApiToken({
		db: env.APP_DB,
		userId,
		name: 'fixture-token',
		scopes: ['org:execute'],
		idleTtlSeconds: apiTokenLifetimeAliases.short.idleTtlSeconds,
		maxLifetimeSeconds: apiTokenLifetimeAliases.short.maxLifetimeSeconds,
		createdVia: 'api',
	})
	const params = { value: 'fixture-output-☀' }
	const outputBytes = new TextEncoder().encode(params.value).length
	const code = 'export default (params) => params.value'
	const body = JSON.stringify({ code, params, idempotencyKey: 'fixture-run' })
	async function call() {
		const entries: Array<unknown> = []
		const record = (message: unknown) => entries.push(message)
		const markers = channel(workloadChannelName)
		const ctx = createExecutionContext()
		markers.subscribe(record)
		try {
			const response = await handleOpenApiRequest({
				request: new Request('https://api.kody.test/v1/execute', {
					method: 'POST',
					body,
					headers: {
						Authorization: `Bearer ${token}`,
						'Content-Type': 'application/json',
					},
				}),
				env,
				appOrigin: 'https://kody.test',
				waitUntil: (promise) => ctx.waitUntil(promise),
				loopbackExports: workerExports,
			})
			await waitOnExecutionContext(ctx)
			const result = await response.json()
			expect(result).toMatchObject({
				isError: false,
				structuredContent: { result: params.value },
			})
			expect(JSON.stringify(entries)).not.toContain('fixture-')
			expect(JSON.stringify(entries)).not.toContain(token)
			expect(JSON.stringify(entries)).not.toContain(userId)
			return entries.at(-1)
		} finally {
			markers.unsubscribe(record)
		}
	}
	expect(await call()).toMatchObject({
		executeProgress: {
			executeRun: 'claimed',
			executeRecorded: 'success',
			executeRecordedMs: expect.any(Number),
			executeReply: 'result',
			executePhase: 'limited',
			executeLimitBytes: 102_400,
			executeStringChars: params.value.length,
			executeTruncated: false,
			requestBytes: new TextEncoder().encode(body).length,
			executeDispatchMs: expect.any(Number),
			executeResponseMs: expect.any(Number),
			executeResultBytes: outputBytes,
			sourceChars: code.length,
			moduleChars: expect.any(Number),
			paramsChars: JSON.stringify(params).length,
		},
	})
	const second = await call()
	expect(second).toMatchObject({
		executeProgress: { executeRun: 'existing', executeReply: 'replay' },
	})
	expect(second).not.toHaveProperty('executeProgress.executeDispatchMs')
	expect(second).not.toHaveProperty('executeProgress.executeLimitBytes')
	expect(second).not.toHaveProperty('executeProgress.executeResultBytes')
	expect(second).not.toHaveProperty('executeProgress.executeRecorded')
})
