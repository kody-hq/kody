import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { sealRecentCompleteDayCount } from '../packages/backup-control-plane/seal-full-backup.ts'
import { nodeBuiltinModuleNames } from '../packages/cli/src/local-bundle.ts'
import { hostedSkillName } from '../packages/cli/src/skill.ts'
import { agentSkills } from '../packages/worker/src/app/agent-discovery.ts'
import { drExportCatchUpLookbackDays } from '../packages/worker/src/dr/exporter-schedule.ts'
import { inboundMcpConnectionLastUsedMinIntervalMs as userMeterInterval } from '../packages/worker/src/entitlements/user-meter-do.ts'
import { inboundMcpConnectionLastUsedMinIntervalMs as clientInterval } from '../packages/worker/src/inbound-mcp-connection-last-used.ts'
import { maxChars } from '../packages/worker/src/mcp/tools/search-constants.ts'
import { nodeBuiltinPackageNames } from '../packages/worker/src/package-runtime/bare-package-import-declarations.ts'
import { vectorIndexSplitCount } from '../packages/worker/src/vectorize/vector-index-resolver.ts'
import { splitVectorIndexCount } from './ci/vectorize-split-config.ts'
import { executionContextE2eRunners } from './execution-context-e2e/accounts.ts'
import { maxGuideSectionChars } from './oxlint/guide-section-budget.js'
import { resolveRehearsalWorkerName } from './preview-rehearsal/d1-rehearsal.ts'

const repoRoot = path.resolve(import.meta.dirname, '..')
const read = (file: string) => readFileSync(path.join(repoRoot, file), 'utf8')

test('CLI local bundles and hosted publish treat the same node builtins as external', () => {
	expect([...nodeBuiltinModuleNames].sort()).toEqual(
		[...nodeBuiltinPackageNames].sort(),
	)
})

test('the CLI installs a skill that agent discovery serves', () => {
	expect(agentSkills.map((skill) => skill.name)).toContain(hostedSkillName)
})

test('the user meter debounces inbound MCP last-used stamps on the client cadence', () => {
	expect(userMeterInterval).toBe(clientInterval)
})

test('the hourly seal scan still covers the oldest DR catch-up day after midnight', () => {
	expect(sealRecentCompleteDayCount).toBeGreaterThanOrEqual(
		drExportCatchUpLookbackDays + 2,
	)
})

test('CI provisions as many split vector indexes as the worker resolves', () => {
	expect(splitVectorIndexCount).toBe(vectorIndexSplitCount)
})

test('the guide-section lint budget is the guide search budget', () => {
	expect(maxGuideSectionChars).toBe(maxChars)
})

test('the execution context e2e workflow matrix runs every seeded runner', () => {
	const matrix = /^\s+runner: \[(.+)\]$/m.exec(
		read('.github/workflows/execution-context-e2e.yml'),
	)?.[1]
	expect(matrix?.split(',').map((runner) => runner.trim())).toEqual([
		...executionContextE2eRunners,
	])
})

test('the preview rehearsal workflow resolves preview names like resolveRehearsalWorkerName', () => {
	const workflow = read('.github/workflows/preview-rehearsal.yml')
	const shellFunction =
		/^( +)resolve_rehearsal_preview_name\(\) \{\n[\s\S]*?^\1\}$/m.exec(
			workflow,
		)?.[0]
	expect(shellFunction).toBeDefined()
	const inputs = [
		'kody-branch-cig-0110',
		'  CIG-0110 ',
		'kody-pr-42',
		'a-very-long-branch-slug-that-runs-over-thirty-two-characters',
		'Not A Slug!',
	]
	for (const input of inputs) {
		const shell = spawnSync(
			'bash',
			[
				'-c',
				`${shellFunction}\nresolve_rehearsal_preview_name "$1"`,
				'_',
				input,
			],
			{ encoding: 'utf8' },
		)
		let expected: string | null
		try {
			expected = resolveRehearsalWorkerName(input)
		} catch {
			expected = null
		}
		expect(shell.status === 0 ? shell.stdout.trim() : null, input).toBe(
			expected,
		)
	}
})
