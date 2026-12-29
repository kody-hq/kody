import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import { savePersonOrgOrder } from '#worker/orgs/repo.ts'

/** Save the order the person dragged their organization tiles into. */
export async function saveOrganizationOrder({
	env,
	user,
	slugs,
}: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	slugs: ReadonlyArray<string>
}) {
	await savePersonOrgOrder(env.APP_DB, {
		personId: user.mcpUser.userId,
		slugs,
		now: new Date().toISOString(),
	})
	return operationResult({ ok: true as const })
}
