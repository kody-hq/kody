import { getStartRequestEnv } from './request-env.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { brandPersonKeyedOwner } from '@kody-internal/shared/owner-person-ids.ts'
import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'
import { accountReturnLocation } from './auth-return-location.ts'

export const loadAccountPage = createServerFn({ method: 'GET' })
	.validator((input: string | { view: 'security' | 'data' }) => {
		if (
			typeof input === 'object' &&
			input &&
			(input.view === 'security' || input.view === 'data')
		)
			return { search: '', view: input.view }
		const search = input
		if (
			typeof search !== 'string' ||
			(search !== '' && !search.startsWith('?'))
		)
			throw new Error('Invalid search')
		return { search, view: 'profile' as const }
	})
	.handler(async ({ data: { search, view } }) => {
		const [
			{ getRequest, setResponseHeader },
			{ setAuthSessionSecret },
			{ requireAuthenticatedPageUser },
			{ loadAccountConnectionsData },
			{ loadAccountProfileData },
		] = await Promise.all([
			import('@tanstack/react-start/server'),
			import('../../src/app/auth-session.ts'),
			import('../../src/app/page-auth.ts'),
			import('../../src/app/account-connections-data.ts'),
			import('../../src/app/account-profile-data.ts'),
		])
		const appEnv = getStartRequestEnv()
		setAuthSessionSecret(appEnv.COOKIE_SECRET)
		const request = getRequest()
		setResponseHeader('Cache-Control', 'private, no-store')
		const pageUrl = new URL(request.url)
		pageUrl.pathname = view === 'profile' ? '/account' : `/account/${view}`
		pageUrl.search = search
		const user = await requireAuthenticatedPageUser(request, appEnv, {
			redirectTo: accountReturnLocation(
				request,
				pageUrl.pathname + pageUrl.search,
			),
		})
		if (user instanceof Response) {
			const cookie = user.headers.get('Set-Cookie')
			if (cookie) setResponseHeader('Set-Cookie', cookie)
			throw redirect({
				href: user.headers.get('Location') ?? '/login',
				statusCode: user.status,
			})
		}
		const [accountProfile, accountConnections] = await Promise.all([
			loadAccountProfileData(user, appEnv, {
				includeFormerEmails: view === 'security',
			}),
			view === 'security'
				? loadAccountConnectionsData({ env: appEnv, userId: user.userId })
				: null,
		])
		const payloads = { accountProfile, accountConnections }
		return { payloads }
	})

export const loadAccountDeleteConfirmation = createServerFn({
	method: 'GET',
}).handler(async () => {
	const [{ loadPersonalCollection }, { readAccountHasUsablePassword }] =
		await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/account-connections-data.ts'),
		])
	const { bindings, user } = await loadPersonalCollection('/account/data')
	return {
		hasUsablePassword: await readAccountHasUsablePassword(
			bindings.APP_DB,
			user.userId,
		),
	}
})

export const loadAccountOnboardingBanner = createServerFn({
	method: 'GET',
}).handler(async () => {
	const [
		{ loadPersonalCollection },
		{ loadChecklist, loadOnboardingResumeProgress },
	] = await Promise.all([
		import('./collection-context.ts'),
		import('../../src/app/handlers/onboarding.ts'),
	])
	const { bindings, user } = await loadPersonalCollection('/account')
	if (!user.emailVerified) return null
	const orgId = personalOrgIdForPerson(user.mcpUser)
	const personId = brandPersonKeyedOwner(user.mcpUser.userId)
	const progress = await loadOnboardingResumeProgress(bindings, orgId, personId)
	const checklist = await loadChecklist(
		bindings,
		orgId,
		personId,
		user.username,
		progress.hasMcpClient,
		progress,
	)
	return { needsOnboarding: !progress.hasMcpClient, checklist }
})
