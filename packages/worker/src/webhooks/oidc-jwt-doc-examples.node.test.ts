import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { packageWebhookOidcJwtVerificationSchema } from '#worker/package-registry/types.ts'

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))
const googleIssuer = 'https://accounts.google.com'

function markdownFiles(dir: string): Array<string> {
	return readdirSync(dir, { recursive: true, encoding: 'utf8' })
		.filter((path) => path.endsWith('.md'))
		.map((path) => join(dir, path))
}

function oidcVerificationExamples() {
	const files = [
		...markdownFiles(join(repoRoot, 'docs')),
		...markdownFiles(join(repoRoot, 'packages/worker/src/blog/posts')),
	]
	const examples: Array<{ file: string; verification: unknown }> = []
	for (const file of files) {
		const markdown = readFileSync(file, 'utf8')
		for (const [, block] of markdown.matchAll(/```json\n([\s\S]*?)```/g)) {
			if (!block?.includes('"oidc-jwt"')) continue
			const source = block.trimStart().startsWith('"') ? `{${block}}` : block
			collect(JSON.parse(source) as unknown, (verification) =>
				examples.push({ file: relative(repoRoot, file), verification }),
			)
		}
	}
	return examples
}

function collect(value: unknown, found: (verification: unknown) => void) {
	if (!value || typeof value !== 'object') return
	if ((value as { type?: unknown }).type === 'oidc-jwt') found(value)
	for (const child of Object.values(value)) collect(child, found)
}

test('oidc-jwt examples in docs and blog posts publish, and Google ones pin the sender email', () => {
	const examples = oidcVerificationExamples()
	expect(examples.length).toBeGreaterThanOrEqual(4)
	for (const { file, verification } of examples) {
		const parsed = packageWebhookOidcJwtVerificationSchema.parse(verification)
		// Google signs tokens for every service account with any requested
		// audience, so an example without `email` accepts other senders.
		if (parsed.issuer === googleIssuer) {
			expect(parsed.email, `${file} Google oidc-jwt example`).toMatch(
				/@[a-z0-9-]+\.iam\.gserviceaccount\.com$/,
			)
		}
	}
	expect(examples.map(({ file }) => file)).toContain(
		'packages/worker/src/blog/posts/kody-weekly-2026-12-04.md',
	)
})
