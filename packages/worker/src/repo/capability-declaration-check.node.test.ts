import { expect, test } from 'vitest'
import type { ClosurePackage } from '#worker/package-codemods/package-app-capability-closure.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import {
	buildCapabilityDeclarationCheck,
	computeCapabilityClosure,
	findCapabilityDeclarationGaps,
} from './capability-declaration-check.ts'

function kodyManifest(kody: Record<string, unknown> = {}) {
	return {
		kody: { description: 'Example.', ...kody },
	} as unknown as AuthoredPackageJson
}

function manifestFiles(kody: Record<string, unknown>) {
	return JSON.stringify({
		name: '@example/helper',
		exports: { '.': './src/index.ts' },
		kody: { description: 'Example.', ...kody },
	})
}

test('an undeclared literal call in a library package warns without failing', async () => {
	const manifest = kodyManifest()
	const sourceFiles = {
		'package.json': manifestFiles({}),
		'src/index.ts':
			"import { kody } from 'kody:runtime'\nexport default async () => { await kody.secretList({}); await kody.visitorNeed({}) }\n",
	}
	expect(
		await findCapabilityDeclarationGaps({ manifest, sourceFiles }),
	).toEqual([
		{ kind: 'undeclared', path: 'src/index.ts', names: ['secretList'] },
	])
	const check = await buildCapabilityDeclarationCheck({
		manifest,
		sourceFiles,
	})
	expect(check).toMatchObject({ kind: 'capabilities', ok: true })
	expect(check?.message).toContain('`src/index.ts` calls `secretList`')
	expect(check?.message).toContain('`kody.capabilities`')
})

test('a library declares in kody.capabilities, an app in kody.app.capabilities', async () => {
	const sourceFiles = {
		'src/index.ts':
			"import { kody } from 'kody:runtime'\nexport default async () => { await kody.secretList({}) }\n",
	}
	expect(
		await buildCapabilityDeclarationCheck({
			manifest: kodyManifest({ capabilities: ['secretList'] }),
			sourceFiles,
		}),
	).toBeNull()
	expect(
		await buildCapabilityDeclarationCheck({
			manifest: kodyManifest({
				app: { entry: 'src/index.ts', capabilities: ['secretList'] },
			}),
			sourceFiles,
		}),
	).toBeNull()
	expect(
		(
			await buildCapabilityDeclarationCheck({
				manifest: kodyManifest({
					capabilities: ['secretList'],
					app: { entry: 'src/index.ts' },
				}),
				sourceFiles,
			})
		)?.message,
	).toContain('secretList')
})

test('apps are pointed at kody.app.capabilities', async () => {
	const check = await buildCapabilityDeclarationCheck({
		manifest: kodyManifest({ app: { entry: 'src/index.ts' } }),
		sourceFiles: {
			'src/index.ts':
				"import { kody } from 'kody:runtime'\nexport default async () => kody.secretList({})\n",
		},
	})
	expect(check).toMatchObject({ kind: 'capabilities', ok: false })
	expect(check?.message).toContain('`kody.app.capabilities`')
})

test('a proven unknown app call is distinguished from a missing declaration', async () => {
	const check = await buildCapabilityDeclarationCheck({
		manifest: appManifest(),
		sourceFiles: {
			'index.ts': `import { kody } from 'kody:runtime'
				export default async () => {
					await kody.notAnExampleCapability({})
					await kody.secretList({})
				}`,
		},
	})
	expect(check?.ok).toBe(false)
	expect(check?.message).toContain(
		'calls unknown capability name(s) `notAnExampleCapability`',
	)
	expect(check?.message).toContain(
		'declaring these names will not make them available',
	)
	expect(check?.message).toContain(
		'calls `secretList`, which the package does not declare',
	)
})

test('an app ignores unreachable calls and warns on computed calls even with declarations', async () => {
	const check = await buildCapabilityDeclarationCheck({
		manifest: appManifest(['jobList']),
		sourceFiles: {
			'index.ts':
				"import { kody } from 'kody:runtime'; export default (tool) => kody.mcp.notes.$tools[tool]({})",
			'unreached.ts':
				"import { kody } from 'kody:runtime'; export default () => kody.secretList({})",
		},
	})
	expect(check).toMatchObject({ kind: 'capabilities', ok: true })
	expect(check?.message).toContain('picks 1 capability name(s) at run time')
	expect(check?.message).not.toContain('secretList')
})

test('an exact reachable MCP call blocks until declared', async () => {
	const sourceFiles = {
		'index.ts':
			"import { kody } from 'kody:runtime'; export default () => kody.mcp.notes.$tools.list_notes({})",
	}
	expect(
		await buildCapabilityDeclarationCheck({
			manifest: appManifest(),
			sourceFiles,
		}),
	).toMatchObject({
		kind: 'capabilities',
		ok: false,
		message: expect.stringContaining('mcp:notes:list_notes'),
	})
	expect(
		await buildCapabilityDeclarationCheck({
			manifest: appManifest(['mcp:notes:list_notes']),
			sourceFiles,
		}),
	).toBeNull()
})

test('a flat MCP call warns about the supported call syntax even if declared', async () => {
	const sourceFiles = {
		'index.ts':
			"import { kody } from 'kody:runtime'; export default () => kody['mcp:notes:list_notes']({})",
	}
	for (const capabilities of [[], ['mcp:notes:list_notes']]) {
		expect(
			await buildCapabilityDeclarationCheck({
				manifest: appManifest(capabilities),
				sourceFiles,
			}),
		).toMatchObject({
			ok: true,
			message: expect.stringContaining('kody.mcp.<server>.$tools.<tool>()'),
		})
	}
})

test('computed names warn only while nothing is declared', async () => {
	const sourceFiles = {
		'src/index.ts':
			"import { kody } from 'kody:runtime'\nexport default async (name) => { await kody[name]({}); return kody.mcp }\n",
	}
	expect(
		await findCapabilityDeclarationGaps({
			manifest: kodyManifest(),
			sourceFiles,
		}),
	).toEqual([{ kind: 'unverifiable', path: 'src/index.ts', calls: 2 }])
	expect(
		await findCapabilityDeclarationGaps({
			manifest: kodyManifest({ capabilities: ['secretList'] }),
			sourceFiles,
		}),
	).toEqual([])
})

test('a package with no kody calls has no check result', async () => {
	expect(
		await buildCapabilityDeclarationCheck({
			manifest: kodyManifest(),
			sourceFiles: { 'src/index.ts': 'export const answer = 42\n' },
		}),
	).toBeNull()
})

test('a module-level kody that is not the runtime bridge is ignored', async () => {
	expect(
		await buildCapabilityDeclarationCheck({
			manifest: kodyManifest(),
			sourceFiles: {
				'src/index.ts':
					'const kody = { send() {} }\nexport default () => kody.send()\n',
			},
		}),
	).toBeNull()
})

test('a kody binding read from a kody:runtime namespace import is still the bridge', async () => {
	expect(
		(
			await buildCapabilityDeclarationCheck({
				manifest: kodyManifest(),
				sourceFiles: {
					'src/index.ts':
						"import * as runtime from 'kody:runtime'\nconst kody = runtime.kody\nexport default () => kody.secretList({})\n",
				},
			})
		)?.message,
	).toContain('secretList')
})

function helperPackage(kody: Record<string, unknown>): ClosurePackage {
	return {
		id: 'pkg-example-helper',
		manifest: {
			name: '@example/helper',
			exports: { '.': './index.ts' },
			kody: { description: 'Example helper.', ...kody },
		} as unknown as ClosurePackage['manifest'],
		files: {
			'package.json': '{}',
			'index.ts':
				"import { kody } from 'kody:runtime'\nexport const listSecrets = () => kody.secretList({})\n",
		},
	}
}

function appManifest(capabilities: Array<string> = []) {
	return {
		name: '@example/app',
		kody: {
			description: 'Example app.',
			app: { entry: './index.ts', capabilities },
		},
	} as unknown as AuthoredPackageJson
}

const importsHelper = {
	'index.ts':
		"import { listSecrets } from 'kody:@example/helper'\nexport default async () => listSecrets()\n",
}

function loaderFor(packages: Record<string, ClosurePackage>) {
	return async (name: string) => packages[name] ?? null
}

test('the effective set adds what imported packages declare', async () => {
	const closure = await computeCapabilityClosure({
		manifest: appManifest(['jobList']),
		sourceFiles: importsHelper,
		loadPackage: loaderFor({
			'@example/helper': helperPackage({ capabilities: ['secretList'] }),
		}),
	})
	expect(closure.effective).toEqual(['jobList', 'secretList'])
	expect(closure.uncovered).toEqual([])
	expect(
		await buildCapabilityDeclarationCheck({
			manifest: appManifest(),
			sourceFiles: {
				'index.ts':
					"import { listSecrets } from 'kody:@example/helper'; import { kody } from 'kody:runtime'; export default () => [listSecrets(), kody.secretList({})]",
			},
			loadPackage: loaderFor({
				'@example/helper': helperPackage({ capabilities: ['secretList'] }),
			}),
		}),
	).toBeNull()
})

test('an app is covered by declarations reached through a dependency directory import', async () => {
	const helper = helperPackage({})
	helper.files['index.ts'] = "export { listSecrets } from './ui'"
	helper.files['ui/index.tsx'] =
		"export { listSecrets } from 'kody:@example/tools'"
	const tools = helperPackage({ capabilities: ['secretList'] })
	tools.id = 'pkg-example-tools'
	tools.manifest.name = '@example/tools'

	expect(
		await buildCapabilityDeclarationCheck({
			manifest: appManifest(),
			sourceFiles: {
				'index.ts':
					"import { listSecrets } from 'kody:@example/helper'; import { kody } from 'kody:runtime'; export default () => [listSecrets(), kody.secretList({})]",
			},
			loadPackage: loaderFor({
				'@example/helper': helper,
				'@example/tools': tools,
			}),
		}),
	).toBeNull()
})

test('an app fails when neither it nor its imports declare a proven imported call', async () => {
	const loadPackage = loaderFor({ '@example/helper': helperPackage({}) })
	const check = await buildCapabilityDeclarationCheck({
		manifest: appManifest(),
		sourceFiles: importsHelper,
		loadPackage,
	})
	expect(check).toMatchObject({ kind: 'capabilities', ok: false })
	expect(check?.message).toContain('Imported packages call `secretList`')
	expect(check?.message).toContain('`kody.app.capabilities`')
	expect(
		await buildCapabilityDeclarationCheck({
			manifest: appManifest(['secretList']),
			sourceFiles: importsHelper,
			loadPackage,
		}),
	).toBeNull()
})

test('a library is covered by what its imports declare', async () => {
	const manifest = {
		name: '@example/wrapper',
		kody: { description: 'Example.' },
	} as unknown as AuthoredPackageJson
	expect(
		await buildCapabilityDeclarationCheck({
			manifest,
			sourceFiles: importsHelper,
			loadPackage: loaderFor({
				'@example/helper': helperPackage({ capabilities: ['secretList'] }),
			}),
		}),
	).toBeNull()
	expect(
		(
			await buildCapabilityDeclarationCheck({
				manifest,
				sourceFiles: importsHelper,
				loadPackage: loaderFor({ '@example/helper': helperPackage({}) }),
			})
		)?.message,
	).toContain('Imported packages call `secretList`')
})

test('imports that do not resolve are reported as unchecked', async () => {
	const check = await buildCapabilityDeclarationCheck({
		manifest: appManifest(['secretList']),
		sourceFiles: importsHelper,
		loadPackage: loaderFor({}),
	})
	expect(check?.message).toContain(
		'1 import(s) of other packages could not be resolved statically',
	)
})

test("an app's own computed import() is reported apart from other packages", async () => {
	const check = await buildCapabilityDeclarationCheck({
		manifest: appManifest(),
		sourceFiles: {
			'index.ts':
				"import { listSecrets } from 'kody:@example/helper'\nexport default async (page) => [listSecrets(), await import(`./pages/${page}.ts`)]\n",
		},
		loadPackage: loaderFor({
			'@example/helper': helperPackage({}),
		}),
	})
	expect(check).toMatchObject({ kind: 'capabilities', ok: true })
	expect(check?.message).not.toContain('import(s) of other packages')
	expect(check?.message).toContain(
		"This package's own files have 1 import(s) that cannot be followed statically",
	)
	expect(check?.message).toContain(
		"publish withholds this app's profile grants",
	)
})

test('the profile grant note is only for apps', async () => {
	const library = {
		name: '@example/wrapper',
		kody: { description: 'Example.' },
	} as unknown as AuthoredPackageJson
	const check = await buildCapabilityDeclarationCheck({
		manifest: library,
		sourceFiles: importsHelper,
		loadPackage: loaderFor({}),
	})
	expect(check?.message).toContain(
		'1 import(s) of other packages could not be resolved statically',
	)
	expect(check?.message).not.toContain('profile grants')
})

test('a loader failure is reported instead of failing the check', async () => {
	const check = await buildCapabilityDeclarationCheck({
		manifest: appManifest(['secretList']),
		sourceFiles: importsHelper,
		loadPackage: async () => {
			throw new Error('boom')
		},
	})
	expect(check).toMatchObject({ kind: 'capabilities', ok: true })
	expect(check?.message).not.toContain('boom')
})

test('a closure walk past its budget is reported instead of holding publish', async () => {
	const check = await buildCapabilityDeclarationCheck({
		manifest: appManifest(['secretList']),
		sourceFiles: importsHelper,
		loadPackage: () => new Promise(() => {}),
		closureBudgetMs: 10,
	})
	expect(check?.message).toContain('walking the import closure took too long')
})

test('a failing import keeps the gaps already found in other imports', async () => {
	const check = await buildCapabilityDeclarationCheck({
		manifest: appManifest(),
		sourceFiles: {
			'index.ts':
				"import { listSecrets } from 'kody:@example/helper'\nimport { other } from 'kody:@example/other'\nexport default async () => [listSecrets(), other()]\n",
		},
		loadPackage: async (name) => {
			if (name === '@example/helper') return helperPackage({})
			throw new Error('boom')
		},
	})
	expect(check).toMatchObject({ kind: 'capabilities', ok: true })
	expect(check?.message).toContain('secretList')
	expect(check?.message).toContain('could not be resolved statically')
	expect(check?.message).not.toContain('boom')
})

test('a bundled module that reuses the renamed kody import for locals reports only real bridge calls', async () => {
	const bundled = [
		'import{kody as a}from"kody:runtime";',
		'function rows(e){let a=[];a.push(e);return a.map(e=>e.id)}',
		'function pick(a){return a.filter(Boolean).at(0)}',
		'var last=a=>a.find(e=>e.done);',
		'function hoisted(e){if(e){var a=[e]}return a.map(String)}',
		'function loop(e){for(let a of e)a.push(1);try{}catch(a){a.at(0)}}',
		'class Box{static{let a=[];a.push(1)}run(a){return a.map(String)}}',
		'export async function load(e){return[rows(e),await a.secretList({}),await a.metaGetCurrentUser({})]}',
		'export function later(e){{let a=e;a.push(1)}return a.valueGet({})}',
		'export function early(e=a.emailSend({})){var a=[e];return a.map(String)}',
		'export class Keyed{[a.secretSet({})](a){return a.map(String)}}',
	].join('')
	expect(
		await findCapabilityDeclarationGaps({
			manifest: kodyManifest(),
			sourceFiles: {
				'package.json': manifestFiles({}),
				'src/index.ts': bundled,
			},
		}),
	).toEqual([
		{
			kind: 'undeclared',
			path: 'src/index.ts',
			names: ['emailSend', 'secretList', 'secretSet', 'valueGet'],
		},
	])
})

test('one app declaring a capability does not cover another app calling it', async () => {
	const kody = {
		app: {
			default: { entry: 'src/portal.ts', capabilities: [] },
			admin: { entry: 'src/admin.ts', capabilities: ['secretList'] },
		},
	}
	const sourceFiles = {
		'package.json': manifestFiles(kody),
		'src/portal.ts':
			"import { kody } from 'kody:runtime'\nexport default async () => { await kody.secretList({}) }\n",
		'src/admin.ts':
			"import { kody } from 'kody:runtime'\nexport default async () => { await kody.secretList({}) }\n",
	}
	expect(
		await findCapabilityDeclarationGaps({
			manifest: kodyManifest(kody),
			sourceFiles,
		}),
	).toEqual([
		{ kind: 'undeclared', path: 'src/portal.ts', names: ['secretList'] },
	])
})

test('one app declaring a capability does not cover another app calling it', async () => {
	const call =
		"import { kody } from 'kody:runtime'\nexport default { fetch: async () => { await kody.secretList({}); return new Response('ok') } }\n"
	const kody = {
		app: {
			default: { entry: 'src/default.ts', capabilities: ['secretList'] },
			admin: { entry: 'src/admin.ts' },
		},
	}
	const check = await buildCapabilityDeclarationCheck({
		manifest: { ...kodyManifest(kody), name: '@example/helper' },
		sourceFiles: {
			'package.json': manifestFiles(kody),
			'src/default.ts': call,
			'src/admin.ts': call,
		},
	})
	expect(check).toMatchObject({ kind: 'capabilities', ok: false })
	expect(check?.message).toContain('`src/admin.ts` calls `secretList`')
	expect(check?.message).not.toContain('src/default.ts')
})

test('an app with a computed import does not excuse a sibling gap', async () => {
	const kody = {
		app: {
			default: { entry: 'src/default.ts' },
			admin: { entry: 'src/admin.ts' },
		},
	}
	const check = await buildCapabilityDeclarationCheck({
		manifest: { ...kodyManifest(kody), name: '@example/helper' },
		sourceFiles: {
			'package.json': manifestFiles(kody),
			'src/default.ts':
				"import { kody } from 'kody:runtime'\nexport default { fetch: async () => { await kody.secretList({}); return new Response('ok') } }\n",
			'src/admin.ts':
				"export default { fetch: async (request: Request) => { await import(new URL(request.url).pathname); return new Response('ok') } }\n",
		},
	})
	expect(check).toMatchObject({ kind: 'capabilities', ok: false })
	expect(check?.message).toContain('`src/default.ts` calls `secretList`')
})
