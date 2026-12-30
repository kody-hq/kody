import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { getStartRequestEnv } from './request-env.ts'

export const loadPartners = createServerFn({ method: 'GET' }).handler(
	async () => {
		const { getTurnstileSiteKey } =
			await import('../../src/app/public-form-protection.ts')
		return { siteKey: getTurnstileSiteKey(getStartRequestEnv()) }
	},
)

export const submitPartnerApplication = createServerFn({ method: 'POST' })
	.validator((data: FormData) => data)
	.handler(async ({ data }) => {
		const { applyForPartnership } =
			await import('../../src/app/partner-applications.ts')
		const { readAuthenticatedAppUser } =
			await import('#app/authenticated-user.ts')
		const env = getStartRequestEnv()
		const request = getRequest()
		const user = await readAuthenticatedAppUser(request, env)
		return applyForPartnership(
			env,
			user?.mcpUser.userId ?? null,
			request,
			Object.fromEntries(data),
		)
	})
