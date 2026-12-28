import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { docsNav } from '#universal/docs-nav.ts'
import {
	experimentAudienceFlagKeys,
	notSelfServeExperimentFlags,
	selfServeExperiments,
} from './experiments.ts'
import { featureFlagDefinitions } from './registry.ts'

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))

test('every experiments-audience flag is in the self-serve registry or says why not', () => {
	const listed = new Set<string>(selfServeExperiments.map((e) => e.flagKey))
	const missing = experimentAudienceFlagKeys().filter(
		(key) => !listed.has(key) && !notSelfServeExperimentFlags[key],
	)
	expect(missing).toEqual([])
})

test('self-serve experiments are off by default outside the opted-in audience', () => {
	for (const experiment of selfServeExperiments) {
		const definition = featureFlagDefinitions.find(
			(flag) => flag.key === experiment.flagKey,
		)
		expect(definition, experiment.id).toBeDefined()
		if (definition?.defaultEnabled)
			expect(definition).toMatchObject({
				defaultAudience: 'experiments_opt_in',
			})
	}
	const ids = selfServeExperiments.map((e) => e.id)
	expect(new Set(ids).size).toBe(ids.length)
})

test('Chat is on for experimenters without a global rollout row', () => {
	expect(
		featureFlagDefinitions.find((flag) => flag.key === 'kody-chat'),
	).toMatchObject({
		defaultEnabled: true,
		defaultAudience: 'experiments_opt_in',
	})
})

test('every self-serve experiment has a served guide, a nav entry, and a docs/use page', () => {
	const navSlugs = new Set(
		docsNav.flatMap((section) => section.items.map((item) => item.slug)),
	)
	for (const experiment of selfServeExperiments) {
		const slug = experiment.docsSlug
		expect({
			slug,
			guide: existsSync(`${repoRoot}docs/guides/${slug}.md`),
			use: existsSync(`${repoRoot}docs/use/${slug}.md`),
			nav: navSlugs.has(slug),
		}).toEqual({ slug, guide: true, use: true, nav: true })
	}
})

test('Files and MCP Tasks are in the self-serve catalog', () => {
	expect(selfServeExperiments).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				id: 'files',
				flagKey: 'files-workspace',
				orgSection: 'files',
			}),
			expect.objectContaining({ id: 'mcp-tasks', flagKey: 'mcp-tasks' }),
		]),
	)
})

test('promoted flags are not registered or listed as experiments', () => {
	for (const [key, id] of [
		['execution-contexts', 'execution-contexts'],
		['publish-offload', 'publish-offload'],
		['mcp-events-extension', 'mcp-events'],
	]) {
		expect(featureFlagDefinitions.some((flag) => flag.key === key)).toBe(false)
		expect(
			selfServeExperiments.some((experiment) => experiment.id === id),
		).toBe(false)
	}
})
