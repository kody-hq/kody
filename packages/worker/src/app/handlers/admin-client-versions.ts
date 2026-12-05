import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { loadClientVersionReport } from '#worker/usage/admin-client-version-data.ts'
import { userHasRole } from '#universal/permissions.ts'

export async function handleAdminClientVersions(request: Request, env: Env) {
	const headers = { 'Cache-Control': 'private, no-store' }
	const user = await readAuthenticatedAppUser(request, env)
	if (!user)
		return Response.json({ error: 'Unauthorized' }, { status: 401, headers })
	if (!userHasRole(user, 'admin'))
		return Response.json({ error: 'Forbidden' }, { status: 403, headers })
	const value = new URL(request.url).searchParams.get('days')
	const days = value === null ? undefined : Number(value)
	if (value !== null && (!/^\d+$/.test(value) || !Number.isSafeInteger(days)))
		return Response.json(
			{ error: 'days must be a non-negative integer' },
			{ status: 400, headers },
		)
	return Response.json(await loadClientVersionReport(env, days), { headers })
}
