import type { getCapabilityRegistryForContext } from '#mcp/capabilities/registry.ts'
import { onboardingAgentHref } from '#universal/onboarding-process.ts'
import { withAgentHref, withAgents } from '#universal/with-agents.ts'
import { defaultProviderMarkAliases } from '#worker/integrations/default-provider-mark-aliases.ts'
import { buildPackageImportSpecifier } from '#worker/package-registry/package-import-specifier.ts'

import { searchEntityPlugins } from './search-entity-registry.ts'
import {
	type SearchMatch,
	buildKodyCapabilityAccessor,
	buildPackageActionImportUsage,
	getPrimaryPackageActionFunction,
} from './search-format.ts'
import type {
	OptionalSearchRowsResult,
	SearchGuidanceContext,
} from './search-types.ts'
import {
	type SearchableEntityDescriptor,
	extractSearchTokens,
	normalizeSearchText,
} from './understand-search-query.ts'

const onboardingHostAliases = [
	...withAgents.flatMap(({ slug, name }) => {
		const aliases = [slug, name]
		if (slug === 'claude') aliases.push('claude.ai')
		if (slug === 'chatgpt' || slug === 'grok') {
			aliases.push(`${slug}.com`, `${name}.com`)
		}
		if (slug === 'codex') aliases.push('Codex CLI')
		return aliases.map((alias) => ({
			href: withAgentHref(slug),
			alias: normalizeSearchText(alias),
		}))
	}),
	{ alias: 'grok cli', href: onboardingAgentHref('grok-cli') },
].sort((a, b) => b.alias.length - a.alias.length)

const integrationProviderNames = Object.keys(defaultProviderMarkAliases).map(
	normalizeSearchText,
)

function containsSearchPhrase(query: string, phrase: string) {
	return ` ${query} `.includes(` ${phrase} `)
}

function findOnboardingHost(query: string) {
	return onboardingHostAliases.find(({ alias }) =>
		containsSearchPhrase(query, alias),
	)
}

const genericHostSetupWords = new Set([
	'a',
	'add',
	'agent',
	'an',
	'app',
	'as',
	'assistant',
	'can',
	'cli',
	'client',
	'connect',
	'connecting',
	'connection',
	'desktop',
	'do',
	'for',
	'get',
	'getting',
	'help',
	'how',
	'i',
	'in',
	'install',
	'installation',
	'installing',
	'mcp',
	'me',
	'my',
	'on',
	'onboard',
	'onboarding',
	'please',
	'set',
	'setup',
	'should',
	'started',
	'the',
	'to',
	'up',
	'using',
	'web',
	'with',
	'your',
])

function isBareOnboardingQuery(query: string) {
	const topic = query.replace(
		/^(?:how (?:do|can|should) i|help me|please) /,
		'',
	)
	return /^(?:(?:get(?:ting)? (?:me )?started|set up|setup|onboard(?:ing)?)(?: |$))+$/.test(
		topic,
	)
}

function buildOnboardingGuidance(input: SearchGuidanceContext) {
	const request = input.intent.normalizedQuery
		.replace(/^(?:after using|instead of) [^,]+,\s*/, '')
		.replace(/\b(?:after using|instead of) .+$/, '')
	const query = (request.match(/[a-z0-9]+/g) ?? []).join(' ')
	if (
		!/\b(?:set up|setup|onboard(?:ing)?|(?:get|getting) (?:me )?started|add|connect(?:ing|ion)?|install(?:ing|ation)?)\b/.test(
			query,
		)
	) {
		return undefined
	}
	const mentionsKody = containsSearchPhrase(query, 'kody')
	const kodyConnectionTarget =
		mentionsKody && query.length <= 256
			? (/\b(?:add|connect(?:ing)?|set up|setup|install(?:ing)?) (.+?) (?:to|into|with|in) kody\b/.exec(
					query,
				)?.[1] ??
				/\b(?:add|connect(?:ing)?|set up|setup|install(?:ing)?) kody (?:to|with) (.+?)$/.exec(
					query,
				)?.[1])
			: undefined
	const targetHost = kodyConnectionTarget
		? findOnboardingHost(kodyConnectionTarget)
		: undefined
	if (
		kodyConnectionTarget &&
		(/\b(?:mcp servers?|tools?)$/.test(kodyConnectionTarget) ||
			(!targetHost && /\bapps?$/.test(kodyConnectionTarget)))
	) {
		return undefined
	}
	const host = targetHost ?? findOnboardingHost(query)
	if (!host && !mentionsKody && !isBareOnboardingQuery(query)) {
		return undefined
	}
	const otherTargets = host
		? ` ${query} `.replace(` ${host.alias} `, ' ').trim()
		: query
	if (
		host &&
		!mentionsKody &&
		otherTargets
			.split(/\s+/)
			.filter(Boolean)
			.some((word) => !genericHostSetupWords.has(word))
	) {
		return undefined
	}
	if (
		/\b(?:api keys?|credentials?|emails?|employees?|integrations?|jobs?|kody cli|packages?|repositor(?:y|ies)|secrets?|tokens?|webhooks?)\b/.test(
			otherTargets,
		) ||
		integrationProviderNames.some((name) =>
			containsSearchPhrase(otherTargets, name),
		) ||
		input.intent.entities.some(
			({ type, id }) =>
				(type === 'integration' || type === 'secret') &&
				containsSearchPhrase(otherTargets, normalizeSearchText(id)),
		)
	) {
		return undefined
	}
	const hostGuide = host
		? ` For this host, follow https://kody.codes${host.href}.`
		: ''
	return `To connect an assistant to Kody, start with https://kody.codes/docs/connect-your-agent.md.${hostGuide} Use the official setup steps rather than package actions for this request.`
}

function buildPackageRelationTokens(
	match: Extract<SearchMatch, { type: 'package' }>,
) {
	return new Set(
		extractSearchTokens(
			[match.kodyId, match.name, match.description, match.tags.join(' ')].join(
				'\n',
			),
		),
	)
}

export function buildRecommendedNextStep(
	input: SearchGuidanceContext,
): string | undefined {
	const onboarding = buildOnboardingGuidance(input)
	if (onboarding) return onboarding
	const [topMatch] = input.matches
	if (topMatch?.type === 'domain') {
		return `Broad query answered with a domain overview. Rerun with a task query scoped to one domain, e.g. \`search({ query: "<task>", domain: "${topMatch.name}" })\`, or list a full domain with \`search({ domain: "${topMatch.name}" })\`.`
	}
	const topPackage = input.matches.find((match) => match.type === 'package')
	const topIntegration = input.matches.find(
		(match) => match.type === 'integration',
	)
	const packageRelationTokens = topPackage
		? buildPackageRelationTokens(topPackage)
		: null
	const integrationMatchesPackage =
		topPackage &&
		topIntegration &&
		(packageRelationTokens?.has(topIntegration.integrationName.toLowerCase()) ??
			false)

	if (integrationMatchesPackage && input.intent.task.name === 'operate') {
		return `Found saved package \`${topPackage.kodyId}\` and integration \`${topIntegration.integrationName}\`. Inspect the package with \`search({ entity: "package:${topPackage.kodyId}" })\`, then use the integration detail or an authenticated \`execute\` smoke test to confirm the integration path before running API-backed actions.`
	}
	if (topMatch?.type === 'package') {
		const [actionMatch] = topMatch.actionMatches ?? []
		const actionFunction = actionMatch
			? getPrimaryPackageActionFunction(actionMatch)
			: null
		if (actionMatch && actionFunction) {
			const importStatement = buildPackageActionImportUsage({
				packageName: topMatch.name,
				subpath: actionMatch.subpath,
				functionName: actionFunction.name,
			})
			return `Use \`${importStatement}\` for the matched package action. Inspect \`search({ entity: "package:${topMatch.kodyId}" })\` only if you need more exports or full package detail.`
		}
		return topMatch.hasApp
			? `Inspect package detail with \`search({ entity: "package:${topMatch.kodyId}" })\` to review exports, jobs, and the hosted app URL.`
			: `Inspect package detail with \`search({ entity: "package:${topMatch.kodyId}" })\` to review exports, then import the right entry from \`${buildPackageImportSpecifier(topMatch.name, '.')}\` or a subpath export.`
	}
	if (topMatch?.type === 'mcp-server') {
		return `Inspect the connected MCP server with \`search({ entity: "mcp-server:${topMatch.kodyName}" })\` to list its tools, then call \`kody.mcp[${JSON.stringify(topMatch.kodyName)}].$tools.tool_name(args)\`.`
	}
	if (topMatch?.type === 'integration') {
		return `Inspect integration detail with \`search({ entity: "integration:${topMatch.integrationName}" })\` and then run a minimal authenticated \`execute\` smoke test before building or calling integration-backed code.`
	}
	if (topMatch?.type === 'guide') {
		return `Open the official guide with \`search({ entity: "guide:${topMatch.id}" })\`. Oversized guides return a table of contents; open a heading with \`guide:{id}#{slug}\` or lines with \`guide:{id}#L165\` / \`guide:{id}#L165-L180\`.`
	}
	if (topMatch?.type === 'capability') {
		const accessor = buildKodyCapabilityAccessor(topMatch)
		if (
			topMatch.inputTypeDefinition &&
			!topMatch.inputTypeDefinitionTruncated
		) {
			return `Call \`${accessor}(params)\` from \`execute\` using the inlined call shape above. Use \`search({ entity: "capability:${topMatch.name}" })\` only if you need the full type definitions.`
		}
		return `Inspect capability detail with \`search({ entity: "capability:${topMatch.name}" })\` to confirm the TypeScript call shape, then call it from \`execute\` via \`${accessor}(params)\`.`
	}
	return undefined
}

export function buildSearchableEntityDescriptors(input: {
	registry: Awaited<ReturnType<typeof getCapabilityRegistryForContext>>
	optionalRows: Pick<
		OptionalSearchRowsResult,
		'packageRows' | 'userSecretRows' | 'userIntegrationRows'
	>
	domain?: string
	includeAdminGuides?: boolean
}): Array<SearchableEntityDescriptor> {
	const descriptors: Array<SearchableEntityDescriptor> = []
	for (const plugin of searchEntityPlugins) {
		if ('buildDescriptors' in plugin) {
			descriptors.push(...plugin.buildDescriptors(input))
		}
	}
	return descriptors
}
