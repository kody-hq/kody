import { expect, test } from 'vitest'
import { buildPackageSecurityAuditPrompt } from './package-security-audit-prompt.ts'

test('security audit prompt asks the agent to hunt for capability expansion', () => {
	const prompt = buildPackageSecurityAuditPrompt({
		packageName: '@kody/mau-chart',
		packageId: 'pkg_1',
		publishedCommit: 'abc123',
		fingerprint: 'fp_1',
		approvalUrl: 'https://kody.codes/approve',
	})

	expect(prompt).toContain(
		'6. Capability expansion: look for ways the code could reach beyond its declared capabilities.',
	)
	expect(prompt).toContain('dynamic or computed capability names')
	expect(prompt).toContain("through dependencies or the publisher's profile")
})
