import type { OrgTransferFinding } from '#worker/org-transfer/findings.ts'
import type { OrgTransferPlan } from '#worker/org-transfer/plan.ts'

export type DependencyRewrite = { from: string; to: string }

export type VerifiedDependencyRewrite = DependencyRewrite & {
	package_id: string
	source_id: string
	serving_commit: string
}

const servingDependencyQuery = `
	SELECT p.id AS package_id, s.id AS source_id,
	       COALESCE(s.serving_commit, s.published_commit) AS serving_commit
	FROM saved_packages AS p
	JOIN entity_sources AS s ON s.id = p.source_id AND s.user_id = p.user_id
	WHERE p.user_id = ? AND p.name = ? AND p.deleted_at IS NULL
	  AND s.deleted_at IS NULL AND s.published_commit <> ''
	  AND COALESCE(s.serving_commit, s.published_commit) <> ''
`

export async function reviewDependencyRewrites(
	db: D1Database,
	plan: OrgTransferPlan,
	rewrites: ReadonlyArray<DependencyRewrite>,
) {
	const verified: Array<VerifiedDependencyRewrite> = []
	const blockers: Array<OrgTransferFinding> = []
	const moving = new Set(plan.moves.saved_packages.map((row) => row['name']))
	const seen = new Set<string>()
	for (const rewrite of rewrites.toSorted((a, b) =>
		a.from.localeCompare(b.from),
	)) {
		const { from, to } = rewrite
		const subject = `${from} -> ${to}`
		if (
			!from.startsWith(`@${plan.from.slug}/`) ||
			!to.startsWith(`@${plan.to.slug}/`) ||
			seen.has(from) ||
			moving.has(from)
		) {
			blockers.push({
				code: 'dependency_rewrite_invalid',
				message: `${subject}: map each source dependency left behind once to a destination-scoped package.`,
				subject,
			})
			continue
		}
		seen.add(from)
		const target = await db
			.prepare(servingDependencyQuery)
			.bind(plan.to.id, to)
			.first<Omit<VerifiedDependencyRewrite, 'from' | 'to'>>()
		if (!target) {
			blockers.push({
				code: 'dependency_rewrite_target_unavailable',
				message: `${subject}: the replacement must be published and serving in @${plan.to.slug}.`,
				subject,
			})
			continue
		}
		verified.push({ ...rewrite, ...target })
	}
	return { verified, blockers }
}

export function guardDependencyRewrite(
	db: D1Database,
	orgId: string,
	rewrite: VerifiedDependencyRewrite,
) {
	return db
		.prepare(
			`SELECT CASE WHEN NOT EXISTS (
				SELECT 1 FROM (${servingDependencyQuery})
				WHERE package_id = ? AND source_id = ? AND serving_commit = ?
			) THEN json('destination dependency changed during transfer') END`,
		)
		.bind(
			orgId,
			rewrite.to,
			rewrite.package_id,
			rewrite.source_id,
			rewrite.serving_commit,
		)
}
