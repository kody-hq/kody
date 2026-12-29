import { expect, test } from 'vitest'
import { buildPackageSecurityAuditPrompt } from './package-security-audit-prompt.ts'

const baseInput = {
	packageName: '@kody/mau-chart',
	packageId: 'pkg_1',
	publishedCommit: 'abc123',
	fingerprint: 'fp_1',
	approvalUrl: 'https://kody.codes/approve',
}

test('the security audit prompt links the playbook and identifies the exact version in one paragraph', () => {
	const prompt = buildPackageSecurityAuditPrompt(baseInput)
	expect(prompt).toContain(
		'https://kody.codes/docs/agent-wiki-package-audit.md',
	)
	expect(prompt).toContain(baseInput.packageName)
	expect(prompt).toContain('package_id: pkg_1')
	expect(prompt).toContain('published_commit: abc123')
	expect(prompt).toContain('capability fingerprint: fp_1')
	expect(prompt).toContain('previously audited commit: none')
	expect(prompt).toContain(`Approval page: ${baseInput.approvalUrl}`)
	expect(prompt).toContain('--org kody')
	expect(prompt).not.toMatch(/[\n\u2014]/)
})

test('security audit prompt points prior-diff at the previous audited commit', () => {
	const prompt = buildPackageSecurityAuditPrompt({
		...baseInput,
		previousAuditedCommit: 'old999',
	})

	expect(prompt).toContain('previously audited commit: old999')
})
