import { getStartRequestEnv } from './request-env.ts'
import { redirect } from '@tanstack/react-router'
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import { pickOnboardingAgentChooser } from '#universal/onboarding-mcp-clients.ts'

/** Progress belongs to the user, not to a particular wizard URL. */
export const loadOnboarding = createServerFn({ method: 'GET' }).handler(
	async () => {
		const [
			{ getRequest },
			{ setAuthSessionSecret },
			{ readOnboardingPageData },
			{ getCanonicalAppBaseUrl },
		] = await Promise.all([
			import('@tanstack/react-start/server'),
			import('../../src/app/auth-session.ts'),
			import('../../src/app/handlers/onboarding.ts'),
			import('../../src/app-base-url.ts'),
		])
		const bindings = getStartRequestEnv()
		setAuthSessionSecret(bindings.COOKIE_SECRET)
		const request = getRequest()
		const { payload } = await readOnboardingPageData(bindings, request)
		return {
			payload,
			onboardingAgentChooser: pickOnboardingAgentChooser(),
			canonicalBaseUrl: getCanonicalAppBaseUrl({
				env: bindings,
				requestUrl: request.url,
			}),
		}
	},
)

export const redirectOnboardingEntry = createServerFn({ method: 'GET' })
	.validator(
		z.string().refine((value) => value === '' || value.startsWith('?')),
	)
	.handler(async ({ data: search }) => {
		const [
			{ getRequest },
			{ readOnboardingIndexDestination },
			{ setAuthSessionSecret },
		] = await Promise.all([
			import('@tanstack/react-start/server'),
			import('../../src/app/handlers/onboarding.ts'),
			import('../../src/app/auth-session.ts'),
		])
		const env = getStartRequestEnv()
		setAuthSessionSecret(env.COOKIE_SECRET)
		const href = await readOnboardingIndexDestination(env, getRequest(), search)
		throw redirect({ href, statusCode: 307 })
	})
