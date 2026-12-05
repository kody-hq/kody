import { expect, test } from 'vitest'
import { createDocLinkValidator } from './check-doc-link-targets.ts'

const intro = '# What is Kody?\n\n## Find & run a `package`\n'
const apps =
	'# Package apps\n\n<a id="legacy-smoke-test"></a>\n\n## After an integration smoke test\n\n## Café & `foo.bar`\n\n## Café & `foo.bar`\n'
const triggers = '# Triggers\n\n## Inbound webhooks: The external HTTP knock\n'
const catalog = [
	"import intro from '../../../../docs/guides/what-is-kody.md'",
	"import apps from '../../../../docs/guides/package-apps.md'",
	"import triggers from '../../../../docs/guides/triggers.md'",
	"{ slug: 'what-is-kody', raw: intro },",
	"{ slug: 'package-apps', raw: apps },",
	"{ slug: 'triggers', raw: triggers },",
].join('\n')
const markdown = new Map([
	['docs/guides/what-is-kody.md', frontmatter('what_is_kody', intro)],
	['docs/guides/package-apps.md', frontmatter('package_apps', apps)],
	['docs/guides/triggers.md', frontmatter('triggers', triggers)],
	[
		'docs/guides/unregistered.md',
		frontmatter('unregistered', '# Not deployed\n'),
	],
	[
		'docs/use/api.md',
		'# API\n\n## Café & `foo.bar`\n\n## Café & `foo.bar`\n\n<a id="old-setup"></a>\n',
	],
])

function frontmatter(id: string, body: string) {
	return [
		'---',
		'id: ' + id,
		'title: Test',
		'summary: Test guide.',
		'category: platform',
		'---',
		'',
		body,
	].join('\n')
}

function fixture(catalogSource = catalog) {
	return createDocLinkValidator({
		markdownFiles: markdown,
		catalogSource,
		fileExists: async () => false,
	})
}

test('resolves public twins, redirects, related markdown and real guide identifiers', async () => {
	const validator = fixture()
	const source = [
		'See https://kody.codes/docs#find-run-a-package.',
		'See https://kody.codes/docs/package-apps.md#cafe-foo.bar-2',
		'See /guides/webhooks',
		'See /docs/integration-backed-app-happy-path',
		'See /docs/package-apps#legacy-smoke-test and /docs/package-apps.md#legacy-smoke-test',
		'See guide:package_apps#legacy-smoke-test',
		'See /docs/llms.txt and /docs/connect.md',
		'See guide:integration_backed_app and guide:webhooks',
		'See guide:what_can_kody_do and guide:package-apps#after-an-integration-smoke-test',
		'See guide:package_apps#L1-L3',
		'See docs/use/api.md#caf%C3%A9--foobar-1',
		'See https://github.com/kody-hq/kody/blob/main/docs/use/api.md#old-setup',
		'See https://raw.githubusercontent.com/kody-hq/kody/main/docs/use/api.md',
		"docHref('package-apps')",
		"docMarkdownHref('triggers')",
	].join('\n')
	expect(await validator.checkSource('packages/tool.ts', source)).toEqual([])
	expect(await validator.checkAliases()).toEqual([])
})

test('fails on missing routes, guide IDs, sections and repository paths referenced by code', async () => {
	const validator = fixture()
	const failed = [
		'https://kody.codes/docs/missing.md',
		'https://kody.codes/docs/unregistered',
		'/docs/package-apps#not-an-anchor',
		'/guides/webhooks.md#not-an-anchor',
		'guide:nonexistent',
		'guide:package_apps#missing-section',
		'guide:package_apps#L99',
		'docs/use/removed.md',
		'https://raw.githubusercontent.com/kody-hq/kody/main/docs/use/removed.md',
		'docs/use/api.md#missing',
	]
	const issues = await validator.checkSource(
		'packages/tool.ts',
		failed.join('\n'),
	)
	expect(issues.map(({ line, reference }) => [line, reference])).toEqual(
		failed.map((reference, index) => [index + 1, reference]),
	)
	expect(
		await fixture(
			catalog.replace("{ slug: 'triggers', raw: triggers },", ''),
		).checkAliases(),
	).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ reference: '/docs/webhooks' }),
		]),
	)
})

test('checks inline and reference-style Markdown links without treating examples as URLs', async () => {
	const source = [
		'[Local](./api.md#caf%C3%A9--foobar)',
		'[Same page](#old-setup)',
		'[Broken](#missing-local-heading)',
		'[Site](/docs/package-apps#cafe-foo.bar)',
		'[Other][ref]',
		'[ref]: ../guides/what-is-kody.md#removed',
		'[Multiline](',
		'  ./api.md#missing-multiline',
		')',
		'```ts',
		'const url = "https://kody.codes/docs/fake-example"',
		'```',
		'The pattern is `/docs/:slug`.',
	].join('\n')
	expect(
		(await fixture().checkSource('docs/use/api.md', source, true)).map(
			({ reference }) => reference,
		),
	).toEqual([
		'#missing-local-heading',
		'../guides/what-is-kody.md#removed',
		'./api.md#missing-multiline',
	])
})
