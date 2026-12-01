export type AuditFindingKey = {
	route: string
	variant: string
	check: string
	selector: string
}

/** Baseline shape: route template to sorted fingerprints. */
export type AuditBaseline = Record<string, Array<string>>

export function findingFingerprint(finding: AuditFindingKey) {
	return `${finding.variant} ${finding.check} ${finding.selector}`
}

export function buildBaseline(
	findings: ReadonlyArray<AuditFindingKey>,
): AuditBaseline {
	const byRoute = new Map<string, Set<string>>()
	for (const finding of findings) {
		const set = byRoute.get(finding.route) ?? new Set<string>()
		set.add(findingFingerprint(finding))
		byRoute.set(finding.route, set)
	}
	const baseline: AuditBaseline = {}
	for (const route of [...byRoute.keys()].sort()) {
		baseline[route] = [...byRoute.get(route)!].sort()
	}
	return baseline
}

/** Findings not in the baseline, plus baseline entries no longer seen on audited routes. */
export function diffAgainstBaseline(
	current: AuditBaseline,
	baseline: AuditBaseline,
) {
	const added: Array<{ route: string; fingerprint: string }> = []
	const fixed: Array<{ route: string; fingerprint: string }> = []
	for (const [route, fingerprints] of Object.entries(current)) {
		const known = new Set(baseline[route] ?? [])
		for (const fingerprint of fingerprints) {
			if (!known.has(fingerprint)) added.push({ route, fingerprint })
		}
		const seen = new Set(fingerprints)
		for (const fingerprint of baseline[route] ?? []) {
			if (!seen.has(fingerprint)) fixed.push({ route, fingerprint })
		}
	}
	return { added, fixed }
}
