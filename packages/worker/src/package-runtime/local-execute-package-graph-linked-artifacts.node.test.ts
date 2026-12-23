import { beforeEach, expect, test, vi } from 'vitest'
import {
	moduleGraphMockModule as mockModule,
	createSavedPackageRecord,
} from '#worker/test-support/module-graph.ts'
import {
	buildLocalExecutePackageGraph,
	graphInput,
	makeArtifactHit,
	makeLoadedSource,
} from '#worker/test-support/local-execute-package-graph.ts'
import type * as PublishedBundleArtifactsModule from './published-bundle-artifacts.ts'
import { linkedArtifactPrefix } from './module-graph-artifacts.ts'
import { createRelativeImportSpecifier } from './module-graph-path-basics.ts'
import { resolveRelativeModulePath } from './module-graph-paths.ts'
import { readPublishedBundleArtifact } from './published-runtime-artifacts.ts'

vi.mock('#worker/package-registry/repo.ts', () => ({
	resolveSavedPackageRef: (...args: Array<unknown>) =>
		mockModule.resolveSavedPackageRef(...args),
	getSavedPackageByName: (...args: Array<unknown>) =>
		mockModule.getSavedPackageByName(...args),
}))

vi.mock('#worker/package-registry/source.ts', () => ({
	loadPackageSourceBySourceId: (...args: Array<unknown>) =>
		mockModule.loadPackageSourceBySourceId(...args),
	loadServingPackageSourceBySourceId: (...args: Array<unknown>) =>
		mockModule.loadPackageSourceBySourceId(...args),
}))

vi.mock('./published-bundle-artifacts.ts', async () => {
	const actual = await vi.importActual<typeof PublishedBundleArtifactsModule>(
		'./published-bundle-artifacts.ts',
	)
	return {
		...actual,
		loadPublishedBundleArtifactByIdentity: (...args: Array<unknown>) =>
			mockModule.loadPublishedBundleArtifactByIdentity(...args),
	}
})

beforeEach(() => {
	vi.clearAllMocks()
})

const linkedDependencyPrefixes = {
	discord: linkedArtifactPrefix({
		specifier: 'kody:@kentcdodds/discord/edit-message',
		sourceId: 'source-discord',
		publishedCommit: 'commit-discord',
	}),
	github: linkedArtifactPrefix({
		specifier: 'kody:@kentcdodds/github/comment',
		sourceId: 'source-github',
		publishedCommit: 'commit-github',
	}),
}
const grokPrefix = linkedArtifactPrefix({
	specifier: 'kody:@kentcdodds/grok-bot/wake',
	sourceId: 'source-grok',
	publishedCommit: 'commit-grok',
})
const linkedRuntimeStub =
	'export function __kodyMeterStaticPackageExport(_id, value) { return value }'

function linkedProxyTo(target: string) {
	return `import * as __kodyPackageModule from ${JSON.stringify(target)};\nimport { __kodyMeterStaticPackageExport } from "../.__kody_virtual__/runtime.js";\nexport default __kodyMeterStaticPackageExport("pkg", __kodyPackageModule.default);\n`
}

/**
 * An `./advance` artifact that links discord and github, which both link
 * grok-bot. `nested` is how linking wrote it before #5153 (a grok-bot copy
 * inside each dependency's prefix); `hoisted` is how it writes it since (one
 * grok-bot at the artifact's own `.__kody_linked__/artifacts/` root).
 */
function advanceArtifactModules(layout: 'nested' | 'hoisted') {
	const modules: Record<string, string> = {
		'dist/advance.js':
			'import editMessage from "../.__kody_linked__/discord.js";\nimport comment from "../.__kody_linked__/github.js";\nexport default async function advance() { return [editMessage(), comment()] }\n',
		'.__kody_virtual__/runtime.js': linkedRuntimeStub,
	}
	for (const [name, prefix] of Object.entries(linkedDependencyPrefixes)) {
		const grokInDependency =
			layout === 'nested' ? `${prefix}/${grokPrefix}` : grokPrefix
		Object.assign(modules, {
			[`.__kody_linked__/${name}.js`]: linkedProxyTo(
				`./artifacts/${prefix.slice('.__kody_linked__/artifacts/'.length)}/bundle.js`,
			),
			[`${prefix}/bundle.js`]:
				'import wake from "./.__kody_linked__/grok.js";\nexport default function run() { return wake() }\n',
			[`${prefix}/.__kody_virtual__/runtime.js`]: linkedRuntimeStub,
			[`${prefix}/.__kody_linked__/grok.js`]: linkedProxyTo(
				layout === 'nested'
					? `./artifacts/${grokPrefix.slice('.__kody_linked__/artifacts/'.length)}/bundle.js`
					: createRelativeImportSpecifier(
							`${prefix}/.__kody_linked__/grok.js`,
							`${grokInDependency}/bundle.js`,
						),
			),
			[`${grokInDependency}/bundle.js`]:
				'export default function wake() { return "woke" }\n',
			[`${grokInDependency}/.__kody_virtual__/runtime.js`]: linkedRuntimeStub,
		})
	}
	return modules
}

test.each(['nested', 'hoisted'] as const)(
	'buildLocalExecutePackageGraph loads a %s-layout artifact whose linked kody:@ dependencies share a linked package once',
	async (layout) => {
		mockModule.getSavedPackageByName.mockResolvedValue(
			createSavedPackageRecord(),
		)
		mockModule.loadPackageSourceBySourceId.mockResolvedValue(
			makeLoadedSource({
				exports: { './advance': './src/advance.ts' },
				files: {
					'src/advance.ts':
						"import editMessage from 'kody:@kentcdodds/discord/edit-message'\nexport default async function advance() { return editMessage() }",
				},
			}),
		)
		mockModule.loadPublishedBundleArtifactByIdentity.mockResolvedValue(
			makeArtifactHit({
				artifactName: './advance',
				entryPoint: 'src/advance.ts',
				mainModule: 'dist/advance.js',
				modules: advanceArtifactModules(layout),
			}),
		)

		const graph = await buildLocalExecutePackageGraph({
			...graphInput,
			code: `import advance from 'kody:@kentcdodds/example-package/advance'
export default async function main() { return typeof advance }`,
		})

		const moduleNames = new Set(graph.modules.map((module) => module.name))
		const grokBundles = graph.modules.filter((module) =>
			module.esModule!.includes('return "woke"'),
		)
		expect(grokBundles).toHaveLength(1)
		expect(grokBundles[0]?.name).toContain('/.__published_bundle__/')
		for (const module of graph.modules) {
			for (const [, specifier] of module.esModule!.matchAll(
				/(?:from|import) ["'](\.[^"']*(?:__kody_linked__|bundle\.js)[^"']*)["']/g,
			)) {
				expect(
					moduleNames.has(resolveRelativeModulePath(module.name, specifier!)!),
					`${module.name} imports ${specifier}`,
				).toBe(true)
			}
		}
	},
)

test('buildLocalExecutePackageGraph preserves a repaired lazy linked workflow facade', async () => {
	const modules = advanceArtifactModules('hoisted')
	modules[`${grokPrefix}/bundle.js`] = `
import { workflows } from "./.__kody_virtual__/runtime.js";
import __kodyBaseRuntimeDefault, { __kodyCreatePackageBoundStorage } from "./.__kody_virtual__/runtime.js";
var packageStorage, KodyRuntime;
var init_runtime = __esm(() => {
  packageStorage = __kodyCreatePackageBoundStorage("pkg-grok");
  KodyRuntime = Object.freeze({ defaultValue: __kodyBaseRuntimeDefault });
});
function __esm(initialize) {
  return () => { if (initialize) { initialize(); initialize = null; } };
}
export default function wake() {
  init_runtime();
  return workflows.create({ exportName: "./wakes/tick" });
}
`
	const { artifact, row } = makeArtifactHit({
		artifactName: './advance',
		entryPoint: 'src/advance.ts',
		mainModule: 'dist/advance.js',
		modules,
	})
	const stored = {
		...artifact,
		packageBindingRewrite: 1,
		dependencies: [
			{
				packageId: 'pkg-grok',
				sourceId: 'source-grok',
				publishedCommit: 'commit-grok',
				kodyId: 'grok-bot',
			},
		],
	}
	const loaded = await readPublishedBundleArtifact({
		env: { BUNDLE_ARTIFACTS_KV: { get: async () => stored } } as unknown as Env,
		kvKey: 'artifact',
	})
	expect(loaded).not.toBeNull()
	mockModule.getSavedPackageByName.mockResolvedValue(createSavedPackageRecord())
	mockModule.loadPackageSourceBySourceId.mockResolvedValue(
		makeLoadedSource({
			exports: { './advance': './src/advance.ts' },
			files: { 'src/advance.ts': 'export default function advance() {}' },
		}),
	)
	mockModule.loadPublishedBundleArtifactByIdentity.mockResolvedValue({
		row,
		artifact: loaded,
	})
	const graph = await buildLocalExecutePackageGraph({
		...graphInput,
		code: `import advance from 'kody:@kentcdodds/example-package/advance'
export default async function main() { return advance() }`,
	})
	const dependency = graph.modules.find(({ name }) =>
		name.endsWith(`${grokPrefix}/bundle.js`),
	)
	expect(dependency?.esModule).toContain(
		'var workflows = __kodyBindWorkflows("pkg-grok");',
	)
	expect(dependency?.esModule).toContain(
		'return workflows.create({ exportName: "./wakes/tick" });',
	)
})
