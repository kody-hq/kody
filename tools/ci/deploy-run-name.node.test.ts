import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const workflow = readFileSync(
	new URL('../../.github/workflows/deploy.yml', import.meta.url),
	'utf8',
)

test('pre-merge human rollback requires a baseline run and typed approval within the label limit', () => {
	const rehearsal = readFileSync(
		new URL(
			'../../.github/workflows/worker-release-rehearsal.yml',
			import.meta.url,
		),
		'utf8',
	)
	const pattern = rehearsal.match(
		/\^release-rehearsal:human-rollback:[^\n]+?\$/,
	)?.[0]
	expect(pattern).toBeDefined()
	const label = new RegExp(pattern!)
	const approved = 'release-rehearsal:human-rollback:47468874687:yes'
	expect(approved.length).toBeLessThanOrEqual(50)
	expect(label.test(approved)).toBe(true)
	expect(label.test('release-rehearsal:human-rollback:47468874687')).toBe(false)
	expect(rehearsal).toContain("jq -er '.validateRunId | strings'")
	expect(
		rehearsal.indexOf("git switch --detach 'FETCH_HEAD^'"),
	).toBeGreaterThan(0)
	expect(rehearsal.indexOf("git switch --detach 'FETCH_HEAD^'")).toBeLessThan(
		rehearsal.indexOf("git rev-parse 'HEAD^{tree}'"),
	)
	expect(rehearsal).toContain(
		'DEPLOY_COMMIT_SHA: ${{ steps.tree.outputs.commit }}',
	)
})

test('manual recovery and rehearsal ignore the ref suffix on the Validate workflow path', () => {
	const rehearsal = readFileSync(
		new URL(
			'../../.github/workflows/worker-release-rehearsal.yml',
			import.meta.url,
		),
		'utf8',
	)
	for (const source of [workflow, rehearsal]) {
		expect(source).toContain(
			'(.path | split("@")[0]) == ".github/workflows/validate.yml"',
		)
	}
})

test('the pre-merge production probe is isolated from the deployment and measurement paths', () => {
	const probe = readFileSync(
		new URL(
			'../../.github/workflows/deploy-package-probe.yml',
			import.meta.url,
		),
		'utf8',
	)
	const premerge = probe.slice(probe.indexOf('  premerge_probe:'))
	expect(probe).toContain(
		"github.event_name != 'pull_request' && github.ref == 'refs/heads/main'",
	)
	expect(probe).toContain('github.event.pull_request.number == 5914')
	expect(probe).toContain(
		'github.event.pull_request.head.repo.full_name == github.repository',
	)
	expect(probe).toMatch(
		/github\.event\.label\.name\s+==\s+'production-package-probe'/,
	)
	expect(probe).toContain(
		'for actor in "$GITHUB_ACTOR" "$GITHUB_TRIGGERING_ACTOR"',
	)
	expect(probe).toContain('.role_name == "maintain" or .role_name == "admin"')
	expect(premerge).toContain('needs: authorize_premerge_probe')
	expect(premerge).toContain('environment: production')
	expect(premerge).toContain('group: deploy-production')
	expect(premerge).toContain('ref: ${{ github.event.pull_request.head.sha }}')
	expect(premerge).toContain('run: node tools/ci/deploy-package-probe.ts\n')
	expect(premerge).not.toMatch(
		/MEASUREMENT_START|--measure|CLOUDFLARE|wrangler/,
	)
})

test('deploy run name and summary show the SHA the run deploys', () => {
	const runName = /^run-name: >-\n((?: {2}.*\n)+)/m.exec(workflow)?.[1] ?? ''
	expect(runName).toContain('github.event.workflow_run.head_sha')
	expect(runName).not.toContain('github.event.workflow_run.head_commit')
	expect(workflow).toMatch(
		/echo "Deploy SHA: \\`\$DEPLOY_SHA\\`"[\s\S]*>> "\$GITHUB_STEP_SUMMARY"/,
	)
})

test('production checks precede installs and worker mutations in the deploy job', () => {
	expect(workflow).not.toMatch(/^ {2}(sha-guard|require-worker-tokens):/m)
	const guard = workflow.indexOf('id: sha_guard')
	const tokens = workflow.indexOf(
		'name: 🔒 Check Worker-scoped Cloudflare tokens',
	)
	const dependencies = workflow.indexOf('name: 📥 Install Dependencies')
	const jobs = workflow.indexOf('name: 🧱 Ensure jobs worker resources')
	const origin = workflow.indexOf('name: 🧱 Ensure production resources')
	expect(guard).toBeGreaterThan(0)
	expect(tokens).toBeGreaterThan(guard)
	expect(dependencies).toBeGreaterThan(tokens)
	expect(jobs).toBeGreaterThan(dependencies)
	expect(origin).toBeGreaterThan(jobs)
})

test('the Validate-triggered deploy verifies the tested tree artifact before worker mutations', () => {
	const artifact = workflow.indexOf('name: Download tested Worker bundle')
	const verify = workflow.indexOf('name: Verify tested Worker bundles')
	expect(workflow).toContain(
		'VALIDATE_RUN_ID: ${{ github.event.workflow_run.id }}',
	)
	expect(workflow).toContain(
		'name: worker-release-${{ steps.tested_bundle.outputs.tree }}',
	)
	expect(artifact).toBeGreaterThan(0)
	expect(verify).toBeGreaterThan(artifact)
	expect(workflow.indexOf('name: ☁️ Deploy highlight worker')).toBeGreaterThan(
		verify,
	)
	expect(workflow).toContain('kody:@kody/github/request')
	expect(workflow).toContain('run.head_sha === sha')
	expect(workflow).toContain(
		'worker-release-bundles.ts deploy .tmp/worker-release',
	)
	expect(workflow).not.toMatch(/^ {8}id: deploy_(platform|runtime)$/m)
})

test('the exact candidate tree must pass its isolated probes before production changes', () => {
	const verify = workflow.indexOf('name: Verify tested Worker bundles')
	const candidate = workflow.indexOf('id: candidate_probe')
	const production = workflow.indexOf('name: ☁️ Deploy highlight worker')
	expect(candidate).toBeGreaterThan(verify)
	expect(production).toBeGreaterThan(candidate)
	const gate = workflow.slice(candidate, production)
	expect(gate).toContain('CLOUDFLARE_ENV: preview')
	expect(gate).toContain(
		'CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}',
	)
	expect(workflow).not.toContain('DEPLOY_CANDIDATE_')
	expect(workflow).toContain(
		'CANDIDATE_PROBE_TREE: ${{ steps.candidate_probe.outputs.tree }}',
	)
})

test('a matching live bundle still has to pass Worker health checks', () => {
	for (const [name, worker] of [
		['Healthcheck (production)', 'origin'],
		['Healthcheck platform worker (production)', 'platform'],
		['Healthcheck runtime worker (production)', 'runtime'],
		['Multi-region healthcheck (production)', 'origin'],
	] as const) {
		const step = workflow
			.split('\n      - name:')
			.find((step) => step.includes(name))
		expect(step).toContain("if: steps.deploy.outcome == 'success'")
		expect(step).toContain(`steps.deploy.outputs.${worker}_commit`)
	}
})

test('production follow-up work requires the successful release verdict', () => {
	const release = workflow.indexOf('id: deploy\n')
	const verdict = workflow.indexOf('id: release_verdict')
	const assets = workflow.indexOf(
		'name: Save deployed production client assets',
	)
	const maps = workflow.indexOf('name: 📤 Upload Worker source maps to Sentry')
	const reindex = workflow.indexOf('name: 🧭 Reindex capability vectors')
	expect(release).toBeGreaterThan(workflow.indexOf('id: candidate_probe'))
	expect(verdict).toBeGreaterThan(
		workflow.indexOf('name: 🌍 Multi-region healthcheck'),
	)
	expect(verdict).toBeGreaterThan(release)
	expect(workflow.slice(verdict, assets)).toMatch(
		/success\(\) && steps\.candidate_probe\.outcome == 'success' &&\s+steps\.deploy\.outcome == 'success'/,
	)
	for (const index of [assets, maps, reindex]) {
		expect(index).toBeGreaterThan(verdict)
		expect(workflow.slice(index).split('\n      - name:')[0]).toContain(
			"steps.release_verdict.outcome == 'success'",
		)
	}
	expect(
		workflow.slice(
			workflow.indexOf('  reindex-vectors-for-new-metadata-indexes:'),
		),
	).toContain("needs.deploy.outputs.release_verdict == 'success'")
})
