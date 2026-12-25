import { expect, test } from 'vitest'
import {
	formatAuditMarkdown,
	isDependencyManifestPath,
	parseAuditFindings,
	partitionNewAuditFindings,
	resolveAuditMode,
} from './audit-gate.ts'

test('dependency manifests anywhere in the workspace switch the audit to enforce', () => {
	expect(isDependencyManifestPath('package.json')).toBe(true)
	expect(isDependencyManifestPath('pnpm-lock.yaml')).toBe(true)
	expect(isDependencyManifestPath('pnpm-workspace.yaml')).toBe(true)
	expect(isDependencyManifestPath('package-lock.json')).toBe(false)
	expect(isDependencyManifestPath('packages/worker/package.json')).toBe(true)
	expect(isDependencyManifestPath('docs/package.json.md')).toBe(false)
	expect(isDependencyManifestPath('tools/ci/audit-gate.ts')).toBe(false)
	expect(
		isDependencyManifestPath(
			'packages/cli/test/fixtures/sample-package/package.json',
		),
	).toBe(false)
	expect(
		isDependencyManifestPath('packages/worker/src/foo/test/package.json'),
	).toBe(false)

	expect(
		resolveAuditMode({
			requested: undefined,
			changedPaths: ['packages/cli/package.json', 'README.md'],
		}),
	).toBe('enforce')
	expect(
		resolveAuditMode({
			requested: undefined,
			changedPaths: [
				'packages/cli/test/fixtures/sample-package/package.json',
				'README.md',
			],
		}),
	).toBe('report')
	expect(
		resolveAuditMode({ requested: 'auto', changedPaths: ['README.md'] }),
	).toBe('report')
	expect(resolveAuditMode({ requested: undefined, changedPaths: [] })).toBe(
		'report',
	)
	// An unlistable diff fails closed.
	expect(resolveAuditMode({ requested: undefined, changedPaths: null })).toBe(
		'enforce',
	)
	expect(
		resolveAuditMode({ requested: 'report', changedPaths: ['package.json'] }),
	).toBe('report')
	expect(resolveAuditMode({ requested: 'enforce', changedPaths: [] })).toBe(
		'enforce',
	)
})

type Advisory = {
	module_name: string
	severity: string
	title: string
	url: string
	patched_versions?: string
	paths?: Array<string>
}

function report(advisories: Array<Advisory>) {
	return {
		advisories: Object.fromEntries(
			advisories.map((advisory, index) => [
				String(index + 1),
				{
					id: index + 1,
					module_name: advisory.module_name,
					severity: advisory.severity,
					title: advisory.title,
					url: advisory.url,
					patched_versions: advisory.patched_versions ?? '>=99.0.0',
					findings: [
						{
							version: '1.0.0',
							paths: advisory.paths ?? [
								`packages__worker>${advisory.module_name}`,
							],
						},
					],
				},
			]),
		),
		metadata: {},
	}
}

function advisory(
	module_name: string,
	severity: string,
	id: string,
	extra: Partial<Advisory> = {},
): Advisory {
	return {
		module_name,
		severity,
		title: `${module_name} ${id}`,
		url: `https://github.com/advisories/${id}`,
		...extra,
	}
}

test('audit findings keep moderate-or-worse packages with their advisories', () => {
	const findings = parseAuditFindings(
		report([
			advisory('@modelcontextprotocol/server', 'high', 'GHSA-rvq5-wwqv-78pq', {
				title: 'Server bearer authentication accepted other tokens',
				patched_versions: '<0.0.0',
				paths: ['packages__worker>agents>@modelcontextprotocol/server'],
			}),
			advisory('hono', 'moderate', 'GHSA-5r4p-p66f-jhc7', {
				paths: [
					'packages__worker>@modelcontextprotocol/sdk>hono',
					'packages__worker>hono',
				],
			}),
			advisory('tiny-low', 'low', 'GHSA-low'),
		]),
	)

	expect(findings.map((finding) => [finding.name, finding.severity])).toEqual([
		['@modelcontextprotocol/server', 'high'],
		['hono', 'moderate'],
	])
	expect(findings[0]?.viaPackages).toEqual(['agents'])
	expect(findings[0]?.fixAvailable).toBe(false)
	// A workspace importer (`packages__worker`) is not a dependent package.
	expect(findings[1]?.viaPackages).toEqual(['@modelcontextprotocol/sdk'])
	expect(formatAuditMarkdown(findings)).toContain(
		'- `@modelcontextprotocol/server` (high) (no automatic fix): [Server bearer authentication accepted other tokens](https://github.com/advisories/GHSA-rvq5-wwqv-78pq)',
	)
	expect(formatAuditMarkdown([])).toBe(
		'No moderate, high, or critical production advisories.\n',
	)
})

test('a pnpm audit error report is not mistaken for a clean audit', () => {
	expect(() =>
		parseAuditFindings({ error: { code: 'ENOTFOUND', summary: 'registry' } }),
	).toThrow(/pnpm audit failed/)
	expect(() => parseAuditFindings(null)).toThrow(/no JSON report/)
	expect(() => parseAuditFindings({})).toThrow(/no advisories map/)
})

test('partitionNewAuditFindings separates pre-existing advisories from newly introduced or worsened ones', () => {
	const base = parseAuditFindings(
		report([
			advisory('semver', 'moderate', 'GHSA-1111'),
			advisory('hono', 'moderate', 'GHSA-2222'),
		]),
	)
	const head = parseAuditFindings(
		report([
			// Same advisory already on base -> pre-existing
			advisory('semver', 'moderate', 'GHSA-1111'),
			// Severity worsened on an existing package -> introduced
			advisory('hono', 'high', 'GHSA-2222'),
			// Brand new vulnerable package -> introduced
			advisory('new-vuln', 'moderate', 'GHSA-3333'),
		]),
	)
	const result = partitionNewAuditFindings(head, base)
	expect(result.preexisting.map((f) => f.name)).toEqual(['semver'])
	expect(result.introduced.map((f) => f.name)).toEqual(['hono', 'new-vuln'])

	// A new advisory on an already-listed package also counts as introduced.
	const headWithExtraAdvisory = parseAuditFindings(
		report([
			advisory('semver', 'moderate', 'GHSA-1111'),
			advisory('semver', 'moderate', 'GHSA-4444'),
		]),
	)
	expect(
		partitionNewAuditFindings(headWithExtraAdvisory, base).introduced.map(
			(f) => f.name,
		),
	).toEqual(['semver'])

	// Losing a dependent on a partial fix stays pre-existing, while a new
	// dependent pulling in the same advisory counts as introduced.
	const viaBase = parseAuditFindings(
		report([
			advisory('vuln', 'high', 'GHSA-5555', {
				paths: ['.>dep-a>vuln', '.>dep-b>vuln'],
			}),
		]),
	)
	const viaShrunk = parseAuditFindings(
		report([
			advisory('vuln', 'high', 'GHSA-5555', { paths: ['.>dep-b>vuln'] }),
		]),
	)
	expect(partitionNewAuditFindings(viaShrunk, viaBase).introduced).toEqual([])
	expect(
		partitionNewAuditFindings(viaShrunk, viaBase).preexisting.map(
			(f) => f.name,
		),
	).toEqual(['vuln'])
	const viaExpanded = parseAuditFindings(
		report([
			advisory('vuln', 'high', 'GHSA-5555', {
				paths: ['.>dep-b>vuln', '.>dep-c>vuln'],
			}),
		]),
	)
	expect(
		partitionNewAuditFindings(viaExpanded, viaBase).introduced.map(
			(f) => f.name,
		),
	).toEqual(['vuln'])

	// Gaining only a low-severity advisory on an already-high package stays
	// pre-existing; gaining a moderate advisory blocks.
	const highBase = parseAuditFindings(
		report([advisory('existing-high', 'high', 'GHSA-high-1')]),
	)
	const highPlusLow = parseAuditFindings(
		report([
			advisory('existing-high', 'high', 'GHSA-high-1'),
			advisory('existing-high', 'low', 'GHSA-low-1'),
		]),
	)
	expect(partitionNewAuditFindings(highPlusLow, highBase).introduced).toEqual(
		[],
	)
	const highPlusModerate = parseAuditFindings(
		report([
			advisory('existing-high', 'high', 'GHSA-high-1'),
			advisory('existing-high', 'moderate', 'GHSA-mod-1'),
		]),
	)
	expect(
		partitionNewAuditFindings(highPlusModerate, highBase).introduced.map(
			(f) => f.name,
		),
	).toEqual(['existing-high'])
})
