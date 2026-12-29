import { expect, test, vi } from 'vitest'
import { runPackageTypecheckForSourceTree, runRepoChecks } from './checks.ts'
import { checkPublishedEntrypointsForRebuild } from './published-entrypoint-checks.ts'
import { withRequiredPackageDocs } from './checks-test-docs.ts'

// These tests run the real TypeScript language service (no mocks) so they
// prove what publish typecheck actually reports.

const packageTsconfig = JSON.stringify({
	compilerOptions: {
		allowImportingTsExtensions: true,
		module: 'esnext',
		moduleResolution: 'bundler',
		target: 'es2022',
		strict: true,
		noEmit: true,
	},
})

function createEsmTsconfig(
	moduleResolution: 'nodenext' | 'node16' | 'bundler',
) {
	return JSON.stringify({
		compilerOptions: {
			module: moduleResolution === 'bundler' ? 'esnext' : moduleResolution,
			moduleResolution,
			strict: true,
		},
	})
}

function createManifest(input: {
	type?: 'module'
	exports?: Record<string, string | { import?: string; types?: string }>
	jobs?: Record<string, { entry: string; schedule: Record<string, unknown> }>
	subscriptions?: Record<string, { handler: string }>
}) {
	return JSON.stringify({
		name: '@kody/typecheck-fixture',
		type: input.type,
		exports: input.exports ?? { '.': './src/index.ts' },
		kody: {
			id: 'typecheck-fixture',
			description: 'Typecheck fixture package',
			jobs: input.jobs,
			subscriptions: input.subscriptions,
		},
	})
}

async function runTypecheck(entries: Record<string, string>) {
	const files = withRequiredPackageDocs(new Map(Object.entries(entries)))
	const result = await runRepoChecks({
		workspace: {
			async readFile(path: string) {
				return files.get(path) ?? null
			},
			async glob() {
				return Array.from(files.keys()).map((path) => ({ path, type: 'file' }))
			},
		},
		manifestPath: 'package.json',
		sourceRoot: '/',
	})
	const typecheck = result.results.find((entry) => entry.kind === 'typecheck')
	if (!typecheck) throw new Error('Expected a typecheck result.')
	return typecheck
}

test('repeated checks use the bundled standard library offline and isolate each project', async () => {
	const fetch = vi
		.spyOn(globalThis, 'fetch')
		.mockRejectedValue(new Error('offline'))
	try {
		for (const type of ['number', 'string', 'number']) {
			const check = await runTypecheck({
				'package.json': createManifest({}),
				'tsconfig.json': packageTsconfig,
				'src/index.ts': `export const result: ${type} = new Set([1, 2]).size\n`,
			})
			if (type === 'number') expect(check?.ok).toBe(true)
			else
				expect(check).toMatchObject({
					ok: false,
					message: expect.stringContaining(
						"Type 'number' is not assignable to type 'string'",
					),
				})
		}
		expect(fetch).not.toHaveBeenCalled()
	} finally {
		fetch.mockRestore()
	}
})

test('export-only packages with a tsconfig fail publish typecheck on type errors in exported code', async () => {
	const typecheck = await runTypecheck({
		'package.json': createManifest({}),
		'tsconfig.json': packageTsconfig,
		'src/index.ts': 'export const answer: number = "forty-two"\n',
	})
	expect(typecheck).toEqual({
		kind: 'typecheck',
		ok: false,
		message:
			"src/index.ts:1:14 Type 'string' is not assignable to type 'number'.",
	})
})

test('missing type definition packages from author tsconfig fail as typecheck, not a thrown error', async () => {
	// KODY-8R: @typescript/vfs throws TS2688 for types:["node"] when the
	// check filesystem has no @types/node. Publish must return checks_failed
	// with that diagnostic instead of wrapping it as an internal ApiError.
	const files = withRequiredPackageDocs(
		new Map(
			Object.entries({
				'package.json': createManifest({}),
				'tsconfig.json': JSON.stringify({
					compilerOptions: {
						types: ['node'],
						strict: true,
						noEmit: true,
						module: 'esnext',
						moduleResolution: 'bundler',
						target: 'es2022',
					},
				}),
				'src/index.ts':
					'export default async function main() {\n  return 1\n}\n',
			}),
		),
	)
	const result = await runRepoChecks({
		workspace: {
			async readFile(path: string) {
				return files.get(path) ?? null
			},
			async glob() {
				return Array.from(files.keys()).map((path) => ({ path, type: 'file' }))
			},
		},
		manifestPath: 'package.json',
		sourceRoot: '/',
	})
	expect(result.ok).toBe(false)
	const typecheck = result.results.find((entry) => entry.kind === 'typecheck')
	expect(typecheck).toMatchObject({
		kind: 'typecheck',
		ok: false,
	})
	expect(typecheck?.message).toMatch(
		/error TS2688: Cannot find type definition file for 'node'/,
	)
	expect(typecheck?.message).toMatch(
		/Entry point of type library 'node' specified in compilerOptions/,
	)
})

test('publish typecheck follows exported code into reachable local modules only', async () => {
	const typecheck = await runTypecheck({
		'package.json': createManifest({}),
		'tsconfig.json': packageTsconfig,
		'src/index.ts': `import { z } from 'zod'
import { createRouter } from 'remix/router'
import other from 'kody:@kody/other-package/thing'
import { AsyncLocalStorage } from 'node:async_hooks'
import { packageStorage } from 'kody:runtime'
import { helper } from './helper.ts'
import type { Shape } from './types.ts'

export const shape: Shape = { label: helper() }
export const deps = { z, createRouter, other, AsyncLocalStorage, packageStorage }
`,
		'src/helper.ts': 'export const helper = (): string => 42\n',
		'src/types.ts':
			'export type Shape = { label: string }\nconst unused: number = "x"\n',
		'src/unreachable.ts': 'const ignored: number = "not imported"\n',
	})
	expect(typecheck.ok).toBe(false)
	expect(typecheck.message.split('\n')).toEqual([
		"src/helper.ts:1:37 Type 'number' is not assignable to type 'string'.",
		"src/types.ts:2:7 Type 'string' is not assignable to type 'number'.",
	])
})

test('publish typecheck gives kody.mcp server tools callable types', async () => {
	const typecheck = await runTypecheck({
		'package.json': JSON.stringify({
			name: '@kody/typecheck-fixture',
			exports: { '.': './src/index.ts' },
			kody: {
				id: 'typecheck-fixture',
				description: 'Typecheck fixture package',
				credentials: {
					home: {
						kind: 'mcp',
						description: 'Calls tools on the attached MCP server "home".',
					},
				},
			},
		}),
		'tsconfig.json': packageTsconfig,
		'src/index.ts': `import { kody } from 'kody:runtime'
export async function callTools() {
  const { home } = kody.mcp
  await kody.mcp['home'].$tools.court_set_rotosphere({ action: 'x' })
  await kody.mcp.home.$tools.tool({})
  await home.$tools.tool({})
  await home.$tasks.wait('t', { timeoutMs: 10 })
  await kody.someCapability({ action: 'x' })
}
`,
	})
	expect(typecheck).toEqual({
		kind: 'typecheck',
		ok: true,
		message:
			'No semantic diagnostics for 1 package runtime entrypoint(s) across 1 reachable source file(s).',
	})
})

test('publish typecheck types credential.visitor for executor needs', async () => {
	const typecheck = await runTypecheck({
		'package.json': JSON.stringify({
			name: '@kody/typecheck-fixture',
			exports: { '.': './src/index.ts' },
			kody: {
				id: 'typecheck-fixture',
				description: 'Typecheck fixture package',
				credentials: {
					github: {
						kind: 'secret',
						provider: 'github',
						supplier: 'executor',
						description: 'Each visitor brings their own GitHub token.',
					},
				},
			},
		}),
		'tsconfig.json': packageTsconfig,
		'src/index.ts': `import { credential } from 'kody:runtime'
export async function openVisitorGithub() {
  const github = await credential.visitor('github')
  return github.name
}
`,
	})
	expect(typecheck).toMatchObject({ kind: 'typecheck', ok: true })
})

test('publish typecheck treats default runtime visitor consent helpers as optional', async () => {
	const typecheck = await runTypecheck({
		'package.json': createManifest({}),
		'tsconfig.json': packageTsconfig,
		'src/index.ts': `import runtime from 'kody:runtime'
export default function canRead(request: Request): boolean {
  // @ts-expect-error The helper is not available in every runtime.
  runtime.hasScope(request, 'app:read')
  // @ts-expect-error The helper is not available in every runtime.
  runtime.hasVisitorCredential(request, 'github')
  return runtime.hasScope?.(request, 'app:read') === true &&
    runtime.hasVisitorCredential?.(request, 'github') === true
}
`,
	})
	expect(typecheck).toMatchObject({ kind: 'typecheck', ok: true })
})

test('export modules with only named exports pass publish typecheck', async () => {
	const typecheck = await runTypecheck({
		'package.json': createManifest({
			exports: { '.': './src/index.ts', './format': './src/format.ts' },
		}),
		'tsconfig.json': packageTsconfig,
		'src/index.ts': 'export const ready: boolean = true\n',
		'src/format.ts':
			'export function formatName(name: string) {\n  return name.trim()\n}\n',
	})
	expect(typecheck).toEqual({
		kind: 'typecheck',
		ok: true,
		message:
			'No semantic diagnostics for 2 package runtime entrypoint(s) across 2 reachable source file(s).',
	})
})

test('export types targets are typechecked alongside the runtime entry', async () => {
	const typecheck = await runTypecheck({
		'package.json': createManifest({
			exports: {
				'.': { import: './src/index.ts', types: './src/index.types.ts' },
				'./contract': { types: './src/contract.ts' },
			},
		}),
		'tsconfig.json': packageTsconfig,
		'src/index.ts': 'export default async () => ({ ok: true })\n',
		'src/index.types.ts':
			'/** Runs the package. */\nexport declare function run(): Promise<{ ok: boolean }>\nexport const broken: string = 1\n',
		'src/contract.ts': 'export type Contract = { id: MissingType }\n',
	})
	expect(typecheck.ok).toBe(false)
	expect(typecheck.message.split('\n')).toEqual([
		"src/contract.ts:1:30 Cannot find name 'MissingType'.",
		"src/index.types.ts:3:14 Type 'number' is not assignable to type 'string'.",
	])
})

test('an empty tsconfig still typechecks with TypeScript strict defaults', async () => {
	const typecheck = await runTypecheck({
		'package.json': createManifest({}),
		'tsconfig.json': '{}',
		'src/index.ts': 'export function greet(name) {\n  return `hi ${name}`\n}\n',
	})
	expect(typecheck).toEqual({
		kind: 'typecheck',
		ok: false,
		message: "src/index.ts:1:23 Parameter 'name' implicitly has an 'any' type.",
	})
}, 60_000)

test('job bodies with a tsconfig are typechecked, not only their default-export contract', async () => {
	const typecheck = await runTypecheck({
		'package.json': createManifest({
			jobs: {
				nightly: {
					entry: 'src/job.ts',
					schedule: { type: 'interval', every: '1h' },
				},
			},
		}),
		'tsconfig.json': packageTsconfig,
		'src/index.ts': 'export const ready = true\n',
		'src/job.ts':
			'export default async () => {\n  const count: number = "one"\n  return count\n}\n',
	})
	expect(typecheck).toEqual({
		kind: 'typecheck',
		ok: false,
		message: "src/job.ts:2:9 Type 'string' is not assignable to type 'number'.",
	})
}, 60_000)

test.each(['nodenext', 'node16', 'bundler'] as const)(
	'ESM jobs and subscription handlers pass publish typecheck with %s resolution',
	async (moduleResolution) => {
		const typecheck = await runTypecheck({
			'package.json': createManifest({
				type: 'module',
				jobs: {
					nightly: {
						entry: './src/job.ts',
						schedule: { type: 'interval', every: '1h' },
					},
				},
				subscriptions: {
					'email.message.received': { handler: './src/handler.ts' },
				},
			}),
			'tsconfig.json': createEsmTsconfig(moduleResolution),
			'src/index.ts': 'export const ready = true\n',
			'src/job.ts':
				"import { ready } from './index.ts'\nexport default async () => ready\n",
			'src/handler.ts':
				"import { ready } from './index.ts'\nexport default async () => ready\n",
		})
		expect(typecheck).toEqual({
			kind: 'typecheck',
			ok: true,
			message:
				'No semantic diagnostics for 3 package runtime entrypoint(s) across 3 reachable source file(s).',
		})
	},
	60_000,
)

test('the ESM callable harness still reports source, default export, and missing entry errors', async () => {
	const typecheck = await runPackageTypecheckForSourceTree({
		sourceFiles: {
			'package.json': createManifest({ type: 'module' }),
			'tsconfig.json': createEsmTsconfig('nodenext'),
			'src/invalid.ts': 'export default (): number => "one"\n',
			'src/not-callable.ts': 'export default 42\n',
		},
		targets: ['src/invalid.ts', 'src/not-callable.ts', 'src/missing.ts'].map(
			(path) => ({ path, kind: 'callable', emittedEventTopics: [] }),
		),
	})
	expect(typecheck.ok).toBe(false)
	expect(typecheck.message).toMatch(
		/src\/invalid\.ts:\d+:\d+ Type 'string' is not assignable to type 'number'/,
	)
	expect(typecheck.message).toMatch(
		/src\/not-callable\.ts Argument of type 'number' is not assignable/,
	)
	expect(typecheck.message).toContain(
		"src/missing.ts Cannot find module './src/missing.ts'",
	)
}, 60_000)

test('without a tsconfig, publish discloses that exports are not typechecked', async () => {
	const typecheck = await runTypecheck({
		'package.json': createManifest({}),
		'src/index.ts': 'export const answer: number = "forty-two"\n',
	})
	expect(typecheck).toEqual({
		kind: 'typecheck',
		ok: true,
		message:
			'Package source files, including package.json exports, are not typechecked: add a root tsconfig.json to typecheck every TypeScript file reachable from exports, jobs, and subscription handlers.',
	})
})

test('publish and invocation agree on exports with a narrowly typed required param', async () => {
	// The reported failure: an export like this passed publish, then every
	// invocation that rebuilt the artifact failed TS2345 against
	// `(params?: Record<string, unknown>) => unknown`. Invocation no longer
	// typechecks, so both sides accept it, with or without a tsconfig.
	const exportSource =
		'export default async function main(params: { name: string }) {\n  return params.name\n}\n'
	const sourceFiles = {
		'package.json': createManifest({}),
		'src/index.ts': exportSource,
	}
	expect(await runTypecheck(sourceFiles)).toMatchObject({
		kind: 'typecheck',
		ok: true,
	})
	expect(
		await runTypecheck({ ...sourceFiles, 'tsconfig.json': packageTsconfig }),
	).toMatchObject({ kind: 'typecheck', ok: true })
	expect(
		await checkPublishedEntrypointsForRebuild({
			sourceFiles,
			entryPoints: [{ path: 'src/index.ts' }],
		}),
	).toEqual({ ok: true })
}, 60_000)

test('package app rate-limit and spend helpers retain their specific result types', async () => {
	const typecheck = await runTypecheck({
		'package.json': createManifest({}),
		'tsconfig.json': packageTsconfig,
		'src/index.ts': `import { kody } from 'kody:runtime'

export async function readUsage() {
  const rateLimit = await kody.appRateLimit({
    key: 'send-message',
    limit: 5,
    windowSeconds: 60,
  })
  const allowed: boolean = rateLimit.allowed
  const spend = await kody.appSpendGet()
  const creditsMicroUsd: number = spend.creditsMicroUsd
  return { allowed, creditsMicroUsd }
}
`,
	})
	expect(typecheck).toMatchObject({ kind: 'typecheck', ok: true })
}, 60_000)

test('multi-callable typecheck keeps per-entrypoint diagnostics from one harness program', async () => {
	const typecheck = await runTypecheck({
		'package.json': createManifest({
			jobs: {
				a: {
					entry: 'src/job-a.ts',
					schedule: { type: 'interval', every: '1h' },
				},
				b: {
					entry: 'src/job-b.ts',
					schedule: { type: 'interval', every: '1h' },
				},
			},
		}),
		'src/index.ts': 'export const ready = true\n',
		'src/job-a.ts': 'export default async function run() { return "a" }\n',
		'src/job-b.ts': 'export default 42\n',
	})
	expect(typecheck.ok).toBe(false)
	// Harness contract failures keep the attributed source path without
	// attaching shifted harness line/column coordinates.
	expect(typecheck.message).toMatch(/src\/job-b\.ts /)
	expect(typecheck.message).toMatch(/not assignable|Argument of type/i)
	expect(typecheck.message).not.toMatch(/src\/job-b\.ts:\d+:\d+/)
	expect(typecheck.message).not.toMatch(/src\/job-a\.ts/)
}, 60_000)
