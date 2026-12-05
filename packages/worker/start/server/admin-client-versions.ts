import { createServerFn } from '@tanstack/react-start'

export const loadAdminClientVersions = createServerFn({
	method: 'GET',
}).handler(async () => {
	const [
		{ readAdminPageContext },
		{ loadDocumentHead },
		{ loadClientVersionReport },
	] = await Promise.all([
		import('./admin-page-context.ts'),
		import('./document-head.ts'),
		import('#worker/usage/admin-client-version-data.ts'),
	])
	const path = '/admin/insights/client-versions'
	const { bindings, user } = await readAdminPageContext(path)
	const head = loadDocumentHead('adminClientVersions', path)
	if (!user) return { forbidden: true as const, head }
	return {
		forbidden: false as const,
		head,
		payload: await loadClientVersionReport(bindings),
	}
})
