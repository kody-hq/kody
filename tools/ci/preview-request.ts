export const previewUrlMarker = '<!-- kody-preview-url -->'
export const previewAdviceMarker = '<!-- kody-preview-advice -->'
export const previewIdleMs = 7 * 24 * 60 * 60 * 1000

type Comment = {
	body?: string | null
	user?: { login?: string | null } | null
}

export function findPreviewComment<T extends Comment>(
	comments: ReadonlyArray<T>,
	marker: string,
): T | undefined {
	return comments.find(
		(comment) =>
			comment.user?.login === 'github-actions[bot]' &&
			comment.body?.startsWith(marker),
	)
}

type PreviewRequest = {
	mode: 'label' | 'dispatch'
	head: string
	requestedAt: number
	idle?: boolean
}

const requestPattern =
	/^<!-- kody-preview-request:v1 (label|dispatch) ([0-9a-f]{40}) (\d{13})( idle)? -->$/m
const manualRunPattern = /^<!-- kody-preview-dispatch-run: (\d+) -->$/m

export function readPreviewDispatchRun(body: string | null, head: string) {
	if (readPreviewRequest(body)?.head !== head) return null
	return body?.match(manualRunPattern)?.[1] ?? null
}

export function writePreviewDispatchRun(body: string, runId: string) {
	return `${body}\n<!-- kody-preview-dispatch-run: ${runId} -->`
}

export function readPreviewRequest(
	body: string | null | undefined,
): PreviewRequest | null {
	const match = body?.match(requestPattern)
	if (!match) return null
	const [, mode, head, time, idle] = match
	if ((mode !== 'label' && mode !== 'dispatch') || !head) return null
	return { mode, head, requestedAt: Number(time), idle: Boolean(idle) }
}

export function writePreviewRequest(body: string, request: PreviewRequest) {
	const marker = `<!-- kody-preview-request:v1 ${request.mode} ${request.head} ${request.requestedAt}${request.idle ? ' idle' : ''} -->`
	const previous = body
		.replace(requestPattern, '')
		.replace(manualRunPattern, '')
		.trimEnd()
	return `${previous}\n${marker}`
}

export function isIdlePreview(
	request: PreviewRequest | null,
	head: string,
	now: number,
): boolean {
	return Boolean(
		request &&
		!request.idle &&
		request.head === head &&
		now - request.requestedAt >= previewIdleMs,
	)
}

export function decidePrPreview(input: {
	action: string
	eligible: boolean
	draft: boolean
	hasLabel: boolean
	request: PreviewRequest | null
	head: string
	eventHead?: string
	now: number
}): 'cleanup' | PreviewRequest['mode'] | null {
	if (!input.eligible) return null
	if (input.action === 'cleanup_idle') {
		return isIdlePreview(input.request, input.head, input.now)
			? 'cleanup'
			: null
	}
	if (input.action === 'remove_label') return input.hasLabel ? null : 'cleanup'
	if (
		input.action !== 'dispatch' &&
		!input.hasLabel &&
		input.request?.mode === 'label'
	) {
		return 'cleanup'
	}
	if (input.draft || (input.eventHead && input.eventHead !== input.head))
		return null
	if (input.hasLabel) return 'label'
	if (input.action === 'dispatch' || input.request?.mode === 'dispatch')
		return 'dispatch'
	return null
}

const previewAdviceRules = [
	[
		/\bwrangler(?:[.-][^/]+)?\.(?:jsonc?|toml)$|worker-config-bindings|\/bindings\//i,
		'Worker bindings or Wrangler configuration',
	],
	[
		/\/(?:migrations|data-backfills)\/|migration-contract|durable-object-baseline|(?:durable-object|\/durable-objects?\/)/i,
		'migrations or Durable Object behavior',
	],
	[/(?:^|[/_-])oauth\b|(?:^|[/_-])webhooks?\b/i, 'OAuth or webhook behavior'],
	[
		/^\.github\/(?:workflows|actions)\/(?:deploy|preview)(?:[./-]|$)|^tools\/ci\/(?:deploy-|preview-|production-|.*worker-(?:config|resources))/i,
		'deployment or preview configuration',
	],
	[/(?:^|[/_-])artifacts?\b/i, 'real Artifacts integration'],
] as const

export function advisePreview(paths: ReadonlyArray<string>) {
	const reasons = previewAdviceRules
		.filter(([pattern]) =>
			paths.some(
				(path) =>
					!/(?:^docs\/|^\.agents\/|\.(?:test|spec)\.[^.]+$|\.md$)/.test(path) &&
					pattern.test(path),
			),
		)
		.map(([, reason]) => reason)
	return { advised: reasons.length > 0, reasons }
}
