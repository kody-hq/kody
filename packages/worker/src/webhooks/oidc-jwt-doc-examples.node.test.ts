import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { getPackageWebhookOidcJwtPublishVerificationSchema } from '#worker/package-registry/types.ts'

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))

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

test('all oidc-jwt examples in docs and blog posts pin the sender and satisfy publish validation', () => {
	const examples = oidcVerificationExamples()
	expect(examples.length).toBeGreaterThanOrEqual(4)
	for (const { file, verification } of examples) {
		const result =
			getPackageWebhookOidcJwtPublishVerificationSchema().safeParse(
				verification,
			)
		expect(result.success, `${file}: ${result.error?.message ?? ''}`).toBe(true)
	}
	expect(examples.map(({ file }) => file)).toContain(
		'packages/worker/src/blog/posts/kody-weekly-2026-12-04.md',
	)
})
