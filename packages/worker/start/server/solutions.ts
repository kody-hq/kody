import { markdownResponse, prefersMarkdown } from '#app/markdown-negotiation.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { findForAudience, forAudienceHref } from '#universal/for-audiences.ts'
import { buildWithAgentPrompt } from '#universal/build-with-agent.ts'
import { publicOgPages } from '#universal/og-pages.ts'
import { solutionGroups } from '#universal/solutions.ts'
import { getStartRequestEnv } from './request-env.ts'
import { promptInstructions, type Solution } from '../pages/for/content.ts'

type Input = {
	request: Request
	next: () => { isNext: true; context: undefined }
}

function originFor(request: Request) {
	return getAppBaseUrl({ env: getStartRequestEnv(), requestUrl: request.url })
}

export function solutionsMarkdown({ request }: { request: Request }) {
	const origin = originFor(request)
	return markdownResponse(
		[
			'# Kody solutions',
			'',
			'Pick a starting point for software you can build and change with your AI agent. The audience links open Markdown. You can also request `Accept: text/markdown` at the corresponding HTML URL.',
			'',
			`[Browse the directory in a browser](${origin}/solutions)`,
			'',
			...solutionGroups.flatMap((group) => [
				`## ${group.label}`,
				'',
				...group.items.map(
					(item) =>
						`- [${item.name}](${origin}${item.href}.md) ${item.summary}`,
				),
				'',
			]),
		].join('\n'),
	)
}

export function negotiateSolutions(input: Input) {
	return prefersMarkdown(input.request)
		? solutionsMarkdown(input)
		: input.next()
}

function starterPrompt(text: string) {
	return ['## Starter prompt', '', '```text', text, '```', '']
}

async function overview(slug: 'business' | 'internal-tools') {
	const page = publicOgPages[slug]
	if (slug === 'business') {
		const { businessExamples } = await import('../pages/business-examples.ts')
		return [
			'# Kody for Business',
			'',
			page.ogDescription,
			'',
			'## Example workflows',
			'',
			...Object.values(businessExamples).flatMap((example) => [
				`### ${example.title}`,
				'',
				example.request,
				'',
				...example.steps.map((step) => `- ${step}`),
				'',
				example.trigger,
				'',
				example.prompt,
				'',
				example.answer,
				'',
			]),
			'## Tools and integrations',
			'',
			'Use the client’s accounting system, project records and CRM. Keep credentials, approvals and job history separate for each client.',
			'',
		]
	}
	const { personas, pillars } = await import('../pages/internal-tools/story.ts')
	return [
		'# Kody for Internal tools',
		'',
		page.ogDescription,
		'',
		'## Example workflows',
		'',
		...personas.map((person) => `- **${person.team}** ${person.ask}`),
		'',
		'## Tools and integrations',
		'',
		...pillars.flatMap((pillar) => [
			`### ${pillar.title}`,
			'',
			pillar.body,
			'',
		]),
	]
}

export async function audienceMarkdown({
	request,
	params,
}: {
	request: Request
	params: Record<string, string>
}) {
	const origin = originFor(request)
	const slug =
		params.audience ?? new URL(request.url).pathname.split('/')[2] ?? ''
	const footer = [
		`[Browse all solutions](${origin}/solutions.md) · [Connect your agent](${origin}/auth.md)`,
		'',
	]
	if (slug === 'business' || slug === 'internal-tools') {
		return markdownResponse(
			[
				...(await overview(slug)),
				...starterPrompt(buildWithAgentPrompt({ business: true })),
				...footer,
			].join('\n'),
		)
	}
	const audience = findForAudience(slug)
	if (!audience) return markdownResponse('Solution not found', 404)
	const {
		solution: { lead, ledger, close },
	}: { solution: Solution } = await import(
		`../pages/for/content/${audience.slug}.ts`
	)
	return markdownResponse(
		[
			`# Kody for ${audience.name}`,
			'',
			audience.headline,
			'',
			lead,
			'',
			`[View the illustrated page](${origin}${forAudienceHref(audience.slug)})`,
			'',
			'## Example workflows',
			'',
			close.growth,
			'',
			...ledger.rows.map((row) => `- **${row.job}** ${row.instead}`),
			'',
			'## Tools and integrations',
			'',
			ledger.keep.join(', '),
			'',
			ledger.keepNote,
			'',
			'These examples describe software you can build. Check which connections and permissions are available before using live data.',
			'',
			...starterPrompt(
				[close.prompt, ...promptInstructions(close)].join('\n\n'),
			),
			'## Software comparison',
			'',
			...ledger.rows.map((row) => `- **${row.name}** ${row.price ?? row.job}`),
			'',
			'Prices checked in December 2026. ' +
				ledger.sources.map((s) => `[${s.label}](${s.href})`).join(', '),
			'',
			...footer,
		].join('\n'),
	)
}

export function negotiateAudience(
	input: Input & { params: Record<string, string> },
) {
	return prefersMarkdown(input.request) ? audienceMarkdown(input) : input.next()
}
