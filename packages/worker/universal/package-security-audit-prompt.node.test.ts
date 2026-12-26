import { expect, test } from 'vitest'
import { buildPackageSecurityAuditPrompt } from './package-security-audit-prompt.ts'
import {
	packageSecurityAuditCriteria,
	packageSecurityAuditRubricVersion,
} from './package-security-audit-rubric.ts'

const baseInput = {
	packageName: '@kody/mau-chart',
	packageId: 'pkg_1',
	publishedCommit: 'abc123',
	fingerprint: 'fp_1',
	approvalUrl: 'https://kody.codes/approve',
}

test('security audit prompt teaches the full graded rubric', () => {
	const prompt = buildPackageSecurityAuditPrompt(baseInput)

	expect(prompt.indexOf('published_commit: abc123')).toBeLessThan(
		prompt.indexOf('Criteria ('),
	)
	expect(prompt).toContain(`rubric ${packageSecurityAuditRubricVersion}`)
	for (const criterion of packageSecurityAuditCriteria) {
		expect(prompt).toContain(
			`- ${criterion.id} (${criterion.severity}): ${criterion.check}`,
		)
	}
	expect(prompt).toContain('previously audited commit: none')
})

test('security audit prompt points prior-diff at the previous audited commit', () => {
	const prompt = buildPackageSecurityAuditPrompt({
		...baseInput,
		previousAuditedCommit: 'old999',
	})

	expect(prompt).toContain(
		'previously audited commit: old999 (review the diff from it for prior-diff',
	)
})
