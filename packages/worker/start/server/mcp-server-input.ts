import { redirect } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { orgSectionRestPath } from '#universal/org-section-hrefs.ts'

const pathSegment = z
	.string()
	.min(1)
	.refine((value) => !/[\\/]/.test(value) && value !== '.' && value !== '..')

export const loadMcpServerInputPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			serverId: pathSegment,
			inputId: pathSegment,
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ loadPersonalCollection },
			{ setResponseStatus },
			{ loadMcpServerInputData },
			{ loadDocumentHead },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('@tanstack/react-start/server'),
			import('../../src/app/handlers/org-mcp-server-input.ts'),
			import('./document-head.ts'),
		])
		const pathname = orgSectionRestPath(
			data.orgSlug,
			'mcp-servers',
			`${data.serverId}/input/${data.inputId}`,
		)
		const { bindings, request } = await loadPersonalCollection(pathname)
		const result = await loadMcpServerInputData({
			env: bindings,
			request,
			params: data,
		})
		if (result.kind === 'signed-out')
			throw redirect({
				href: `/login?redirectTo=${encodeURIComponent(pathname)}`,
			})
		const head = loadDocumentHead('orgMcpServers', pathname, {})
		if (result.kind !== 'ready') {
			setResponseStatus(result.kind === 'forbidden' ? 403 : 404)
			return { payload: null, error: result.title, head }
		}
		return { payload: result.payload, error: null, head }
	})
