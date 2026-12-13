import { loadSkillMetrics } from '#app/skill-metrics.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	collectPackageSkills,
	buildPackageSkillsIndex,
} from '#worker/package-registry/package-skills.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'

vi.mock('#worker/package-registry/repo.ts', () => ({
	listSavedPackagesWithCommunityProvenanceByUserId: async () => [],
}))
vi.mock('#worker/run-records/service.ts', () => ({
	runLogRpc: () => ({ skillReadSummary: async () => ({}) }),
}))

test('skill metrics do not count a held package with no serving skills', async () => {
	const ownerUserId = ownerIdFromStored('user-1')
	const callerContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://kody.example',
		user: {
			userId: personIdFromStored('user-1'),
			email: 'a@example.com',
			displayName: 'A',
		},
	})
	const kodyId = '@owner/ship'
	const skills = await collectPackageSkills({
		files: {
			'skills/ship-it/SKILL.md':
				'---\nname: ship-it\ndescription: Ship the thing.\n---\n\n# Ship it\n',
		},
		kodyId,
	})
	const metrics = await loadSkillMetrics({
		env: { APP_DB: {} } as unknown as Env,
		callerContext,
		catalog: [
			{
				ownerUserId,
				sourceId: 'source-1',
				packageId: 'pkg-1',
				publishPendingApproval: false,
				index: buildPackageSkillsIndex({
					packageId: 'pkg-1',
					kodyId,
					publishedCommit: 'serving',
					skills,
				}),
			},
			{
				ownerUserId,
				sourceId: 'source-empty',
				packageId: 'pkg-empty',
				heldCommit: 'held',
				publishPendingApproval: true,
				index: buildPackageSkillsIndex({
					packageId: 'pkg-empty',
					kodyId: '@owner/empty',
					publishedCommit: 'serving',
					skills: [],
				}),
			},
		],
	})
	expect(metrics).toMatchObject({ skillCount: 1, packageCount: 1 })
})
