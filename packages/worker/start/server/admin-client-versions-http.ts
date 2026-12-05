import { handleAdminClientVersions } from '#app/handlers/admin-client-versions.ts'
import { getStartRequestEnv } from './request-env.ts'

export function adminClientVersionsHttp({ request }: { request: Request }) {
	return handleAdminClientVersions(request, getStartRequestEnv())
}
