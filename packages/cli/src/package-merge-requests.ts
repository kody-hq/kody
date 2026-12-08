const packageMergeRequestActions = [
	'open',
	'list',
	'show',
	'merge',
	'reject',
	'close',
] as const

export type PackageMergeRequestAction =
	(typeof packageMergeRequestActions)[number]

export const packageMergeRequestUsage = [
	'Usage: kody package mr open <package> --branch <branch> --title <title> [--description <text>] [--json]',
	'       kody package mr list <package> [--json]',
	'       kody package mr show <package> <request_id> [--json]',
	'       kody package mr merge <package> <request_id> [--json]',
	'       kody package mr reject <package> <request_id> [--reason <text>] [--json]',
	'       kody package mr close <package> <request_id> [--reason <text>] [--json]',
].join('\n')

type Values = Record<string, unknown>

export type PackageMergeRequestPlan =
	| {
			action: 'open'
			packageId: string
			branch: string
			title: string
			description?: string
	  }
	| { action: 'list'; packageId: string }
	| {
			action: 'show' | 'merge' | 'reject' | 'close'
			packageId: string
			requestId: string
			reason?: string
	  }

function requiredFlag(values: Values, name: string) {
	const value = values[name]
	if (typeof value !== 'string' || !value.trim()) {
		throw new Error(`--${name} needs a value.\n${packageMergeRequestUsage}`)
	}
	return value.trim()
}

function optionalFlag(values: Values, name: string) {
	const value = values[name]
	if (value === undefined) return undefined
	if (typeof value !== 'string') {
		throw new Error(`--${name} needs a value.\n${packageMergeRequestUsage}`)
	}
	return value.trim()
}

export function isPackageMergeRequestAction(
	value: string | undefined,
): value is PackageMergeRequestAction {
	return (packageMergeRequestActions as ReadonlyArray<string>).includes(
		value ?? '',
	)
}

export function parsePackageMergeRequestCommand(input: {
	action: PackageMergeRequestAction
	positionals: ReadonlyArray<string>
	values: Values
}): PackageMergeRequestPlan {
	const packageId = input.positionals[0]?.trim()
	if (!packageId) throw new Error(packageMergeRequestUsage)
	if (input.action === 'open') {
		if (input.positionals.length !== 1) {
			throw new Error(packageMergeRequestUsage)
		}
		const description = optionalFlag(input.values, 'description')
		return {
			action: 'open',
			packageId,
			branch: requiredFlag(input.values, 'branch'),
			title: requiredFlag(input.values, 'title'),
			...(description === undefined ? {} : { description }),
		}
	}
	if (input.action === 'list') {
		if (input.positionals.length !== 1) {
			throw new Error(packageMergeRequestUsage)
		}
		return { action: 'list', packageId }
	}
	const requestId = input.positionals[1]?.trim()
	if (!requestId || input.positionals.length !== 2) {
		throw new Error(packageMergeRequestUsage)
	}
	const reason = optionalFlag(input.values, 'reason')
	if (reason !== undefined && !['reject', 'close'].includes(input.action)) {
		throw new Error('--reason is only for reject or close.')
	}
	if (['reject', 'close'].includes(input.action)) {
		return {
			action: input.action as 'reject' | 'close',
			packageId,
			requestId,
			...(reason === undefined ? {} : { reason }),
		}
	}
	return {
		action: input.action as 'show' | 'merge',
		packageId,
		requestId,
	}
}

type CallOperation = (
	operationId: string,
	params: Record<string, unknown>,
) => Promise<unknown>

function print(value: unknown, json: boolean, text: string) {
	return json ? `${JSON.stringify(value, null, 2)}\n` : text
}

export async function runPackageMergeRequestPlan(input: {
	plan: PackageMergeRequestPlan
	call: CallOperation
	json: boolean
}) {
	const { plan, call, json } = input
	const params = { package_id: plan.packageId }
	switch (plan.action) {
		case 'open': {
			const result = await call('packageMergeRequestOpen', {
				...params,
				branch: plan.branch,
				title: plan.title,
				description: plan.description,
			})
			return print(
				result,
				json,
				`Opened merge request for ${plan.branch} on ${plan.packageId}.\n`,
			)
		}
		case 'list': {
			const result = await call('packageMergeRequestList', params)
			return print(result, json, `${JSON.stringify(result, null, 2)}\n`)
		}
		case 'show': {
			const result = await call('packageMergeRequestGet', {
				...params,
				request_id: plan.requestId,
			})
			return print(result, json, `${JSON.stringify(result, null, 2)}\n`)
		}
		case 'merge': {
			const request = (await call('packageMergeRequestGet', {
				...params,
				request_id: plan.requestId,
			})) as {
				branch: string
				headCommit: string
				current_base_commit: string
			}
			const result = (await call('packageMergeRequestMerge', {
				...params,
				request_id: plan.requestId,
				expected_head_commit: request.headCommit,
				expected_base_commit: request.current_base_commit,
			})) as {
				status?: string
				merged_commit?: string
				request_url?: string
				current_base_commit?: string | null
				published_commit?: string | null
				branch_kept_newer_commits?: boolean
			}
			const text =
				result.status === 'owner_must_merge'
					? `This merge must be completed by a package owner: ${result.request_url ?? ''}\n`
					: result.status === 'merged'
						? `Merged ${plan.requestId} at ${result.merged_commit ?? 'unknown commit'}.${result.branch_kept_newer_commits ? ` Newer commits remain on ${request.branch}.` : ''}\n`
						: result.status === 'main_not_published'
							? `The locked package's default branch is not its published commit. Current default-branch tip: ${result.current_base_commit ?? 'missing'}; published commit: ${result.published_commit ?? 'never published'}.\n`
							: `${result.status ?? 'Merge did not complete.'}\n`
			return print(result, json, text)
		}
		case 'reject':
		case 'close': {
			const operation =
				plan.action === 'reject'
					? 'packageMergeRequestReject'
					: 'packageMergeRequestClose'
			const result = await call(operation, {
				...params,
				request_id: plan.requestId,
				reason: plan.reason,
			})
			return print(
				result,
				json,
				`${plan.action === 'reject' ? 'Rejected' : 'Closed'} ${plan.requestId}.\n`,
			)
		}
		default: {
			const exhaustive: never = plan
			throw new Error(`Unhandled package merge request action: ${exhaustive}`)
		}
	}
}
