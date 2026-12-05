import { createServerFn } from '@tanstack/react-start'
import { redirect, notFound } from '@tanstack/react-router'
import { z } from 'zod'
import { orgResourcePathForAccountPath } from '#universal/org-pages.ts'

/** Old account resource bookmarks now resolve to the authenticated person's signup org. */
export const resolveOrgAlias = createServerFn({ method: 'GET' })
	.validator(
		z.string().refine((href) => {
			if (!href.startsWith('/') || href.includes('\\')) return false
			const url = new URL(href, 'https://kody.local')
			return (
				url.origin === 'https://kody.local' &&
				url.pathname.startsWith('/account/')
			)
		}, 'Invalid account resource URL'),
	)
	.handler(async ({ data: href }) => {
		const [
			{ env },
			{ getRequest, setResponseHeader },
			{ getEnv },
			{ setAuthSessionSecret, destroyAuthCookie, isSecureRequest },
			{ loadResolvedRequestAuth },
			{ loadOrgBindingForPerson, PersonalOrgBindingMissingError },
		] = await Promise.all([
			import('cloudflare:workers'),
			import('@tanstack/react-start/server'),
			import('#app/env.ts'),
			import('#app/auth-session.ts'),
			import('#app/request-auth-cache.ts'),
			import('#worker/orgs/repo.ts'),
		])
		const bindings = getEnv(env)
		setAuthSessionSecret(bindings.COOKIE_SECRET)
		const request = getRequest()
		const url = new URL(href, request.url)
		setResponseHeader('Cache-Control', 'no-store')
		const { user, setCookie } = await loadResolvedRequestAuth(request, bindings)
		const cookie = user?.accountDeleting
			? await destroyAuthCookie(isSecureRequest(request))
			: setCookie
		if (cookie) setResponseHeader('Set-Cookie', cookie)
		if (!user || user.accountSuspended || user.accountDeleting)
			throw redirect({ href: `/login?redirectTo=${encodeURIComponent(href)}` })
		const personal = await loadOrgBindingForPerson(
			bindings.APP_DB,
			user.mcpUser.userId,
		).catch((error: unknown) => {
			if (error instanceof PersonalOrgBindingMissingError) throw notFound()
			throw error
		})
		if (!personal.org.slug) throw notFound()
		const path = orgResourcePathForAccountPath(
			url.pathname.replace(
				/^\/account\/connections(?=\/|$)/,
				'/account/agents',
			),
			personal.org.slug,
		)
		if (!path) throw notFound()
		throw redirect({ href: path + url.search + url.hash, statusCode: 302 })
	})
