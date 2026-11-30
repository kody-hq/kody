import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import * as Effect from 'effect/Effect'
import { expect, test } from 'vitest'
import type { attestedPackageStamp } from '#worker/credentials/package-stamp.ts'
import type { resolveCredential } from '#worker/credentials/resolve-credential.ts'
import type { findCredentialIdsByLegacyName } from '#worker/credentials/credential-ids.ts'
import type { saveSecret } from '#mcp/secrets/service.ts'

type CredentialIdentityDependencies = {
	attestedPackageStamp: typeof attestedPackageStamp
	resolveCredential: typeof resolveCredential
	findCredentialIdsByLegacyName: typeof findCredentialIdsByLegacyName
	saveSecret: typeof saveSecret
}

type EnablementLeakSetup = () => Promise<{
	db: D1Database
	orgId: OwnerId
	env: Env
	people: { cy: { userId: string } }
	runs: Array<{ error: unknown; request: RequestContext | null }>
	enable: (
		person: 'owner' | 'bea' | 'cy',
		kind: 'subscription' | 'cron' | 'webhook',
		topic: string,
	) => Promise<{ id: string }>
	enablement: (id: string) => Promise<unknown>
	sendEmail: (email: string) => Promise<Array<unknown>>
	setPackageCode: (
		code: (
			callerContext: McpCallerContext,
			packageId: string,
		) => Promise<unknown>,
	) => void
	grant: (
		subjectId: string,
		resourceType: 'package' | 'secret',
		resourceId: string,
	) => Promise<unknown>
}>

export function registerCredentialIdentityPauseTest(
	setup: EnablementLeakSetup,
	emailTopic: string,
	dependencies: CredentialIdentityDependencies,
) {
	const {
		attestedPackageStamp,
		resolveCredential,
		findCredentialIdsByLegacyName,
		saveSecret,
	} = dependencies
	test('a pause keeps the credential name people read and its id, and a pause on a credential that did not exist yet resumes once it exists and is granted', async () => {
		const t = await setup()
		const [teamTokenId] = await Effect.runPromise(
			findCredentialIdsByLegacyName(t.db, t.orgId, {
				type: 'secret',
				name: 'teamToken',
			}),
		)
		const beas = await t.enable('bea', 'subscription', emailTopic)
		await t.sendEmail('bea@acme.example')
		await expect(t.enablement(beas.id)).resolves.toMatchObject({
			pause: {
				resourceType: 'secret',
				resourceId: 'teamToken',
				credentialId: teamTokenId,
			},
		})

		const cys = await t.enable('cy', 'subscription', emailTopic)
		t.setPackageCode(async (callerContext, packageId) => {
			await Effect.runPromise(
				resolveCredential({
					env: t.env,
					orgId: t.orgId,
					actor: callerContext.request,
					packageStamp: attestedPackageStamp(packageId),
					baseUrl: 'https://kody.example',
					credential: {
						use: 'secret',
						name: 'futureToken',
						storageContext: { sessionId: null, appId: packageId, packageId },
					},
				}),
			)
		})
		t.runs.splice(0)
		await t.sendEmail('cy@acme.example')
		expect(t.runs[0]?.error).toMatchObject({
			name: 'AuthorizationError',
			permission: 'secret:use',
		})
		await expect(t.enablement(cys.id)).resolves.toMatchObject({
			state: 'paused',
			pause: {
				resourceType: 'secret',
				resourceId: 'futureToken',
				credentialId: null,
			},
		})

		t.runs.splice(0)
		await Effect.runPromise(
			saveSecret({
				env: t.env,
				userId: t.orgId,
				scope: 'user',
				name: 'futureToken',
				value: 'future-secret-value',
				audit: null,
			}),
		)
		await t.sendEmail('cy@acme.example')
		expect(t.runs).toEqual([])

		await t.grant(t.people.cy.userId, 'secret', 'futureToken')
		await t.sendEmail('cy@acme.example')
		expect(t.runs).toHaveLength(1)
		expect(t.runs[0]?.error).toBeNull()
		await expect(t.enablement(cys.id)).resolves.toMatchObject({
			state: 'on',
			pause: null,
		})
	})
}
