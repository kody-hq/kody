import {
	defaultParseSearch,
	defaultStringifySearch,
} from '@tanstack/react-router'
import {
	approvalHostParams,
	approvalNameParams,
	isApprovalQueryList,
} from '#universal/approval-query.ts'
import { isCredentialApprovalListParam } from '#universal/credential-contracts.ts'
import { placementApprovalParam } from '#universal/credential-placement-approval.ts'

const listParams = new Set([
	...approvalHostParams,
	...approvalNameParams,
	'allowedPackages',
	placementApprovalParam,
])

function isApprovalListParam(name: string) {
	return listParams.has(name) || isCredentialApprovalListParam(name)
}

// Keep approval fields as URL text rather than letting the router coerce it
// to JSON. In particular, a credential name can be "true" or "123".
export function parseRouterSearch(search: string) {
	const parsed: Record<string, unknown> = defaultParseSearch(search)
	const lists = new Map<string, Array<string>>()
	for (const [name, value] of new URLSearchParams(search)) {
		if (!isApprovalListParam(name)) continue
		const values = lists.get(name)
		if (values) values.push(value)
		else lists.set(name, [value])
	}
	for (const [name, values] of lists) {
		parsed[name] = values.length === 1 ? values[0] : values
	}
	return parsed
}

export function stringifyRouterSearch(search: Record<string, unknown>) {
	const defaultSearch = defaultStringifySearch(search)
	const params = new URLSearchParams()
	for (const [name, fallback] of new URLSearchParams(defaultSearch)) {
		const value = search[name]
		if (isApprovalListParam(name)) {
			if (isApprovalQueryList(value)) {
				for (const entry of value) params.append(name, entry)
				continue
			}
			if (typeof value === 'string') {
				params.append(name, value)
				continue
			}
		}
		params.append(name, fallback)
	}
	return params.size ? `?${params}` : ''
}
