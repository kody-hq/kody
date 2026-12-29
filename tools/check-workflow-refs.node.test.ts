import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { parse } from 'yaml'
import { checkWorkflowSource } from './check-workflow-refs.ts'

test('checks shared conditions and steps in the job using them', () => {
	const workflow = `
jobs:
  plan:
    steps:
      - run: true
  first:
    needs: [plan]
    if: &enabled needs.plan.outputs.run == 'true'
    steps: &checks
      - id: build
        run: pnpm run build
      - if: steps.build.outcome == 'success'
        run: echo 'ok'
  retry:
    needs: first
    if: *enabled
    steps: *checks
`
	expect(checkWorkflowSource('check.yml', workflow)).toEqual([
		expect.objectContaining({
			line: 8,
			message: expect.stringMatching(/needs\.plan.*retry/),
		}),
	])
	expect(
		checkWorkflowSource(
			'check.yml',
			workflow.replace('needs: first', 'needs: [first, plan]'),
		),
	).toEqual([])
})

test('catches missing jobs and misspelled steps even after a literal hash', () => {
	const issues = checkWorkflowSource(
		'check.yml',
		`
jobs:
  deploy:
    needs: [missing]
    steps:
      - run: |
          echo "# Release \${{ steps.buid.outputs.sha }}"
      - if: steps.build.outcome == 'success'
        run: pnpm run deploy
`,
	)
	expect(issues.map((issue) => issue.message)).toEqual([
		expect.stringContaining('needs: missing'),
		expect.stringContaining('buid'),
		expect.stringContaining('build'),
	])
})

test.each([
	'steps: [',
	'steps: *unknown',
	'steps: []\n    steps: []',
	'steps: bad',
	'steps: [null]',
	'null',
])('rejects invalid workflow YAML %s', (body) => {
	const errors = checkWorkflowSource(
		'check.yml',
		`jobs:\n  check:\n    ${body}\n`,
	)
	expect(errors.length).toBeGreaterThan(0)
})

const pnpmSetupActions = [
	'pnpm/action-setup',
	'./.github/actions/pnpm-install',
	'./.github/actions/setup-validate',
	'./.github/actions/host-commands',
	'./.github/actions/cli-windows',
]

test('every workflow job that runs pnpm sets up pnpm first', () => {
	const workflowsDir = path.resolve(import.meta.dirname, '../.github/workflows')
	const missing: Array<string> = []
	for (const file of readdirSync(workflowsDir).filter((name) =>
		name.endsWith('.yml'),
	)) {
		const doc = parse(readFileSync(path.join(workflowsDir, file), 'utf8')) as {
			jobs?: Record<
				string,
				{ steps?: Array<{ name?: string; uses?: string; run?: string }> }
			>
		}
		for (const [jobName, job] of Object.entries(doc.jobs ?? {})) {
			let hasPnpmSetup = false
			for (const step of job.steps ?? []) {
				const uses = step.uses ?? ''
				if (pnpmSetupActions.some((action) => uses.includes(action))) {
					hasPnpmSetup = true
				}
				const executableRun = (step.run ?? '')
					.split('\n')
					.filter((line) => !line.trimStart().startsWith('#'))
					.join('\n')
				if (/\bpnpm\b/.test(executableRun) && !hasPnpmSetup) {
					missing.push(`${file} -> ${jobName} -> ${step.name ?? '(unnamed)'}`)
				}
			}
		}
	}
	expect(missing).toEqual([])
})
