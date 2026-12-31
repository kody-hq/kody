import { routes } from './routes.ts'

export const activeBuildRefreshMs = 5_000
export const buildKinds = [
	'Check',
	'Push',
	'Publish',
	'Local',
	'Context',
] as const
export const buildStates = [
	'active',
	'failed',
	'passed',
	'approval',
	'cancelled',
	'skipped',
	'finished',
] as const
export const buildPeriods = ['24h', '7d', '30d'] as const

export function isUploadBuild(kind: (typeof buildKinds)[number]) {
	return kind === 'Local' || kind === 'Context'
}

export type BuildFilters = {
	repo?: string
	before?: string
	after?: string
	q?: string
	state?: (typeof buildStates)[number]
	kind?: (typeof buildKinds)[number]
	period?: (typeof buildPeriods)[number]
}
export type BuildView = BuildFilters & {
	stage?: string
	line?: number
	endLine?: number
	compare?: boolean
	log?: boolean
	executor?: boolean
}

// TanStack Router writes JSON strings for quoted phrases and for text
// like 123. Raw URLs can also contain the same numbers without quotes.
function buildQuery(raw: string | null) {
	if (!raw?.startsWith('"')) return raw
	try {
		const value: unknown = JSON.parse(raw)
		return typeof value === 'string' ? value : raw
	} catch {
		return raw
	}
}

export function buildFilters(search: string): BuildFilters {
	const params = new URLSearchParams(search)
	const repo = params.get('repo')?.trim().slice(0, 256)
	const q = buildQuery(params.get('q'))?.trim().slice(0, 256)
	return {
		repo: repo || undefined,
		before: params.get('before')?.slice(0, 1024) || undefined,
		after: params.get('after')?.slice(0, 1024) || undefined,
		q: q || undefined,
		state: buildStates.find((key) => key === params.get('state')),
		kind: buildKinds.find((key) => key === params.get('kind')),
		period: buildPeriods.find((key) => key === params.get('period')),
	}
}

export function buildView(search: string): BuildView {
	const params = new URLSearchParams(search)
	const match = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(params.get('line') ?? '')
	const start = Number(match?.[1])
	const end = Number(match?.[2])
	const line = Number.isSafeInteger(start) ? start : undefined
	return {
		...buildFilters(search),
		log: params.get('log') === '1',
		executor: params.get('executor') === '1',
		compare: params.get('compare') === '1',
		stage: params.get('stage') || undefined,
		line,
		endLine:
			line && Number.isSafeInteger(end) && start !== end ? end : undefined,
	}
}

export function buildsHref(orgSlug: string, view: BuildView = {}, id?: string) {
	const params = new URLSearchParams()
	for (const key of [
		'repo',
		'q',
		'state',
		'kind',
		'period',
		'before',
		'after',
	] as const) {
		const value = view[key]
		if (value)
			params.set(
				key,
				key === 'q' && value.startsWith('"') ? JSON.stringify(value) : value,
			)
	}
	if (id && view.log) params.set('log', '1')
	if (id && view.executor) params.set('executor', '1')
	if (id && view.compare) params.set('compare', '1')
	if (id && view.stage) params.set('stage', view.stage)
	if (id && view.line) {
		const end = view.endLine
		params.set(
			'line',
			end && end !== view.line ? view.line + '-' + end : String(view.line),
		)
	}
	const path = id
		? routes.orgBuild.href({ orgSlug, buildId: id })
		: routes.orgBuilds.href({ orgSlug })
	return params.size ? path + '?' + params : path
}
