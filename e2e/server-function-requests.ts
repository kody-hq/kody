import type { Page, Request } from './playwright-utils.ts'

type DataFields = Record<string, string | number | null | undefined>

/** Match the root RPC input, not nested values from context or another request. */
export function requestHasDataFields(
	request: Pick<Request, 'url' | 'method'>,
	fields: DataFields,
	excludedFields: Array<string> = [],
) {
	const url = new URL(request.url())
	if (request.method() !== 'GET' || !url.pathname.startsWith('/_serverFn/'))
		return false
	return serializedDataMatches(
		url.searchParams.get('payload') ?? '',
		fields,
		excludedFields,
	)
}

export function requestHasMutationDataFields(
	request: Pick<Request, 'url' | 'method' | 'postData'>,
	fields: DataFields,
	excludedFields: Array<string> = [],
) {
	if (
		request.method() !== 'POST' ||
		!new URL(request.url()).pathname.startsWith('/_serverFn/')
	)
		return false
	return serializedDataMatches(request.postData() ?? '', fields, excludedFields)
}

function serializedDataMatches(
	serialized: string,
	fields: DataFields,
	excludedFields: Array<string>,
) {
	try {
		const root = JSON.parse(serialized).t?.p
		const input = root?.v?.[root.k.indexOf('data')]?.p
		if (
			!Array.isArray(input?.k) ||
			excludedFields.some((key) => input.k.includes(key))
		)
			return false
		return Object.entries(fields).every(([key, value]) => {
			const index = input.k.indexOf(key)
			if (index < 0) return false
			const node = input.v[index]
			if (value === undefined) return node?.t === 2 && node.s === 1
			if (value === null) return node?.t === 2 && node.s === 0
			return node?.t === (typeof value === 'number' ? 0 : 1) && node.s === value
		})
	} catch {
		return false
	}
}

export function waitForOrgRead(page: Page, orgSlug: string) {
	return page.waitForResponse((response) =>
		requestHasDataFields(response.request(), { orgSlug }, ['section']),
	)
}
