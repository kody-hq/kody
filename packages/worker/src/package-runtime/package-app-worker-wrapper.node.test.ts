import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createRuntimeModuleSource } from './module-graph.ts'
import { createPackageAppWorkerSource } from './package-app.ts'

// Runs the real prebuilt sandbox wrapper, exactly as the host assembles it,
// against the real kody:runtime module and a package app on disk, in a plain
// Node process (the wrapper imports the runtime and app modules by computed
// relative specifier, which Vite's module runner does not resolve). Only
// `cloudflare:workers`, the bridge binding, and outbound fetch are stand-ins.

const bindingToken = 'a'.repeat(64)
const boundPackageId = 'pkg-dependency'
const visitTicketHeader = 'X-Kody-Visit-Ticket'

const appSource = `
import { kody, packageContext } from './.__kody_virtual__/runtime.js';
export default {
	async fetch(request) {
		const url = new URL(request.url);
		if (url.pathname === '/outbound') {
			await new Promise((resolve) => setTimeout(resolve, Number(url.searchParams.get('wait') ?? 0)));
			const response = await fetch('https://upstream.example/data', {
				headers: {
					'x-kody-secret-authority': 'pkg-forged',
					'X-Kody-Visit-Ticket': 'forged-ticket',
					'x-kody-reported-caller-module': 'forged/module.js',
					'x-app-header': 'kept',
				},
			});
			return new Response(await response.text());
		}
		if (url.pathname === '/call') {
			try {
				const value = await kody.demoCapability({ a: 1 });
				return Response.json({ value, packageId: packageContext?.packageId ?? null });
			} catch (error) {
				return Response.json({ denied: String(error?.message) }, { status: 403 });
			}
		}
		if (url.pathname === '/scope') {
			return Response.json({
				config: typeof __kodyPackageAppConfig,
				globalToken: JSON.stringify(Object.keys(globalThis)).includes(${JSON.stringify(bindingToken)}),
			});
		}
		return new Response('not found', { status: 404 });
	},
};
`

// Runs in the child process. Prints one JSON document with every scenario.
const driverSource = `
const outbound = [];
globalThis.fetch = async (_input, init) => {
	outbound.push(Object.fromEntries(new Headers(init?.headers)));
	return new Response('upstream-body');
};
const { PackageAppWorker } = await import('./package-app-entry.mjs');

function createWorker(settle = () => ({ ok: true, value: null })) {
	const calls = [];
	let directCalls = 0;
	const direct = () => { directCalls += 1; throw new Error('direct bridge call'); };
	const bridge = {
		async settle(method, args) {
			calls.push({ method, args });
			return settle(method, args);
		},
		callCapability: direct,
		packageBoundCall: direct,
		packageSecretGet: direct,
	};
	const worker = new PackageAppWorker(
		{ props: {}, waitUntil: () => {} },
		{
			KODY_RUNTIME: bridge,
			__kodyPackageContext: { packageId: 'pkg-app', kodyId: 'app' },
			__kodyPackageApps: null,
		},
	);
	return { worker, calls, directCalls: () => directCalls };
}
const settleCapability = (outcome) => (method) =>
	method === 'callCapability' ? outcome : { ok: true, value: null };
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
const result = {};

{
	const { worker } = createWorker();
	const request = (ticket, wait) => worker.fetch(
		new Request('https://alice.kody.run/outbound?wait=' + wait, {
			headers: ticket ? { ${JSON.stringify(visitTicketHeader)}: ticket } : {},
		}),
	);
	// The slow request starts first and finishes last.
	const responses = await Promise.all([request('ticket-slow', 40), request('ticket-fast', 0)]);
	result.concurrentBodies = await Promise.all(responses.map((response) => response.text()));
	result.dispatchTimings = responses.map((response) => response.headers.get('x-kody-app-dispatch-timing'));
	result.concurrentOutbound = outbound.splice(0);
	await (await request(null, 0)).text();
	result.anonymousOutbound = outbound.splice(0);
}
{
	const { worker, calls, directCalls } = createWorker(settleCapability({ ok: true, value: 'granted' }));
	const response = await worker.fetch(new Request('https://alice.kody.run/call', {
		headers: { ${JSON.stringify(visitTicketHeader)}: 'ticket-1' },
	}));
	result.allowed = { status: response.status, body: await response.json() };
	await settled();
	result.allowedCalls = calls;
	result.allowedDirectCalls = directCalls();
}
{
	const { worker, directCalls } = createWorker(settleCapability({ ok: false, error: new Error('capability denied') }));
	const response = await worker.fetch(new Request('https://alice.kody.run/call'));
	result.denied = { status: response.status, body: await response.json() };
	result.deniedDirectCalls = directCalls();
}
{
	const { worker } = createWorker();
	const response = await worker.fetch(new Request('https://alice.kody.run/scope'));
	result.scope = await response.json();
}
process.stdout.write(JSON.stringify(result));
`

type OutboundHeaders = Record<string, string>
type WrapperRun = {
	concurrentBodies: Array<string>
	dispatchTimings: [string, string]
	concurrentOutbound: Array<OutboundHeaders>
	anonymousOutbound: Array<OutboundHeaders>
	allowed: { status: number; body: unknown }
	allowedCalls: Array<{ method: string; args: Array<unknown> }>
	allowedDirectCalls: number
	denied: { status: number; body: unknown }
	deniedDirectCalls: number
	scope: unknown
}

let dir = ''
let run: WrapperRun

beforeAll(async () => {
	const wrapper = await createPackageAppWorkerSource({
		mainModule: 'app.js',
		preview: false,
		prodPreview: false,
		previewDispatch: false,
		rewriteNullPackagesInvoke: false,
		preloadMcpServerNames: false,
		packageBindingIds: [boundPackageId],
		packageBindingToken: bindingToken,
		identityOnlyOrgSlug: null,
		packageAppApexHostnames: ['kody.run'],
		packageAppCookiePrefix: '',
		clockOffsetMs: 0,
		exposeDevErrors: false,
	})
	dir = await realpath(await mkdtemp(join(tmpdir(), 'kody-app-wrapper-')))
	const files: Record<string, string> = {
		'package-app-entry.mjs': wrapper.replaceAll(
			'"cloudflare:workers"',
			'"./cloudflare-workers.mjs"',
		),
		'cloudflare-workers.mjs': `
export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }
export const tracing = undefined;
export function waitUntil() {}
`,
		'.__kody_virtual__/runtime.js': createRuntimeModuleSource(),
		'app.js': appSource,
		'driver.mjs': driverSource,
		'package.json': '{"type":"module"}',
	}
	for (const [path, source] of Object.entries(files)) {
		await mkdir(dirname(join(dir, path)), { recursive: true })
		await writeFile(join(dir, path), source, 'utf8')
	}
	const { stdout } = await promisify(execFile)(
		process.execPath,
		['driver.mjs'],
		{ cwd: dir, timeout: 30_000 },
	)
	run = JSON.parse(stdout) as WrapperRun
}, 60_000)

afterAll(async () => {
	if (dir) await rm(dir, { recursive: true, force: true })
})

test('the wrapper reports the constructor timestamp on the first fetch only', () => {
	const [cold, warm] = run.dispatchTimings
	const [coldDispatch, , , , constructorAt] = cold.split(';')
	const [kind, fetchAt] = coldDispatch!.split(',')
	expect(kind).toBe('1')
	expect(Number(constructorAt)).toBeGreaterThan(0)
	expect(Number(constructorAt)).toBeLessThanOrEqual(Number(fetchAt))
	expect(warm.startsWith('0,')).toBe(true)
	expect(warm.split(';')[4]).toBe('')
})

test('wrapper strips forged authority headers and stamps each request with its own visit ticket', () => {
	expect(run.concurrentBodies).toEqual(['upstream-body', 'upstream-body'])
	const ticketHeader = visitTicketHeader.toLowerCase()
	// The slow request started first and finished last: it kept its own ticket.
	expect(
		run.concurrentOutbound.map((headers) => headers[ticketHeader]),
	).toEqual(['ticket-fast', 'ticket-slow'])
	for (const headers of [...run.concurrentOutbound, ...run.anonymousOutbound]) {
		expect(headers['x-kody-secret-authority']).toBeUndefined()
		expect(headers['x-kody-reported-caller-module']).not.toBe(
			'forged/module.js',
		)
		expect(headers['x-app-header']).toBe('kept')
	}
	expect(run.anonymousOutbound).toHaveLength(1)
	expect(run.anonymousOutbound[0]?.[ticketHeader]).toBeUndefined()
})

test('wrapper reaches the bridge only through settle and rethrows a refusal inside the app', () => {
	expect(run.allowed).toEqual({
		status: 200,
		body: { value: 'granted', packageId: 'pkg-app' },
	})
	expect(run.allowedDirectCalls).toBe(0)
	expect(
		run.allowedCalls.find((call) => call.method === 'callCapability')?.args[0],
	).toMatchObject({
		name: 'demoCapability',
		args: { a: 1 },
		visitTicket: 'ticket-1',
	})
	// Package code's own calls never carry the per-build capability.
	for (const call of run.allowedCalls) {
		if (call.method.startsWith('packageRuntime')) continue
		expect(JSON.stringify(call.args)).not.toContain(bindingToken)
	}
	expect(run.denied).toEqual({
		status: 403,
		body: { denied: 'capability denied' },
	})
	expect(run.deniedDirectCalls).toBe(0)
})

test('wrapper keeps the config and binding token out of package code scope', () => {
	expect(run.scope).toEqual({ config: 'undefined', globalToken: false })
})
