import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const loadPackageCreditAttribution = createServerFn({ method: 'GET' })
	.validator(
		z.object({ username: z.string().min(1), kodyId: z.string().min(1) }),
	)
	.handler(async ({ data }) => {
		const [
			{ env },
			{ getRequest, setResponseHeader },
			{ getEnv },
			{ loadPackagePage },
			{ loadPackageCreditAttributionRow },
		] = await Promise.all([
			import('cloudflare:workers'),
			import('@tanstack/react-start/server'),
			import('../../src/app/env.ts'),
			import('../../src/app/package-page.ts'),
			import('../../src/app/account-packages-data.ts'),
		])
		const bindings = getEnv(env)
		setResponseHeader('Cache-Control', 'private, no-store')
		const page = await loadPackagePage({
			...data,
			env: bindings,
			request: getRequest(),
			view: 'tab',
		})
		if (page.kind !== 'page' || !page.viewerCanManage || !page.ownerPackage)
			throw notFound()
		return loadPackageCreditAttributionRow({
			env: bindings,
			stableUserId: page.ownerUserId,
			username: page.username,
			packageId: page.ownerPackage.id,
		})
	})
