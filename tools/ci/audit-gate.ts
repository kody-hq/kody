import { spawnSync } from 'node:child_process'
import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isExecutedDirectly, resolvePnpmCommand } from '../node-runtime.ts'

/**
 * Production dependency audit (`pnpm run audit:prod`).
 *
 * Runs `pnpm audit --prod --json` and decides whether moderate, high, or
 * critical findings fail:
 * - `enforce`: findings fail (exit 1). Used when the change touches a
 *   dependency manifest (`package.json`, `pnpm-lock.yaml`, or
 *   `pnpm-workspace.yaml` outside test/fixture trees), so a dependency PR
 *   cannot add or worsen a known advisory. In `auto` mode, findings that
 *   already exist at the same or higher severity on the merge-base are
 *   reported as warnings instead of blocking unrelated lockfile PRs or
 *   partial audit-bump PRs; explicit `--mode=enforce` / `AUDIT_MODE=enforce`
 *   (or an unreadable base) fails closed on every finding.
 * - `report`: findings print as GitHub `::warning` annotations and exit 0.
 *   Used on `main` pushes and on changes that leave dependencies alone, so a
 *   newly published advisory does not fail unrelated work. The scheduled
 *   `🔐 Audit bump` workflow opens the fix PR instead.
 *
 * `AUDIT_MODE=enforce|report` (or `--mode=`) forces a mode. Otherwise
 * (`auto`) the changed paths come from `git diff --name-only <merge-base>`
 * against `AUDIT_BASE` (CI passes the PR base SHA) or `origin/main`, working
 * tree included. When that diff cannot be listed the gate enforces.
 */

type AuditSeverity = 'info' | 'low' | 'moderate' | 'high' | 'critical'
type AuditMode = 'enforce' | 'report'

type AuditAdvisory = {
	title: string
	url: string
	severity?: AuditSeverity
}

type AuditFinding = {
	name: string
	severity: AuditSeverity
	advisories: Array<AuditAdvisory>
	viaPackages: Array<string>
	fixAvailable: boolean
}

const severityRank: Record<AuditSeverity, number> = {
	info: 0,
	low: 1,
	moderate: 2,
	high: 3,
	critical: 4,
}

const dependencyManifestNames = new Set([
	'package.json',
	'pnpm-lock.yaml',
	'pnpm-workspace.yaml',
])

export function isDependencyManifestPath(filePath: string) {
	const normalized = filePath.trim().replaceAll('\\', '/')
	const name = normalized.split('/').at(-1) ?? ''
	if (!dependencyManifestNames.has(name)) return false
	// Test / fixture package.json files are authored samples, not the
	// production dependency graph that audit:prod guards.
	if (/(^|\/)(tests?|fixtures)\//.test(normalized)) return false
	return true
}

export function resolveAuditMode({
	requested,
	changedPaths,
}: {
	requested: string | undefined
	changedPaths: Array<string> | null
}): AuditMode {
	if (requested === 'enforce' || requested === 'report') return requested
	if (changedPaths === null) return 'enforce'
	return changedPaths.some(isDependencyManifestPath) ? 'enforce' : 'report'
}

function isSeverity(value: unknown): value is AuditSeverity {
	return typeof value === 'string' && value in severityRank
}

/**
 * Moderate-or-worse findings from a `pnpm audit --json` report, one per
 * vulnerable package. `viaPackages` lists the packages that depend on it
 * directly (the parent of the vulnerable package on each install path), so a
 * change that pulls the same advisory in through a new dependent still counts
 * as introduced.
 */
export function parseAuditFindings(report: unknown): Array<AuditFinding> {
	if (!report || typeof report !== 'object') {
		throw new Error('pnpm audit returned no JSON report')
	}
	const record = report as Record<string, unknown>
	if (record.error) {
		throw new Error(`pnpm audit failed: ${JSON.stringify(record.error)}`)
	}
	const advisories = record.advisories
	if (!advisories || typeof advisories !== 'object') {
		throw new Error('pnpm audit report has no advisories map')
	}
	const byName = new Map<
		string,
		{
			severity: AuditSeverity
			advisories: Array<AuditAdvisory>
			viaPackages: Set<string>
			fixAvailable: boolean
		}
	>()
	for (const raw of Object.values(advisories)) {
		const advisory = raw as {
			module_name?: unknown
			severity?: unknown
			title?: unknown
			url?: unknown
			patched_versions?: unknown
			findings?: Array<{ paths?: Array<unknown> }>
		}
		if (typeof advisory.module_name !== 'string') continue
		if (!isSeverity(advisory.severity)) continue
		if (severityRank[advisory.severity] < severityRank.moderate) continue
		const entry = byName.get(advisory.module_name) ?? {
			severity: advisory.severity,
			advisories: [],
			viaPackages: new Set<string>(),
			fixAvailable: true,
		}
		if (severityRank[advisory.severity] > severityRank[entry.severity]) {
			entry.severity = advisory.severity
		}
		entry.advisories.push({
			title:
				typeof advisory.title === 'string'
					? advisory.title
					: advisory.module_name,
			url: typeof advisory.url === 'string' ? advisory.url : '',
			severity: advisory.severity,
		})
		// The registry reports `<0.0.0` when no release fixes the advisory.
		if (advisory.patched_versions === '<0.0.0') entry.fixAvailable = false
		for (const finding of advisory.findings ?? []) {
			for (const installPath of finding.paths ?? []) {
				if (typeof installPath !== 'string') continue
				const parent = installPath.split('>').at(-2)
				if (parent && !parent.startsWith('.') && !parent.includes('__')) {
					entry.viaPackages.add(parent)
				}
			}
		}
		byName.set(advisory.module_name, entry)
	}
	return [...byName]
		.map(([name, entry]) => ({
			name,
			severity: entry.severity,
			advisories: entry.advisories,
			viaPackages: [...entry.viaPackages].toSorted(),
			fixAvailable: entry.fixAvailable,
		}))
		.sort(
			(a, b) =>
				severityRank[b.severity] - severityRank[a.severity] ||
				a.name.localeCompare(b.name),
		)
}

function describeFinding(finding: AuditFinding) {
	const advisories = finding.advisories
		.map((advisory) =>
			advisory.url ? `${advisory.title} (${advisory.url})` : advisory.title,
		)
		.join('; ')
	return `${finding.name} [${finding.severity}]: ${advisories}`
}

function escapeAnnotation(value: string) {
	return value
		.replaceAll('%', '%25')
		.replaceAll('\r', '%0D')
		.replaceAll('\n', '%0A')
}

export function formatAuditMarkdown(findings: Array<AuditFinding>) {
	if (findings.length === 0) {
		return 'No moderate, high, or critical production advisories.\n'
	}
	const lines = findings.map((finding) => {
		const advisories = finding.advisories
			.map((advisory) =>
				advisory.url ? `[${advisory.title}](${advisory.url})` : advisory.title,
			)
			.join('; ')
		const fix = finding.fixAvailable ? '' : ' (no automatic fix)'
		return `- \`${finding.name}\` (${finding.severity})${fix}: ${advisories}`
	})
	return `${lines.join('\n')}\n`
}

function advisoryKey(advisory: { title: string; url: string }) {
	return advisory.url || advisory.title
}

function directAdvisoryKeys(finding: AuditFinding): Array<string> {
	return finding.advisories
		.filter((advisory) => {
			if (
				advisory.severity !== undefined &&
				severityRank[advisory.severity] < severityRank.moderate
			) {
				return false
			}
			return true
		})
		.map(advisoryKey)
}

/**
 * Split HEAD findings into those newly introduced (or worsened in severity /
 * advisories) relative to `baseFindings`, and those already present on base.
 */
export function partitionNewAuditFindings(
	headFindings: Array<AuditFinding>,
	baseFindings: Array<AuditFinding>,
): {
	introduced: Array<AuditFinding>
	preexisting: Array<AuditFinding>
} {
	const baseByName = new Map(
		baseFindings.map((finding) => [finding.name, finding]),
	)
	const introduced: Array<AuditFinding> = []
	const preexisting: Array<AuditFinding> = []
	for (const finding of headFindings) {
		const baseline = baseByName.get(finding.name)
		if (!baseline) {
			introduced.push(finding)
			continue
		}
		if (severityRank[finding.severity] > severityRank[baseline.severity]) {
			introduced.push(finding)
			continue
		}
		const baseAdvisories = new Set(directAdvisoryKeys(baseline))
		const hasNewAdvisory = directAdvisoryKeys(finding).some(
			(key) => !baseAdvisories.has(key),
		)
		if (hasNewAdvisory) {
			introduced.push(finding)
			continue
		}
		const baseVia = new Set(baseline.viaPackages)
		const hasNewVia = finding.viaPackages.some((pkg) => !baseVia.has(pkg))
		if (hasNewVia) {
			introduced.push(finding)
			continue
		}
		preexisting.push(finding)
	}
	return { introduced, preexisting }
}

function resolveMergeBase(base: string): string | null {
	const mergeBase = spawnSync('git', ['merge-base', base, 'HEAD'], {
		encoding: 'utf8',
	})
	if (mergeBase.status !== 0) return null
	const sha = mergeBase.stdout.trim()
	return sha.length > 0 ? sha : null
}

function changedPathsSinceMergeBase(mergeBase: string): Array<string> | null {
	const diff = spawnSync('git', ['diff', '--name-only', mergeBase], {
		encoding: 'utf8',
	})
	if (diff.status !== 0) return null
	return diff.stdout
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.length > 0)
}

function runPnpmAudit(options: { cwd?: string }) {
	// pnpm audits pnpm-lock.yaml; it needs no node_modules.
	const args = [
		'audit',
		'--prod',
		'--json',
		'--config.fetch-timeout=60000',
		'--config.fetch-retries=1',
	]
	return spawnSync(resolvePnpmCommand(), args, {
		cwd: options.cwd,
		shell: process.platform === 'win32',
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
	})
}

function auditCommit(commit: string): Array<AuditFinding> | null {
	const tree = spawnSync('git', ['ls-tree', '-r', '--name-only', commit], {
		encoding: 'utf8',
		maxBuffer: 32 * 1024 * 1024,
	})
	if (tree.status !== 0) return null
	const manifests = tree.stdout
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && isDependencyManifestPath(line))
	// A base from before the pnpm migration has no pnpm lockfile to audit.
	if (
		!manifests.includes('package.json') ||
		!manifests.includes('pnpm-lock.yaml') ||
		!manifests.includes('pnpm-workspace.yaml')
	) {
		return null
	}
	const dir = mkdtempSync(join(tmpdir(), 'audit-gate-base-'))
	try {
		for (const manifest of manifests) {
			const show = spawnSync('git', ['show', `${commit}:${manifest}`], {
				maxBuffer: 64 * 1024 * 1024,
			})
			if (show.status !== 0) return null
			const target = join(dir, manifest)
			mkdirSync(dirname(target), { recursive: true })
			writeFileSync(target, show.stdout)
		}
		const audit = runPnpmAudit({ cwd: dir })
		return parseAuditFindings(JSON.parse(audit.stdout || 'null'))
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		console.warn(
			`audit:prod (enforce): baseline audit of ${commit.slice(0, 12)} failed (${message}); enforcing all findings.`,
		)
		return null
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

function readFlag(argv: Array<string>, name: string) {
	const prefix = `--${name}=`
	return argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length)
}

function main(argv: Array<string> = process.argv.slice(2)) {
	const requested = readFlag(argv, 'mode') ?? process.env.AUDIT_MODE
	const base = process.env.AUDIT_BASE?.trim() || 'origin/main'
	const isExplicitMode = requested === 'enforce' || requested === 'report'
	const mergeBase = isExplicitMode ? null : resolveMergeBase(base)
	const mode = resolveAuditMode({
		requested,
		changedPaths: isExplicitMode
			? []
			: mergeBase
				? changedPathsSinceMergeBase(mergeBase)
				: null,
	})
	const markdownPath = readFlag(argv, 'markdown')

	// The registry's default 5 minute fetch timeout once stalled the Static job; a slow
	// registry now fails within a minute (enforce fails, report warns).
	const audit = runPnpmAudit({})
	let findings: Array<AuditFinding>
	try {
		findings = parseAuditFindings(JSON.parse(audit.stdout || 'null'))
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		if (mode === 'enforce') {
			console.error(`audit:prod (${mode}): ${message}`)
			if (audit.stderr) console.error(audit.stderr)
			return 1
		}
		console.log(`::warning title=pnpm audit::${escapeAnnotation(message)}`)
		return 0
	}

	if (markdownPath) writeFileSync(markdownPath, formatAuditMarkdown(findings))
	if (process.env.GITHUB_OUTPUT) {
		appendFileSync(process.env.GITHUB_OUTPUT, `findings=${findings.length}\n`)
	}

	if (findings.length === 0) {
		console.log(
			`audit:prod (${mode}): no moderate, high, or critical production advisories.`,
		)
		return 0
	}

	if (mode === 'report') {
		for (const finding of findings) {
			console.log(
				`::warning title=pnpm audit (${finding.severity})::${escapeAnnotation(describeFinding(finding))}`,
			)
		}
		console.log(
			`audit:prod (report): ${findings.length} production advisory finding(s), reported only. Report mode (a main push, a forced AUDIT_MODE, or no dependency manifest change); the scheduled Audit bump workflow opens the fix PR.`,
		)
		return 0
	}

	// In auto-enforce mode (a PR touching dependency manifests), compare against
	// the merge-base so pre-existing advisories on main do not block unrelated
	// lockfile PRs or stall partial audit-bump PRs. Explicit `--mode=enforce`
	// or an unreadable base still fails closed on every finding.
	const baseFindings =
		!isExplicitMode && mergeBase ? auditCommit(mergeBase) : null
	const { introduced, preexisting } =
		baseFindings !== null
			? partitionNewAuditFindings(findings, baseFindings)
			: { introduced: findings, preexisting: [] }

	for (const finding of preexisting) {
		console.log(
			`::warning title=pnpm audit pre-existing (${finding.severity})::${escapeAnnotation(describeFinding(finding))}`,
		)
	}
	if (introduced.length === 0) {
		console.log(
			`audit:prod (enforce): ${preexisting.length} pre-existing production advisory finding(s) already on ${base}, 0 newly introduced by this change.`,
		)
		return 0
	}
	for (const finding of introduced) {
		console.error(describeFinding(finding))
	}
	console.error(
		`audit:prod (enforce): ${introduced.length} moderate-or-worse production advisory finding(s)${baseFindings !== null ? ' introduced or worsened by this change' : ''}. This change touches dependency manifests, so it must not ship new known advisories. Fix with \`pnpm audit --fix update\` or a documented override (docs/contributing/dependency-overrides.md).`,
	)
	return 1
}

if (isExecutedDirectly(import.meta.url)) {
	process.exitCode = main()
}
