import { spawnSync } from 'node:child_process'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'

const repoRoot = path.resolve(import.meta.dirname, '../..')
const rules = [
	'require-outbound-deadline',
	'no-floating-promise',
	'no-swallowed-error',
	'no-direct-queue-settlement',
] as const

async function lint(
	lines: Array<string>,
	siblings: Record<string, string> = {},
) {
	const dir = await mkdtemp(path.join(os.tmpdir(), 'request-path-safety-'))
	const fixturePath = path.join(dir, 'fixture.ts')
	const configPath = path.join(dir, 'oxlint.json')
	await writeFile(fixturePath, [...lines, ''].join('\n'))
	for (const [name, text] of Object.entries(siblings)) {
		await writeFile(path.join(dir, name), text)
	}
	await writeFile(
		configPath,
		JSON.stringify({
			jsPlugins: [path.join(repoRoot, 'tools/oxlint/local-plugin.js')],
			rules: Object.fromEntries(
				rules.map((rule) => [`kody-custom/${rule}`, 'error']),
			),
		}),
	)
	try {
		const result = spawnSync(
			path.join(repoRoot, 'node_modules', 'oxlint', 'bin', 'oxlint'),
			['-c', configPath, fixturePath],
			{ cwd: repoRoot, encoding: 'utf8' },
		)
		const output = `${result.stdout}\n${result.stderr}`
		const count = (rule: (typeof rules)[number]) =>
			output.split(`kody-custom(${rule})`).length - 1
		return { output, status: result.status, count }
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
}

test('require-outbound-deadline flags R2, fetch, RPC, stub and artifacts repo calls outside withDeadline', async () => {
	const result = await lint([
		'export async function step(env: any, stub: any, repo: any, bucket: any) {',
		"	await bucket.head('key')",
		"	await env.BLOBS_BUCKET.put('key', 'value')",
		"	await fetch('https://example.com')",
		"	await env.API_WORKER.fetch('https://example.com')",
		'	await repoSessionRpc({ env }).persist()',
		'	await stub.run()',
		'	await repo.info()',
		'}',
	])
	expect(result.count('require-outbound-deadline')).toBe(7)
	expect(result.status).not.toBe(0)
})

test('require-outbound-deadline skips D1, KV and Durable Object local storage', async () => {
	const result = await lint([
		'export class Room {',
		'	ctx: any',
		'	storage: any',
		'	async step(env: any, db: any, kv: any, state: any) {',
		"		await env.APP_DB.prepare('SELECT 1').first()",
		"		await db.prepare('SELECT 1').bind(1).all()",
		'		await env.APP_DB.batch([])',
		"		await db.exec('SELECT 1')",
		"		await env.BUNDLE_ARTIFACTS_KV.get('key')",
		"		await kv.put('key', 'value')",
		"		await this.ctx.storage.get('key')",
		"		await this.ctx.storage.put('key', 1)",
		'		await this.ctx.storage.list()',
		"		await state.storage.delete('key')",
		"		await this.storage.get('key')",
		'	}',
		'}',
	])
	expect(result.count('require-outbound-deadline')).toBe(0)
})

test('require-outbound-deadline flags the method call on an Rpc factory result, not the factory', async () => {
	const result = await lint([
		'export async function step(env: any, id: string) {',
		'	const session = repoSessionRpc(env, id)',
		'	const meter = userMeterRpc({ env, userId: id })',
		'	await meter.reserveStorageBytes({ bytes: 1 })',
		'	await session.persist()',
		'	await runLogRpc({ env, userId: id }).getRun({ runId: id })',
		'	await runUserMeterRpc({ env, userId: id }).then((meter: any) => meter)',
		'	return session',
		'}',
	])
	expect(result.count('require-outbound-deadline')).toBe(3)
	for (const line of [4, 5, 6]) {
		expect(result.output).toContain(`fixture.ts:${line}:`)
	}
})

test('require-outbound-deadline accepts fetch calls that carry a signal', async () => {
	const result = await lint([
		'export async function step(url: string, signal: AbortSignal) {',
		'	await fetch(url, { method: "POST", signal })',
		'	await fetch(url, { signal: AbortSignal.timeout(10_000) })',
		'	const init: RequestInit = { method: "GET", signal: AbortSignal.timeout(10_000) }',
		'	await fetch(url, init)',
		'	const request = new Request(url, { signal })',
		'	await fetch(request)',
		'	await fetch(new Request(url, { signal }))',
		'	await fetch(url, { method: "POST", signal } as RequestInit)',
		'	let next = new Request(url)',
		'	next = new Request(url, { signal })',
		'	await fetch(next)',
		'}',
	])
	expect(result.count('require-outbound-deadline')).toBe(0)
})

test('require-outbound-deadline still flags fetch without a signal', async () => {
	const result = await lint([
		'export async function step(url: string, init: RequestInit, env: any) {',
		'	await fetch(url, { method: "POST" })',
		'	await fetch(url, init)',
		'	const request = new Request(url, { method: "POST" })',
		'	await fetch(request)',
		'	await fetch(url, { ...init })',
		'	let next = new Request(url, { signal: AbortSignal.timeout(1) })',
		'	next = new Request(url)',
		'	await fetch(next)',
		"	await env.COMMUNITY_ASSETS.get('key')",
		'}',
	])
	expect(result.count('require-outbound-deadline')).toBe(6)
})

test('require-outbound-deadline skips in-process fetch forwarding', async () => {
	const result = await lint([
		'export class Entry {',
		'	async fetch(request: Request, env: any, ctx: any, oauthProvider: any, assets: any, handler: any, appHandler: any) {',
		'		await env.ASSETS.fetch(request)',
		'		await assets.fetch(request)',
		'		await oauthProvider.fetch(request, env, ctx)',
		'		await handler.fetch(request, env, ctx)',
		'		await appHandler.fetch(request, env, ctx)',
		'		await ctx.exports.KodyFetchGateway({ props: {} }).fetch(request)',
		'		await workerExports.KodyFetchGateway({ props: {} }).fetch(request)',
		'		return super.fetch(request)',
		'	}',
		'}',
	])
	expect(result.count('require-outbound-deadline')).toBe(0)
})

test('require-outbound-deadline flags queue producer send and sendBatch calls outside withDeadline', async () => {
	const result = await lint([
		'export async function step(env: any, queue: any, dispatchQueue: any, mailer: any) {',
		'	await env.WEBHOOK_DISPATCH_QUEUE.send({ id: 1 }, { delaySeconds: 5 })',
		'	await env.PACKAGE_EVENT_QUEUE.sendBatch([{ body: 1 }])',
		'	await queue.send({ id: 2 })',
		'	await dispatchQueue.sendBatch([])',
		'	await mailer.send({ to: 1 })',
		'}',
	])
	expect(result.count('require-outbound-deadline')).toBe(4)
	expect(result.status).not.toBe(0)
})

test('require-outbound-deadline treats imported boundary helpers as outbound calls', async () => {
	const result = await lint([
		"import { routeExecute } from '#worker/execution-contexts/routing.ts'",
		"import { resolveArtifactSourceHead } from '#worker/repo/artifacts.ts'",
		"import { readArtifactFileAtCommit } from '#worker/repo/artifact-file.ts'",
		'export async function step(input: any) {',
		'	await routeExecute(input)',
		'	await resolveArtifactSourceHead(input)',
		'	await readArtifactFileAtCommit(input)',
		'}',
	])
	expect(result.count('require-outbound-deadline')).toBe(3)
})

test('require-outbound-deadline skips helpers that only read D1 or KV', async () => {
	const result = await lint([
		"import { computeEffectivePermissions } from '#worker/authorization/authorize.ts'",
		"import { resolvePackageOwnerContext } from '#worker/package-registry/package-owner.ts'",
		"import { getChain } from '#worker/execution-contexts/store.ts'",
		"import { recordWebhookDelivery } from '#worker/webhooks/delivery.ts'",
		'export async function step(input: any) {',
		'	await computeEffectivePermissions(input)',
		'	await resolvePackageOwnerContext(input)',
		'	await getChain(input.db, input)',
		'	await recordWebhookDelivery(input)',
		'}',
	])
	expect(result.count('require-outbound-deadline')).toBe(0)
})

test('require-outbound-deadline flags stub factory calls and their bound receivers', async () => {
	const result = await lint([
		'export async function step(env: any) {',
		'	await sessionStub(env, "ec").recordRunPackages({})',
		'	const session = sessionStub(env, "ec")',
		'	await session.authorizeRunCall({})',
		'}',
	])
	expect(result.count('require-outbound-deadline')).toBe(2)
})

test('require-outbound-deadline flags outbound calls in the withDeadline options', async () => {
	const result = await lint([
		'export async function step(env: any) {',
		'	await withDeadline(',
		"		{ label: await env.CONFIG_BUCKET.get('label'), timeoutMs: 1 },",
		'		() => fetch("https://example.com"),',
		'	)',
		'}',
	])
	expect(result.count('require-outbound-deadline')).toBe(1)
})

test('require-outbound-deadline allows calls inside withDeadline', async () => {
	const result = await lint([
		"import { routeExecute } from '#worker/execution-contexts/routing.ts'",
		'export async function step(env: any, input: any) {',
		'	await withDeadline({ label: "step.fetch", timeoutMs: 1 }, (signal) =>',
		"		fetch('https://example.com', { signal }),",
		'	)',
		'	await withDeadline({ label: "step.kv", timeoutMs: 1 }, () =>',
		"		env.BUNDLE_ARTIFACTS_KV.delete('key'),",
		'	)',
		'	await withDeadline({ label: "step.route", timeoutMs: 1 }, (signal) =>',
		'		routeExecute({ ...input, signal }),',
		'	)',
		'}',
	])
	expect(result.count('require-outbound-deadline')).toBe(0)
})

test('no-floating-promise flags void, bare async calls, dangling chains and Promise statics', async () => {
	const result = await lint([
		'async function audit() {}',
		'const auditArrow = async () => {}',
		'export async function step() {',
		'	void audit()',
		'	audit()',
		'	auditArrow()',
		'	audit().then(() => {})',
		'	Promise.all([audit()])',
		'}',
	])
	expect(result.count('no-floating-promise')).toBe(5)
})

test('no-floating-promise flags calls to imported async functions', async () => {
	const result = await lint(
		[
			"import { purge, purgeArrow, syncHelper } from './helpers.ts'",
			'export async function step() {',
			'	purge()',
			'	void purgeArrow()',
			'	syncHelper()',
			'}',
		],
		{
			'helpers.ts': [
				'export async function purge() {}',
				'export const purgeArrow = async () => {}',
				'export function syncHelper() {}',
				'',
			].join('\n'),
		},
	)
	expect(result.count('no-floating-promise')).toBe(2)
})

test('no-floating-promise allows awaited, returned and waitUntil promises', async () => {
	const result = await lint(
		[
			"import { purge } from './helpers.ts'",
			'async function audit() {}',
			'export async function step(ctx: { waitUntil: (p: Promise<unknown>) => void }) {',
			'	await audit()',
			'	await purge()',
			'	ctx.waitUntil(audit())',
			'	ctx.waitUntil(purge())',
			'	return audit()',
			'}',
		],
		{ 'helpers.ts': 'export async function purge() {}\n' },
	)
	expect(result.count('no-floating-promise')).toBe(0)
})

test('no-floating-promise allows work registered with deferWork', async () => {
	const result = await lint([
		'async function audit() {}',
		'export function step() {',
		"	deferWork('audit-failed', () => audit())",
		"	void deferWork('audit-failed', () => audit())",
		'}',
	])
	expect(result.count('no-floating-promise')).toBe(0)
})

test('no-floating-promise allows catch and two-handler then chains', async () => {
	const result = await lint([
		'const p = Promise.resolve()',
		'const reader = { cancel: async () => {} }',
		'function a() {}',
		'function b() {}',
		'export function step() {',
		'	p.catch(() => {})',
		'	void p.catch(() => {})',
		'	p.then(a, b)',
		'	reader.cancel().catch(() => {})',
		'}',
	])
	expect(result.count('no-floating-promise')).toBe(0)
})

test('no-floating-promise still flags one-handler then, finally, and bare cancellation', async () => {
	const result = await lint([
		'const p = Promise.resolve()',
		'const reader = { cancel: async () => {} }',
		'function a() {}',
		'function f() {}',
		'export function step() {',
		'	p.then(a)',
		'	void p.finally(f)',
		'	void reader.cancel()',
		'}',
	])
	expect(result.count('no-floating-promise')).toBe(3)
	expect(result.status).not.toBe(0)
})

test('no-floating-promise flags catch and then chains without a rejection handler', async () => {
	const result = await lint([
		'const p = Promise.resolve()',
		'function a() {}',
		'const handlers = [() => {}]',
		'export function step() {',
		'	p.catch(undefined)',
		'	void p.catch(null)',
		'	p.then(a, undefined)',
		'	void p.then(a, null)',
		'	p.catch(...handlers)',
		'	p.then(a, void 0)',
		'}',
	])
	expect(result.count('no-floating-promise')).toBe(6)
})

test('no-floating-promise allows synchronous Durable Object storage KV calls', async () => {
	const result = await lint([
		'export function step(ctx: any) {',
		'	ctx.storage.kv.put("key", "value")',
		'	ctx.storage.kv.delete("key")',
		'}',
	])
	expect(result.count('no-floating-promise')).toBe(0)
})

test('no-swallowed-error flags catch blocks and .catch handlers that drop the error', async () => {
	const result = await lint([
		'async function audit() {}',
		'export async function step() {',
		'	try {',
		'		await audit()',
		'	} catch {}',
		'	try {',
		'		await audit()',
		'	} catch (error) {',
		"		console.warn('step-failed')",
		'	}',
		'	try {',
		'		await audit()',
		'	} catch {',
		'		return null',
		'	}',
		'	await audit().catch(() => {})',
		'	await audit().then(undefined, () => false)',
		'}',
	])
	expect(result.count('no-swallowed-error')).toBe(5)
})

test('no-swallowed-error allows rethrow, typed failures, failure builders, edge error responses, collectors and reportHandledError', async () => {
	const result = await lint([
		'async function audit() {}',
		'export async function step(warnings: Array<string>) {',
		'	try {',
		'		await audit()',
		'	} catch (error) {',
		'		throw error',
		'	}',
		'	try {',
		'		await audit()',
		'	} catch (error) {',
		"		return { kind: 'audit_failed' as const, error }",
		'	}',
		'	try {',
		'		await audit()',
		'	} catch (error) {',
		'		return deadlineFailure(error)',
		'	}',
		'	try {',
		'		await audit()',
		'	} catch (error) {',
		'		warnings.push(String(error))',
		'	}',
		'	try {',
		'		await audit()',
		'	} catch (error) {',
		'		return apiErrorResponse(error)',
		'	}',
		"	await audit().catch((error) => reportHandledError('step.audit', error))",
		'}',
	])
	expect(result.count('no-swallowed-error')).toBe(0)
})

const requestPathDirectories = [
	'**/packages/worker/src/open-api/**',
	'**/packages/worker/src/publish-offload/**',
]

type OxlintConfig = {
	overrides: Array<{ files: Array<string>; rules: Record<string, string> }>
}

async function readOxlintConfig() {
	return JSON.parse(
		await readFile(
			path.join(repoRoot, 'tools/oxlint/oxlint-rules.json'),
			'utf8',
		),
	) as OxlintConfig
}

test('the request-path rules are errors for the request-path directories and every listed file exists', async () => {
	const config = await readOxlintConfig()
	const pathOverride = config.overrides.find((override) =>
		override.files.includes(requestPathDirectories[0]!),
	)
	for (const directory of requestPathDirectories) {
		expect(pathOverride?.files).toContain(directory)
	}
	expect(pathOverride?.rules['kody-custom/no-floating-promise']).toBe('error')
	for (const file of pathOverride?.files ?? []) {
		if (file.endsWith('/**')) continue
		await access(path.join(repoRoot, file.replace(/^\*\*\//, '')))
	}
	const consumerOverride = config.overrides.find(
		(override) =>
			override.rules['kody-custom/no-direct-queue-settlement'] === 'error',
	)
	expect(consumerOverride?.files).toContain(
		'**/packages/worker/src/webhooks/dispatch-queue.ts',
	)
	for (const file of consumerOverride?.files ?? []) {
		await access(path.join(repoRoot, file.replace(/^\*\*\//, '')))
	}
})

test('require-outbound-deadline covers deployed server source in one override and excludes tests', async () => {
	const config = await readOxlintConfig()
	const enabled = config.overrides.filter(
		(override) =>
			override.rules['kody-custom/require-outbound-deadline'] === 'error',
	)
	expect(enabled).toHaveLength(1)
	expect(enabled[0]?.files).toEqual([
		'**/packages/worker/src/**',
		'**/packages/shared/src/**',
		'**/packages/*-worker/src/**',
	])
	const disabled = config.overrides.filter(
		(override) =>
			override.rules['kody-custom/require-outbound-deadline'] === 'off',
	)
	expect(disabled).toHaveLength(1)
	expect(disabled[0]?.rules['kody-custom/no-floating-promise']).toBe('off')
	expect(disabled[0]?.files).toEqual(
		expect.arrayContaining([
			'**/packages/worker/src/**/*.test.ts',
			'**/packages/worker/src/test-support/**',
			'**/packages/shared/src/**/*.test.ts',
			'**/packages/*-worker/src/**/*.test.ts',
		]),
	)
})

test('no-floating-promise and no-swallowed-error cover deployed server source and exclude tests', async () => {
	const config = JSON.parse(
		await readFile(
			path.join(repoRoot, 'tools/oxlint/oxlint-rules.json'),
			'utf8',
		),
	) as {
		overrides: Array<{ files: Array<string>; rules: Record<string, string> }>
	}
	const serverOverride = config.overrides.find(
		(override) =>
			override.rules['kody-custom/no-floating-promise'] === 'error' &&
			override.files.includes('**/packages/worker/src/**'),
	)
	expect(serverOverride?.files).toEqual(
		expect.arrayContaining([
			'**/packages/worker/src/**',
			'**/packages/shared/src/**',
			'**/packages/*-worker/src/**',
		]),
	)
	expect(serverOverride?.rules).toEqual({
		'kody-custom/no-floating-promise': 'error',
		'kody-custom/require-outbound-deadline': 'error',
		'kody-custom/no-swallowed-error': 'error',
		'kody-custom/no-bare-not-found-error': 'error',
	})
	const testOverride = config.overrides.find(
		(override) =>
			override.rules['kody-custom/no-floating-promise'] === 'off' &&
			override.files.includes('**/packages/worker/src/**/*.test.ts'),
	)
	expect(testOverride?.files).toEqual(
		expect.arrayContaining([
			'**/packages/worker/src/**/*.test.ts',
			'**/packages/worker/src/**/*.test-support.ts',
			'**/packages/worker/src/test-support/**',
			'**/packages/worker/src/tests/**',
			'**/packages/shared/src/**/*.test.ts',
			'**/packages/*-worker/src/**/*.test.ts',
			'**/packages/*-worker/src/test-support/**',
		]),
	)
	expect(testOverride?.rules['kody-custom/no-swallowed-error']).toBe('off')
	const narrowerSwallowedOverrides = config.overrides.filter(
		(override) =>
			override !== serverOverride &&
			override !== testOverride &&
			'kody-custom/no-swallowed-error' in override.rules,
	)
	expect(narrowerSwallowedOverrides).toEqual([])
})

test('require-outbound-deadline treats webhook dispatch and run record helpers as outbound calls', async () => {
	const result = await lint([
		"import { dispatchWebhookInvocation } from '#worker/webhooks/delivery.ts'",
		"import { getRunRecord } from '#worker/run-records/service.ts'",
		'export async function step(input: any) {',
		'	await dispatchWebhookInvocation(input)',
		'	await getRunRecord(input)',
		'}',
	])
	expect(result.count('require-outbound-deadline')).toBe(2)
})

test('no-swallowed-error accepts the consumer reporters', async () => {
	const result = await lint([
		"import { reportConsumerError, reportConsumerWarning } from '#worker/outbound/consumer-errors.ts'",
		'export async function step(run: () => Promise<void>) {',
		'	try {',
		'		await run()',
		'	} catch (error) {',
		"		reportConsumerWarning('step-failed', { error })",
		'	}',
		"	await run().catch((error: unknown) => reportConsumerError('step-failed', { error }))",
		'	try {',
		'		await run()',
		'	} catch {}',
		'}',
	])
	expect(result.count('no-swallowed-error')).toBe(1)
})

test('no-direct-queue-settlement flags ack and retry calls on queue messages and batches', async () => {
	const result = await lint([
		'export function settle(batch: any, message: any) {',
		'	message.ack()',
		'	message.retry({ delaySeconds: 30 })',
		'	batch.ackAll()',
		'	batch.retryAll()',
		'}',
	])
	expect(result.count('no-direct-queue-settlement')).toBe(4)
	expect(result.output).toContain('settleQueueBatch')
})

test('no-swallowed-error accepts console and Sentry calls that pass the caught error', async () => {
	const result = await lint([
		'async function audit() {}',
		'export async function step() {',
		'	try {',
		'		await audit()',
		'	} catch (error) {',
		"		console.error('step-failed', error)",
		'	}',
		'	try {',
		'		await audit()',
		'	} catch (error) {',
		"		console.warn('step-failed', { message: String(error) })",
		'	}',
		'	try {',
		'		await audit()',
		'	} catch (cause) {',
		"		console.info('step-failed', cause instanceof Error ? cause.message : cause)",
		'	}',
		'	try {',
		'		await audit()',
		'	} catch (error) {',
		'		Sentry.captureException(error)',
		'	}',
		"	await audit().catch((error) => console.error('step-failed', error))",
		'}',
	])
	expect(result.count('no-swallowed-error')).toBe(0)
})

test('no-swallowed-error still flags log calls that do not pass the caught error', async () => {
	const result = await lint([
		'async function audit() {}',
		'export async function step(other: unknown) {',
		'	try {',
		'		await audit()',
		'	} catch (error) {',
		"		console.error('step-failed', { error: other })",
		'	}',
		'	try {',
		'		await audit()',
		'	} catch {',
		"		console.error('step-failed')",
		'	}',
		"	await audit().catch(() => console.warn('step-failed'))",
		'	try {',
		'		await audit()',
		'	} catch (error) {',
		"		console.log('step-failed', error)",
		'	}',
		'}',
	])
	expect(result.count('no-swallowed-error')).toBe(4)
})

test('no-swallowed-error skips catch clauses whose try block does not await', async () => {
	const result = await lint([
		'async function audit() {}',
		'export async function step(text: string) {',
		'	try {',
		'		return JSON.parse(text)',
		'	} catch {',
		'		return null',
		'	}',
		'}',
		'export async function later(items: Array<string>) {',
		'	try {',
		'		items.forEach(async () => {',
		'			await audit()',
		'		})',
		'	} catch {}',
		'	try {',
		'		for await (const item of items) audit()',
		'	} catch {}',
		'	try {',
		'		await audit()',
		'	} catch {}',
		'}',
	])
	expect(result.count('no-swallowed-error')).toBe(2)
})

test('no-swallowed-error accepts ok: false results and Errors or Failures collectors', async () => {
	const result = await lint([
		'async function audit() {}',
		'export async function step(taskErrors: Array<unknown>, report: any) {',
		'	try {',
		'		await audit()',
		'	} catch (error) {',
		'		return { ok: false as const, error: String(error) }',
		'	}',
		'	try {',
		'		await audit()',
		'	} catch (error) {',
		'		taskErrors.push(error)',
		'	}',
		'	try {',
		'		await audit()',
		'	} catch (error) {',
		'		report.followUpFailures.push({ error })',
		'	}',
		'	await audit().catch(() => ({ ok: false }))',
		'}',
	])
	expect(result.count('no-swallowed-error')).toBe(0)
})

test('no-swallowed-error still flags ok: true results and pushes onto other arrays', async () => {
	const result = await lint([
		'async function audit() {}',
		'export async function step(items: Array<unknown>) {',
		'	try {',
		'		await audit()',
		'	} catch {',
		'		return { ok: true }',
		'	}',
		'	try {',
		'		await audit()',
		'	} catch (error) {',
		'		items.push(error)',
		'	}',
		'}',
	])
	expect(result.count('no-swallowed-error')).toBe(2)
})

test('no-swallowed-error accepts local and imported helpers declared to return never', async () => {
	const result = await lint(
		[
			"import { mapThingError, describeThingError } from './helpers.ts'",
			'async function audit() {}',
			'function mapLocalError(error: unknown): never {',
			'	throw error',
			'}',
			'export async function step() {',
			'	try {',
			'		await audit()',
			'	} catch (error) {',
			'		mapThingError(error)',
			'	}',
			'	try {',
			'		await audit()',
			'	} catch (error) {',
			'		mapLocalError(error)',
			'	}',
			'	try {',
			'		await audit()',
			'	} catch (error) {',
			'		describeThingError(error)',
			'	}',
			'}',
		],
		{
			'helpers.ts': [
				'export function mapThingError(',
				'	error: unknown,',
				'	context: { label: string } = { label: "thing" },',
				'): never {',
				'	throw new Error(`${context.label}: ${String(error)}`)',
				'}',
				'export function describeThingError(error: unknown): string {',
				'	return String(error)',
				'}',
				'',
			].join('\n'),
		},
	)
	expect(result.count('no-swallowed-error')).toBe(1)
	expect(result.output).toContain('fixture.ts:19:')
})

test('no-swallowed-error resolves named rejection handlers', async () => {
	const result = await lint(
		[
			"import { logImportedFailure, ignoreImportedFailure, ignoreCommentedFailure, logWithUrl } from './handlers.ts'",
			'async function audit() {}',
			'function warnAuditFailed(error: unknown) {',
			"	console.warn('audit-failed', error)",
			'}',
			'const reportAuditFailed = (error: unknown) =>',
			"	reportHandledError('step-audit', error)",
			'function ignoreAuditFailure() {}',
			'export async function step() {',
			'	await audit().catch(warnAuditFailed)',
			'	await audit().catch(reportAuditFailed)',
			'	await audit().catch(logImportedFailure)',
			'	await audit().catch(ignoreAuditFailure)',
			'	await audit().catch(ignoreImportedFailure)',
			'	await audit().catch(ignoreCommentedFailure)',
			'	await audit().catch(logWithUrl)',
			'}',
		],
		{
			'handlers.ts': [
				'export function logImportedFailure(error: unknown) {',
				"	console.error('imported-failed', error)",
				'}',
				'export function ignoreImportedFailure(error: unknown) {',
				"	console.error('imported-failed')",
				'}',
				'export function ignoreCommentedFailure(error: unknown) {',
				'	// callers throw on their own',
				'}',
				'export function logWithUrl(error: unknown) {',
				"	console.error('see https://kody.codes/health', error)",
				'}',
				'',
			].join('\n'),
		},
	)
	expect(result.count('no-swallowed-error')).toBe(3)
})

test('no-swallowed-error accepts an empty .catch handler only with a reason comment', async () => {
	const result = await lint([
		'async function audit() {}',
		'export async function step() {',
		'	const done = audit()',
		'	// Mark the derived promise handled; callers that await it still see the error.',
		'	done.catch(() => {})',
		'	done.catch(() => {}) // the awaiting caller observes the rejection',
		'	done.catch(() => {',
		'		// the awaiting caller observes the rejection',
		'	})',
		'	done.catch(() => {})',
		'	// oxlint-disable-next-line no-console',
		'	done.catch(() => {})',
		'	// a comment does not excuse a fallback value',
		'	done.catch(() => null)',
		'	done.catch(() => {}) // this reason belongs to this line only',
		'	done.catch(() => {})',
		'}',
	])
	expect(result.count('no-swallowed-error')).toBe(4)
})

test('no-swallowed-error accepts never-returning this methods and returned objects that carry the error', async () => {
	const result = await lint([
		'async function audit() {}',
		'export class Session {',
		'	private remapError(error: unknown): never {',
		'		throw error',
		'	}',
		'	private describe(error: unknown): string {',
		'		return String(error)',
		'	}',
		'	async read() {',
		'		try {',
		'			await audit()',
		'		} catch (error) {',
		'			this.remapError(error)',
		'		}',
		'		try {',
		'			await audit()',
		'		} catch (error) {',
		'			return { value: null, loadError: error instanceof Error ? error.message : String(error) }',
		'		}',
		'		try {',
		'			await audit()',
		'		} catch (error) {',
		'			this.describe(error)',
		'		}',
		'		try {',
		'			await audit()',
		'		} catch {',
		'			return { value: null }',
		'		}',
		'	}',
		'}',
		'export class Other {',
		'	private remapError(error: unknown): string {',
		'		return String(error)',
		'	}',
		'	async read() {',
		'		try {',
		'			await audit()',
		'		} catch (error) {',
		'			this.remapError(error)',
		'		}',
		'	}',
		'}',
	])
	expect(result.count('no-swallowed-error')).toBe(3)
})
