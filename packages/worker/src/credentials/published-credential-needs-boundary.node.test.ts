import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

const packages = fileURLToPath(new URL('../../../', import.meta.url))
const workerSource = join(packages, 'worker', 'src')
const closure = 'credentials/credential-needs-closure.ts'
const backfill = 'credentials/credential-needs-backfill.ts'
const supplierBackfill =
	'mcp/capabilities/admin/admin-package-credential-supplier-closure-backfill.ts'
const artifacts = 'package-runtime/published-runtime-artifacts.ts'

const allowedSymbols = {
	computeCredentialNeedsClosure: [closure],
	computeNeedsFromPublishedSource: [closure],
	computeCredentialNeedsForPublishOrBackfill: [
		closure,
		backfill,
		'credentials/credential-needs-approval.ts',
		'repo/checks.ts',
		'package-runtime/package-app-profile-publish.ts',
	],
	computePublishedSourceCredentialNeedsForPublish: [
		closure,
		'package-capabilities/self-publish.ts',
	],
	computeAppEntryCredentialNeeds: [
		closure,
		'package-capabilities/compute-package-capability-set.ts',
		'package-previews/prod-grant-needs.ts',
	],
	recomputeCredentialNeedsForEnforcementRetry: [
		closure,
		'credentials/credential-need-enforcement.ts',
	],
	readPublishedCredentialNeeds: [
		artifacts,
		closure,
		backfill,
		// The read-only inventory inspects raw closures without recovering snapshots.
		'mcp/capabilities/admin/admin-package-credential-supplier-inventory.ts',
		supplierBackfill,
	],
	storePublishedCredentialNeeds: [
		closure,
		'package-runtime/package-credential-boundary.test-support.ts',
		'repo/artifact-repo-fork.ts',
		'repo/publish-work.ts',
		'repo/repo-session-do.ts',
		'repo/source-sync.ts',
		'package-transfer/stage-release.ts',
	],
	writePublishedCredentialNeeds: [
		artifacts,
		closure,
		backfill,
		supplierBackfill,
	],
	reconcilePublishedCredentialNeedsKv: [artifacts, backfill, supplierBackfill],
	moveEntitySourcePublishedCommit: [
		'repo/entity-sources.ts',
		'repo/artifact-repo-fork.ts',
		'repo/external-publish.ts',
		'repo/repo-session-do.ts',
		'repo/source-sync.ts',
	],
	buildPublishedCredentialNeedsKvKey: [
		artifacts,
		'app/account-deletion.ts',
		'app/retention.ts',
	],
}

const rawKeyOwners = new Set([
	artifacts,
	'app/account-deletion.ts',
	'account/export.ts',
	'account/user-owned-surfaces.ts',
	'community/snapshot.ts',
])

const skippedDirectories = new Set([
	'node_modules',
	'dist',
	'test-support',
	'e2e',
])

function* sourceFiles(directory: string): Generator<string> {
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		if (entry.name.startsWith('.') || skippedDirectories.has(entry.name))
			continue
		const path = join(directory, entry.name)
		if (entry.isDirectory()) yield* sourceFiles(path)
		else if (
			/\.[cm]?[jt]sx?$/.test(entry.name) &&
			!entry.name.includes('.test.')
		)
			yield path
	}
}

function boundaryViolations(file: string, source: string) {
	const violations: Array<string> = []
	for (const [symbol, allowlist] of Object.entries(allowedSymbols)) {
		if (!allowlist.includes(file) && new RegExp(`\\b${symbol}\\b`).test(source))
			violations.push(`${file}: ${symbol}`)
	}
	if (
		!rawKeyOwners.has(file) &&
		/(?:credential-needs|source-snapshot):v1:/.test(source)
	)
		violations.push(`${file}: raw published artifact key`)
	return violations
}

test('published credential needs use stored closures outside explicit compute paths', () => {
	const violations = [...sourceFiles(packages)].flatMap((path) =>
		boundaryViolations(
			relative(workerSource, path).replaceAll('\\', '/'),
			readFileSync(path, 'utf8'),
		),
	)
	expect(violations).toEqual([])
})

test('the boundary rejects a new compute caller and either raw artifact key', () => {
	const file = 'credentials/synthetic-reader.ts'
	expect(
		boundaryViolations(
			file,
			"import { recomputeCredentialNeedsForEnforcementRetry } from './credential-needs-closure.ts'",
		),
	).toEqual([`${file}: recomputeCredentialNeedsForEnforcementRetry`])
	for (const prefix of ['credential-needs', 'source-snapshot']) {
		expect(
			boundaryViolations(file, `kv.get('${prefix}:v1:source:commit')`),
		).toEqual([`${file}: raw published artifact key`])
	}
	const cutover = 'package-transfer/release-cutover.ts'
	expect(
		boundaryViolations(cutover, 'storePublishedCredentialNeeds({})'),
	).toEqual([`${cutover}: storePublishedCredentialNeeds`])
})

test.each([
	[
		'repo/external-publish.ts',
		'work.storeCredentialNeeds(',
		'moveEntitySourcePublishedCommit(',
	],
	[
		'repo/source-sync.ts',
		'storePublishedCredentialNeeds(',
		'moveEntitySourcePublishedCommit(',
	],
	[
		'repo/repo-session-do.ts',
		'storePublishedCredentialNeeds(',
		"'bootstrap-published-commit'",
	],
	[
		'package-transfer/release-cutover.ts',
		'requireStagedTransferCredentialNeeds(',
		'UPDATE entity_sources',
	],
])(
	'%s guards the pointer advance with stored credential needs',
	(file, prerequisite, pointerUpdate) => {
		const source = readFileSync(join(workerSource, file), 'utf8')
		expect(source.indexOf(prerequisite)).toBeGreaterThan(-1)
		expect(source.indexOf(prerequisite)).toBeLessThan(
			source.indexOf(pointerUpdate),
		)
	},
)

test('each direct artifact fork pointer advance follows closure storage', () => {
	const source = readFileSync(
		join(workerSource, 'repo/artifact-repo-fork.ts'),
		'utf8',
	)
	const beforeMoves = source.split('moveEntitySourcePublishedCommit(')
	expect(beforeMoves).toHaveLength(3)
	for (const beforeMove of beforeMoves.slice(0, -1))
		expect(beforeMove).toContain('await storePublishedCredentialNeeds(')
})
