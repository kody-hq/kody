export const approvalHostParams = [
	'hosts',
	'host',
	'allowed-host',
	'allowedHosts',
]
export const approvalNameParams = ['names', 'name']

export function isApprovalQueryList(value: unknown): value is Array<string> {
	return (
		Array.isArray(value) &&
		value.length > 0 &&
		value.every((item) => typeof item === 'string')
	)
}

export function readApprovalQueryList(value: string): Array<string> | null {
	if (!value.trimStart().startsWith('[')) return null
	try {
		const parsed: unknown = JSON.parse(value)
		return isApprovalQueryList(parsed) ? parsed : null
	} catch {
		return null
	}
}

export function readApprovalQueryParams(
	search: URLSearchParams,
	names: ReadonlyArray<string>,
) {
	return names.flatMap((name) =>
		search
			.getAll(name)
			.flatMap((value) => readApprovalQueryList(value) ?? [value]),
	)
}
