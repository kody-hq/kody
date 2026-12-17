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
	expect(isDependencyManifestPath('package-lock.json')).toBe(true)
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

test('audit findings keep moderate-or-worse entries with their advisories', () => {
	const findings = parseAuditFindings({
		auditReportVersion: 2,
		vulnerabilities: {
			agents: {
				name: 'agents',
				severity: 'high',
				via: ['@modelcontextprotocol/server'],
				fixAvailable: {
					name: 'agents',
					version: '0.29.0',
					isSemVerMajor: true,
				},
			},
			'@modelcontextprotocol/server': {
				name: '@modelcontextprotocol/server',
				severity: 'high',
				via: [
					{
						title: 'Server bearer authentication accepted other tokens',
						url: 'https://github.com/advisories/GHSA-rvq5-wwqv-78pq',
						severity: 'high',
					},
				],
				fixAvailable: false,
			},
			hono: {
				name: 'hono',
				severity: 'moderate',
				via: [
					{
						title: 'serveStatic decodes the request path twice',
						url: 'https://github.com/advisories/GHSA-5r4p-p66f-jhc7',
						severity: 'moderate',
					},
				],
				fixAvailable: true,
			},
			'tiny-low': { name: 'tiny-low', severity: 'low', via: [] },
		},
	})

	expect(findings.map((finding) => [finding.name, finding.severity])).toEqual([
		['@modelcontextprotocol/server', 'high'],
		['agents', 'high'],
		['hono', 'moderate'],
	])
	expect(findings[1]?.advisories).toEqual([
		{ title: 'depends on vulnerable @modelcontextprotocol/server', url: '' },
	])
	expect(formatAuditMarkdown(findings)).toContain(
		'- `@modelcontextprotocol/server` (high) (no automatic fix): [Server bearer authentication accepted other tokens](https://github.com/advisories/GHSA-rvq5-wwqv-78pq)',
	)
	expect(formatAuditMarkdown([])).toBe(
		'No moderate, high, or critical production advisories.\n',
	)
})

test('an npm audit error report is not mistaken for a clean audit', () => {
	expect(() =>
		parseAuditFindings({ error: { code: 'ENOTFOUND', summary: 'registry' } }),
	).toThrow(/npm audit failed/)
	expect(() => parseAuditFindings(null)).toThrow(/no JSON report/)
})

test('partitionNewAuditFindings separates pre-existing advisories from newly introduced or worsened ones', () => {
	const base = parseAuditFindings({
		auditReportVersion: 2,
		vulnerabilities: {
			semver: {
				name: 'semver',
				severity: 'moderate',
				via: [
					{
						title: 'ReDoS in semver',
						url: 'https://github.com/advisories/GHSA-1111',
					},
				],
				fixAvailable: false,
			},
			hono: {
				name: 'hono',
				severity: 'moderate',
				via: [
					{
						title: 'Old hono issue',
						url: 'https://github.com/advisories/GHSA-2222',
					},
				],
				fixAvailable: true,
			},
		},
	})
	const head = parseAuditFindings({
		auditReportVersion: 2,
		vulnerabilities: {
			// Same advisory already on base -> pre-existing
			semver: {
				name: 'semver',
				severity: 'moderate',
				via: [
					{
						title: 'ReDoS in semver',
						url: 'https://github.com/advisories/GHSA-1111',
					},
				],
				fixAvailable: false,
			},
			// Severity worsened on an existing package -> introduced
			hono: {
				name: 'hono',
				severity: 'high',
				via: [
					{
						title: 'Old hono issue',
						url: 'https://github.com/advisories/GHSA-2222',
					},
				],
				fixAvailable: true,
			},
			// Brand new vulnerable package -> introduced
			'new-vuln': {
				name: 'new-vuln',
				severity: 'moderate',
				via: [
					{
						title: 'New issue',
						url: 'https://github.com/advisories/GHSA-3333',
					},
				],
				fixAvailable: true,
			},
		},
	})

	const result = partitionNewAuditFindings(head, base)
	expect(result.preexisting.map((f) => f.name)).toEqual(['semver'])
	expect(result.introduced.map((f) => f.name)).toEqual(['hono', 'new-vuln'])

	// Adding a new advisory to an already-listed package also counts as introduced
	const headWithExtraAdvisory = parseAuditFindings({
		auditReportVersion: 2,
		vulnerabilities: {
			semver: {
				name: 'semver',
				severity: 'moderate',
				via: [
					{
						title: 'ReDoS in semver',
						url: 'https://github.com/advisories/GHSA-1111',
					},
					{
						title: 'Second semver advisory',
						url: 'https://github.com/advisories/GHSA-4444',
					},
				],
				fixAvailable: false,
			},
		},
	})
	expect(
		partitionNewAuditFindings(headWithExtraAdvisory, base).introduced.map(
			(f) => f.name,
		),
	).toEqual(['semver'])

	// Shrinking a transitive `via` chain on a partial fix stays pre-existing,
	// while adding a new vulnerable `via` package counts as introduced.
	const viaBase = parseAuditFindings({
		auditReportVersion: 2,
		vulnerabilities: {
			'parent-pkg': {
				name: 'parent-pkg',
				severity: 'high',
				via: ['dep-a', 'dep-b'],
				fixAvailable: false,
			},
		},
	})
	const viaShrunk = parseAuditFindings({
		auditReportVersion: 2,
		vulnerabilities: {
			'parent-pkg': {
				name: 'parent-pkg',
				severity: 'high',
				via: ['dep-b'],
				fixAvailable: false,
			},
		},
	})
	expect(partitionNewAuditFindings(viaShrunk, viaBase).introduced).toEqual([])
	expect(
		partitionNewAuditFindings(viaShrunk, viaBase).preexisting.map(
			(f) => f.name,
		),
	).toEqual(['parent-pkg'])

	const viaExpanded = parseAuditFindings({
		auditReportVersion: 2,
		vulnerabilities: {
			'parent-pkg': {
				name: 'parent-pkg',
				severity: 'high',
				via: ['dep-b', 'dep-c'],
				fixAvailable: false,
			},
		},
	})
	expect(
		partitionNewAuditFindings(viaExpanded, viaBase).introduced.map(
			(f) => f.name,
		),
	).toEqual(['parent-pkg'])

	// Gaining only a low-severity advisory or low-severity `via` dependency on an
	// already-high package stays pre-existing; gaining a moderate advisory blocks.
	const highBase = parseAuditFindings({
		auditReportVersion: 2,
		vulnerabilities: {
			'existing-high': {
				name: 'existing-high',
				severity: 'high',
				via: [
					{
						title: 'Existing high advisory',
						url: 'https://github.com/advisories/GHSA-high-1',
						severity: 'high',
					},
				],
				fixAvailable: false,
			},
		},
	})
	const highPlusLow = parseAuditFindings({
		auditReportVersion: 2,
		vulnerabilities: {
			'existing-high': {
				name: 'existing-high',
				severity: 'high',
				via: [
					{
						title: 'Existing high advisory',
						url: 'https://github.com/advisories/GHSA-high-1',
						severity: 'high',
					},
					{
						title: 'New low advisory',
						url: 'https://github.com/advisories/GHSA-low-1',
						severity: 'low',
					},
					'low-dep',
				],
				fixAvailable: false,
			},
			'low-dep': {
				name: 'low-dep',
				severity: 'low',
				via: [],
				fixAvailable: false,
			},
		},
	})
	expect(partitionNewAuditFindings(highPlusLow, highBase).introduced).toEqual(
		[],
	)
	expect(
		partitionNewAuditFindings(highPlusLow, highBase).preexisting.map(
			(f) => f.name,
		),
	).toEqual(['existing-high'])

	const highPlusModerate = parseAuditFindings({
		auditReportVersion: 2,
		vulnerabilities: {
			'existing-high': {
				name: 'existing-high',
				severity: 'high',
				via: [
					{
						title: 'Existing high advisory',
						url: 'https://github.com/advisories/GHSA-high-1',
						severity: 'high',
					},
					{
						title: 'New moderate advisory',
						url: 'https://github.com/advisories/GHSA-mod-1',
						severity: 'moderate',
					},
				],
				fixAvailable: false,
			},
		},
	})
	expect(
		partitionNewAuditFindings(highPlusModerate, highBase).introduced.map(
			(f) => f.name,
		),
	).toEqual(['existing-high'])
})
