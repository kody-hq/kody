import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import {
	advisePreview,
	decidePrPreview,
	findPreviewComment,
	previewIdleMs,
	previewUrlMarker,
	readPreviewDispatchRun,
	readPreviewRequest,
	writePreviewDispatchRun,
	writePreviewRequest,
} from './preview-request.ts'
import { readIdlePrPreview } from './preview-sweep.ts'

const head = 'a'.repeat(40)
const requestedAt = Date.UTC(2026, 11, 9)
const request = { mode: 'dispatch', head, requestedAt } as const
const pr = {
	head,
	action: 'synchronize',
	draft: false,
	eligible: true,
	targetsMain: true,
	hasLabel: false,
	request: null,
	now: requestedAt,
}

test.each([
	['unrequested push', {}, null],
	['seed label alone', { action: 'labeled' }, null],
	['preview label', { hasLabel: true }, 'label'],
	['manual dispatch', { action: 'dispatch' }, 'dispatch'],
	['push after dispatch', { request }, 'dispatch'],
	[
		'push after idle teardown',
		{ request: { ...request, idle: true } },
		'dispatch',
	],
	['stale push', { request, eventHead: 'b'.repeat(40) }, null],
	['draft dispatch', { action: 'dispatch', draft: true }, null],
	['ineligible PR dispatch', { action: 'dispatch', eligible: false }, null],
	[
		'dispatch to a non-main PR',
		{ action: 'dispatch', targetsMain: false },
		null,
	],
	[
		'remove label after a dispatch',
		{ action: 'remove_label', request },
		'cleanup',
	],
	['label already reapplied', { action: 'remove_label', hasLabel: true }, null],
	[
		'push superseded label removal',
		{ request: { ...request, mode: 'label' } },
		'cleanup',
	],
	[
		'idle legacy preview',
		{ action: 'cleanup_idle', now: requestedAt + previewIdleMs },
		null,
	],
	[
		'idle request',
		{ action: 'cleanup_idle', request, now: requestedAt + previewIdleMs },
		'cleanup',
	],
	[
		'idle request after retargeting',
		{
			action: 'cleanup_idle',
			targetsMain: false,
			request,
			now: requestedAt + previewIdleMs,
		},
		'cleanup',
	],
	[
		'idle request on an ineligible PR',
		{
			action: 'cleanup_idle',
			eligible: false,
			request,
			now: requestedAt + previewIdleMs,
		},
		null,
	],
	[
		'recent request',
		{ action: 'cleanup_idle', request, now: requestedAt + previewIdleMs - 1 },
		null,
	],
	[
		'new head before idle cleanup',
		{
			action: 'cleanup_idle',
			request,
			head: 'b'.repeat(40),
			now: requestedAt + previewIdleMs,
		},
		null,
	],
] satisfies Array<
	[string, Partial<Parameters<typeof decidePrPreview>[0]>, string | null]
>)('%s routes the preview correctly', (_name, changes, result) => {
	expect(decidePrPreview({ ...pr, ...changes })).toBe(result)
})

test('only an Actions comment with the leading marker can control preview state', () => {
	const body = writePreviewRequest(previewUrlMarker, request)
	const bot = { login: 'github-actions[bot]' }
	const trusted = { body, user: bot }
	expect(
		findPreviewComment(
			[
				{ body, user: { login: 'contributor' } },
				{ body: `Quotation: ${body}`, user: bot },
				trusted,
			],
			previewUrlMarker,
		),
	).toBe(trusted)
})

test('the manual deploy run is scoped to its head and removed by new requests', () => {
	const body = writePreviewDispatchRun(
		writePreviewRequest(previewUrlMarker, request),
		'1234',
	)
	expect(readPreviewDispatchRun(body, head)).toBe('1234')
	expect(readPreviewDispatchRun(body, 'b'.repeat(40))).toBeNull()
	const newRequest = { ...request, requestedAt: requestedAt + 1 }
	const updated = writePreviewRequest(body, newRequest)
	expect(readPreviewRequest(updated)).toEqual({ ...newRequest, idle: false })
	expect(readPreviewDispatchRun(updated, head)).toBeNull()
})

test.each([
	[previewUrlMarker, head, false],
	[writePreviewRequest(previewUrlMarker, request), head, true],
	[writePreviewRequest(previewUrlMarker, request), 'b'.repeat(40), false],
	[
		writePreviewRequest(previewUrlMarker, { ...request, idle: true }),
		head,
		false,
	],
] as const)(
	'sweep only selects a managed, still-idle PR preview',
	async (body, sha, idle) => {
		const fetcher: typeof fetch = async (url) => {
			if (String(url).includes('/comments?')) {
				return Response.json([{ body, user: { login: 'github-actions[bot]' } }])
			}
			return Response.json({ state: 'open', head: { sha } })
		}
		expect(
			await readIdlePrPreview({
				repository: 'example/project',
				number: 42,
				githubToken: 'test',
				now: requestedAt + previewIdleMs,
				fetcher,
			}),
		).toBe(idle)
	},
)

test('advises a preview with deduplicated reasons for deployed integration changes', () => {
	expect(
		advisePreview([
			'packages/worker/wrangler.jsonc',
			'packages/worker/migrations/0001-schema.sql',
			'packages/worker/src/oauth-provider.ts',
			'packages/worker/src/webhooks/verify.ts',
			'.github/workflows/preview.yml',
			'packages/worker/src/artifacts/client.ts',
		]),
	).toEqual({
		advised: true,
		reasons: [
			'Worker bindings or Wrangler configuration',
			'migrations or Durable Object behavior',
			'OAuth or webhook behavior',
			'deployment or preview configuration',
			'real Artifacts integration',
		],
	})
})

test('does not advise a deployment for docs, isolated tests, or locally testable code', () => {
	expect(
		advisePreview([
			'docs/contributing/oauth.md',
			'packages/worker/src/artifacts/client.node.test.ts',
			'packages/worker/src/pricing.ts',
		]),
	).toEqual({ advised: false, reasons: [] })
})

test('preview Workers receive Artifacts credentials only from the required repository secret', () => {
	const workflow = readFileSync(
		new URL('../../.github/workflows/preview.yml', import.meta.url),
		'utf8',
	)
	const syncStep = workflow
		.split('Sync preview app Worker secrets (bulk)')[1]
		?.split('\n      - name:')[0]
	expect(syncStep).toMatch(
		/CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN:\s+\$\{\{ secrets\.CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN \}\}/,
	)
	const syncCommands = syncStep
		?.split('\n')
		.filter((line) => line.includes('node tools/ci/sync-worker-secrets.ts'))
	expect(syncCommands).toHaveLength(3)
	for (const command of syncCommands ?? []) {
		expect(
			command.match(
				/--set-from-env(?:-optional)? CLOUDFLARE_ARTIFACTS_API_TOKEN=\S+/g,
			),
		).toEqual([
			'--set-from-env CLOUDFLARE_ARTIFACTS_API_TOKEN=CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN',
		])
	}
})

test('preview workflow routes and groups preview-test labels with the PR preview', () => {
	const workflow = readFileSync(
		new URL('../../.github/workflows/preview.yml', import.meta.url),
		'utf8',
	)
	const concurrencyBlock = workflow.split('jobs:')[0] ?? ''
	const routeBlock = workflow.split('  route:')[1]?.split('  deploy:')[0] ?? ''
	expect(concurrencyBlock).toContain(
		"!startsWith(github.event.label.name, 'preview-test:')",
	)
	expect(routeBlock).toContain(
		"startsWith(github.event.label.name, 'preview-test:')",
	)
})
