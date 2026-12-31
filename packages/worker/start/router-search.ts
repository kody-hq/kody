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

// Package IDs and credential names can be valid JSON. Keep their spelling
// through both parsing and serialization, including values like "1e3".
function isTextParam(name: string) {
	return (
		name === 'work' ||
		name === 'repo' ||
		name === 'app' ||
		listParams.has(name) ||
		isCredentialApprovalListParam(name)
	)
}

export function parseRouterSearch(search: string) {
	const parsed: Record<string, unknown> = defaultParseSearch(search)
	const lists = new Map<string, Array<string>>()
	for (const [name, value] of new URLSearchParams(search)) {
		// The router quotes JSON-like text when writing q. Preserve its decoded
		// strings (including saved links), and keep unquoted numbers literal.
		if (!isTextParam(name) && (name !== 'q' || typeof parsed.q === 'string'))
			continue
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
		if (isTextParam(name)) {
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
