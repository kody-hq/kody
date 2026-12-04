import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { emailMessageViewValues } from '#universal/email-message-view.ts'

export const loadAdminSystemEmail = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			returnTo: z.string().regex(/^\/admin\/system-email(?:\?[^#\\]*)?$/),
			page: z.number().int().positive(),
			pageSize: z.number().int().positive().max(100),
			messageId: z.string().nullable(),
			view: z.enum(emailMessageViewValues),
		}),
	)
	.handler(async ({ data }) => {
		const [{ readAdminSystemEmailData }, { loadDocumentHead }] =
			await Promise.all([
				import('../../src/admin/system-email-data.ts'),
				import('./document-head.ts'),
			])
		const { readAdminPageContext } = await import('./admin-page-context.ts')
		const { bindings, request, url, user } = await readAdminPageContext(
			data.returnTo,
		)
		if (!user) {
			return {
				forbidden: true as const,
				head: loadDocumentHead('adminSystemEmail', data.returnTo),
			}
		}
		const payload = await readAdminSystemEmailData(bindings, data)
		const { auditSystemEmailAccess } =
			await import('../../src/admin/system-email-operations.ts')
		await auditSystemEmailAccess({
			env: bindings,
			request,
			actorEmail: user.email,
			action: payload.selectedMessage
				? 'adminSystemEmailGet'
				: 'adminSystemEmailList',
			reason: payload.selectedMessage
				? `target_message_id=${payload.selectedMessage.id}`
				: `system_email_list;view=${payload.view}`,
		})
		return {
			forbidden: false as const,
			payload,
			head: loadDocumentHead(
				'adminSystemEmail',
				url.pathname,
				undefined,
				url.search,
			),
		}
	})

export const loadAdminSystemEmailText = createServerFn({ method: 'GET' })
	.validator(z.object({ messageId: z.string().trim().min(1) }))
	.handler(async ({ data }) => {
		const [
			{ readAdminPageContext },
			{ getSystemEmailAdminMessageText },
			{ auditSystemEmailAccess },
		] = await Promise.all([
			import('./admin-page-context.ts'),
			import('../../src/email/system-email-graph-store.ts'),
			import('../../src/admin/system-email-operations.ts'),
		])
		const query = new URLSearchParams({ messageId: data.messageId })
		const { bindings, request, user } = await readAdminPageContext(
			`/admin/system-email?${query}`,
		)
		if (!user) return null
		const message = await getSystemEmailAdminMessageText({
			db: bindings.APP_DB,
			messageId: data.messageId,
		})
		await auditSystemEmailAccess({
			env: bindings,
			request,
			actorEmail: user.email,
			action: 'adminSystemEmailGet',
			reason: `target_message_id=${data.messageId};format=text${message ? '' : ';not_found'}`,
		})
		return message?.text_body ?? null
	})
