import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const loadAdminPartners = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			returnTo: z.string().regex(/^\/admin\/partners(?:\?[^#\\]*)?$/),
		}),
	)
	.handler(async ({ data }) => {
		const { readAdminPageContext } = await import('./admin-page-context.ts')
		const { loadDocumentHead } = await import('./document-head.ts')
		const { bindings, url, user } = await readAdminPageContext(data.returnTo)
		const head = loadDocumentHead('adminPartners', url.pathname)
		if (!user) return { forbidden: true as const, head }
		const { listPartnerApplications } =
			await import('../../src/app/partner-applications.ts')
		const before = Number(url.searchParams.get('before'))
		const payload = await listPartnerApplications(
			bindings.APP_DB,
			Number.isSafeInteger(before) && before > 0 ? before : null,
		)
		return { forbidden: false as const, head, payload }
	})
