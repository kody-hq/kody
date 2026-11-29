import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import {
	personalOrgId,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { runBundledModuleWithRegistry } from '#mcp/run-kody-registry.ts'
import { saveSecret, setSecretAllowedHosts } from '#mcp/secrets/service.ts'
import { recordOwnerFillPlacementOptIn } from '#worker/credentials/fill-placement-opt-ins.ts'
import { findCredentialIdsByLegacyName } from '#worker/credentials/credential-ids.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { buildKodyModuleBundle } from '#worker/package-runtime/module-graph.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'

const testEnv = env as Env & {
	TEST_MIGRATIONS: Array<D1Migration>
	TEST_AUDIT_MIGRATIONS: Array<D1Migration>
}
beforeAll(async () => {
	await applyD1Migrations(testEnv.APP_DB, testEnv.TEST_MIGRATIONS)
	await applyD1Migrations(testEnv.AUDIT_DB, testEnv.TEST_AUDIT_MIGRATIONS)
})
afterEach(() => vi.unstubAllGlobals())

const placeholder = '{{secret:uploadToken|scope=user}}'
const secretValue = 'dummy-upload-value-1234'
const cases: Array<[number, string]> = []
for (const size of [524_287, 524_288, 524_289, 1_048_576]) {
	for (const shape of ['bytes', 'string', 'stream', 'request']) {
		cases.push([size, shape])
	}
}

test.each(cases)(
	'a %i-byte %s body with a placeholder reaches the upstream filled and whole',
	async (size, shape) => {
		silenceIncidentalRuntimeWarnings()
		const username = `u${crypto.randomUUID().slice(0, 8)}`
		const stableUserId = `u-${crypto.randomUUID()}`
		await env.APP_DB.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id) VALUES (?, ?, 'x', ?, ?)`,
		)
			.bind(username, `${username}@example.com`, stableUserId, stableUserId)
			.run()
		await Effect.runPromise(
			provisionPersonalOrg(env.APP_DB, {
				stableUserId,
				username,
				createdAt: new Date().toISOString(),
			}),
		)
		const personId = personIdFromStored(stableUserId)
		const owner = personalOrgId(personId)
		const placement = { headers: true, body: true } as const
		await Effect.runPromise(
			saveSecret({
				env,
				userId: owner,
				scope: 'user',
				name: 'uploadToken',
				value: secretValue,
				audit: null,
				placementOnInsert: placement,
			}),
		)
		await Effect.runPromise(
			setSecretAllowedHosts({
				env,
				userId: owner,
				scope: 'user',
				name: 'uploadToken',
				allowedHosts: ['upstream.example.com'],
				audit: null,
			}),
		)
		const [credentialId] = await Effect.runPromise(
			findCredentialIdsByLegacyName(env.APP_DB, owner, {
				type: 'secret',
				name: 'uploadToken',
			}),
		)
		await Effect.runPromise(
			recordOwnerFillPlacementOptIn({
				db: env.APP_DB,
				credentialId: credentialId!,
				placement,
			}),
		)
		const received: Array<string> = []
		const realFetch = globalThis.fetch
		vi.stubGlobal(
			'fetch',
			async (input: RequestInfo | URL, init?: RequestInit) => {
				const request = new Request(input as RequestInfo, init)
				if (new URL(request.url).hostname !== 'upstream.example.com') {
					return realFetch(input as RequestInfo, init)
				}
				received.push(await request.text())
				return Response.json({ ok: true })
			},
		)
		const bundle = await Effect.runPromise(
			buildKodyModuleBundle({
				env,
				baseUrl: 'https://kody.dev',
				userId: 'large-body-builder',
				sourceFiles: {
					'main.ts': `export default async function main() {
	const shape = ${JSON.stringify(shape)}
	const body = ${JSON.stringify(placeholder)} + 'x'.repeat(${size - placeholder.length})
	const url = 'https://upstream.example.com/upload'
	const init = { method: 'POST', headers: { 'content-type': 'text/plain' } }
	const response =
		shape === 'request'
			? await fetch(new Request(url, { ...init, body }))
			: await fetch(url, {
					...init,
					body:
						shape === 'bytes'
							? new TextEncoder().encode(body)
							: shape === 'stream'
								? new Blob([body]).stream()
								: body,
					...(shape === 'stream' ? { duplex: 'half' } : {}),
				})
	return response.status
}`,
				},
				entryPoint: 'main.ts',
			}),
		)
		const ctx = createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://kody.dev',
			user: {
				userId: personId,
				username,
				email: `${username}@example.com`,
				displayName: username,
				personalOrgId: owner,
			},
		})
		await runEdge(
			runBundledModuleWithRegistry(env, ctx, bundle, undefined, {
				skipCapabilityRegistry: true,
				claimWorkerDay: () => Effect.succeed({ created: true }),
			}),
		)
		expect(received).toHaveLength(1)
		const upstreamBody = received[0]!
		expect(upstreamBody.length).toBe(
			size - placeholder.length + secretValue.length,
		)
		expect(upstreamBody.startsWith(secretValue)).toBe(true)
	},
)
