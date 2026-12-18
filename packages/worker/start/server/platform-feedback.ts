import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { routes } from '#universal/routes.ts'

export const platformFeedbackPageSearch = z.object({
	page: z
		.number()
		.int()
		.positive()
		.max(Number.MAX_SAFE_INTEGER)
		.catch(1)
		.default(1),
})

export const loadPlatformFeedbackPage = createServerFn({ method: 'GET' })
	.validator(platformFeedbackPageSearch)
	.handler(async ({ data: { page } }) => {
		const { loadPersonalCollection } = await import('./collection-context.ts')
		const { bindings, user } = await loadPersonalCollection(
			page === 1
				? routes.accountFeedback.href()
				: routes.accountFeedback.href({ searchParams: { page: String(page) } }),
		)
		const { listPlatformFeedbackForSubmitter } =
			await import('#worker/platform-feedback/service.ts')
		const {
			total,
			pageSize,
			page: currentPage,
			items,
		} = await listPlatformFeedbackForSubmitter({
			db: bindings.APP_DB,
			submitterUserId: user.mcpUser.userId,
			page,
		})
		return { total, pageSize, page: currentPage, items }
	})

export const loadPlatformFeedbackDetail = createServerFn({ method: 'GET' })
	.validator(z.object({ feedbackId: z.string().min(1) }))
	.handler(async ({ data: { feedbackId } }) => {
		const { loadPersonalCollection } = await import('./collection-context.ts')
		const { bindings, user } = await loadPersonalCollection(
			routes.accountFeedbackDetail.href({ feedbackId }),
		)
		const { getPlatformFeedbackForSubmitter } =
			await import('#worker/platform-feedback/service.ts')
		const feedback = await getPlatformFeedbackForSubmitter({
			db: bindings.APP_DB,
			submitterUserId: user.mcpUser.userId,
			feedbackId,
		})
		if (!feedback) throw notFound()
		return feedback
	})
