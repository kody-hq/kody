import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	guideMetadataList,
	importGuideCatalog,
} from '#worker/guide-catalog-modules.ts'
import { resolveMarkdownDocument } from '#worker/guides/document-sections.ts'
import type { GuideMetadata } from '#worker/guides/guide-types.ts'
import { formatRequestedLineLabel } from '#worker/guides/line-anchor.ts'
import { lexicalScore, tokenizeSearchText } from '#worker/vectorize/scoring.ts'

import type { SearchEntityPlugin } from '../search-entity-plugin.ts'
import { maxChars } from '../search-constants.ts'
import {
	buildGuideBatchRepeatHeaderLines,
	buildGuideDetailHeaderLines,
	guideContentsModeLine,
	guideLinesModeLine,
	guideSearchBodyBudget,
	guideSectionModeLine,
} from '../guide-search-budget.ts'
import { buildEntityRef, buildGuideUsage } from '../search-format-helpers.ts'
import { buildCandidateBaseScore } from '../search-scoring.ts'
import {
	buildSearchPhrases,
	dropSearchStopwords,
	extractMeaningfulSearchTokens,
	extractSearchTokens,
	normalizeSearchText,
	singularizeSearchToken,
} from '../understand-search-query.ts'

const advertisedPublicGuides = guideMetadataList.filter(
	(guide) => !guide.unadvertised && !guide.adminOnly,
)

function searchableGuides(includeAdmin: boolean) {
	if (includeAdmin) {
		return guideMetadataList.filter((guide) => !guide.unadvertised)
	}
	return advertisedPublicGuides
}

function guideBelongsInDomain(domain: string | undefined) {
	return domain == null || domain === capabilityDomainNames.coding
}

const guideDiscoveryNoise = new Set([
	'guide',
	'guides',
	'docs',
	'documentation',
	'official',
])

const guideLearnIntentTerms = new Set([
	...guideDiscoveryNoise,
	'how',
	'what',
	'why',
	'when',
	'explain',
	'usage',
])

const guideSectionQueryFiller = new Set([
	...guideLearnIntentTerms,
	'can',
	'could',
	'should',
	'would',
	'does',
	'do',
	'it',
	'that',
	'this',
	'before',
])

/**
 * Plural-folded overlap, so "revoke api key" scores the "API keys" guide as a
 * full match instead of tying with any guide that says "API key".
 */
function guideLexicalScore(query: string, doc: string) {
	const fold = (text: string) =>
		extractSearchTokens(text).map(singularizeSearchToken).join(' ')
	return lexicalScore(fold(query), fold(doc))
}

/** How much a heading match counts against an identity match. */
const guideHeadingWeight = 0.9
/** How much a summary match counts against an identity match. */
const guideSummaryWeight = 0.8
/** How much a section body match counts against an identity match. */
const guideSectionWeight = 0.72

function guideSearchText(guide: GuideMetadata) {
	return [guide.id, guide.slug, guide.title, guide.provider]
		.filter((value): value is string => Boolean(value))
		.join('\n')
}

function phraseHasMultipleTokens(phrase: string) {
	return extractSearchTokens(phrase).length >= 2
}

function guideQueryTokens(query: string) {
	return extractMeaningfulSearchTokens(query).filter(
		(token) => !guideDiscoveryNoise.has(token),
	)
}

function queryHasGuideOrLearnIntent(query: string) {
	return extractMeaningfulSearchTokens(query).some((token) =>
		guideLearnIntentTerms.has(token),
	)
}

function foldedGuideTokenSet(text: string): ReadonlySet<string> {
	const tokens = new Set<string>()
	for (const token of tokenizeSearchText(text)) {
		tokens.add(singularizeSearchToken(token))
	}
	return tokens
}

function guideSectionContentTokens(query: string): Array<string> {
	const seen = new Set<string>()
	const tokens: Array<string> = []
	for (const token of extractMeaningfulSearchTokens(query)) {
		if (guideSectionQueryFiller.has(token)) continue
		const folded = singularizeSearchToken(token)
		if (seen.has(folded)) continue
		seen.add(folded)
		tokens.push(folded)
	}
	return tokens
}

type IndexedGuideSection = {
	heading: string
	normalizedHeading: string
	headingMeaningfulTokens: ReadonlyArray<string>
	headingTokens: ReadonlySet<string>
	sectionTokens: ReadonlySet<string>
	sentences: ReadonlyArray<string>
}

const headingLinePattern = /^#{2,6}\s+(.+?)\s*$/
const fencedBlockPattern = /^(`{3,}|~{3,})/

function stripHtmlComments(markdown: string): string {
	return markdown.replace(/<!--[\s\S]*?-->/g, '')
}

function cleanMarkdownForExcerpt(text: string): string {
	return text
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
		.replace(/`([^`]+)`/g, '$1')
		.replace(/\*\*([^*]+)\*\*/g, '$1')
		.replace(/\*([^*]+)\*/g, '$1')
		.replace(/^\s*[-*+]\s+/gm, '')
		.replace(/\s+/g, ' ')
		.trim()
}

function extractSectionSentences(
	sectionLines: ReadonlyArray<string>,
): ReadonlyArray<string> {
	const cleaned = cleanMarkdownForExcerpt(sectionLines.join(' '))
	if (!cleaned) return []
	return cleaned
		.split(/(?<=[.!?])\s+/)
		.map((sentence) => sentence.trim())
		.filter((sentence) => sentence.length > 0)
}

function buildGuideSectionRerankSummary(
	section: IndexedGuideSection,
	queryTokens: ReadonlyArray<string>,
): string | null {
	let bestSentence = section.sentences[0] ?? ''
	if (section.sentences.length > 1 && queryTokens.length > 0) {
		let bestHits = -1
		for (const sentence of section.sentences) {
			const sentenceTokens = foldedGuideTokenSet(sentence)
			const hits = queryTokens.filter((token) =>
				sentenceTokens.has(token),
			).length
			if (hits > bestHits) {
				bestHits = hits
				bestSentence = sentence
			}
		}
	}
	if (section.heading && bestSentence) {
		return `${section.heading}: ${bestSentence}`
	}
	return section.heading || bestSentence || null
}

function indexGuideSections(body: string): ReadonlyArray<IndexedGuideSection> {
	const lines = stripHtmlComments(body).split('\n')
	const rawSections: Array<{ heading: string; lines: Array<string> }> = []
	let currentHeading = ''
	let currentLines: Array<string> = []
	let fence: string | null = null

	const flush = () => {
		if (currentHeading || currentLines.length > 0) {
			rawSections.push({ heading: currentHeading, lines: currentLines })
		}
	}

	for (const line of lines) {
		const fenceMatch = line.match(fencedBlockPattern)
		if (fenceMatch) {
			const marker = fenceMatch[1] ?? ''
			if (fence == null) {
				fence = marker
			} else if (
				marker[0] === fence[0] &&
				marker.length >= fence.length &&
				line.slice(marker.length).trim() === ''
			) {
				fence = null
			}
			continue
		}
		if (fence != null) continue

		const headingMatch = line.match(headingLinePattern)
		if (headingMatch) {
			flush()
			currentHeading = (headingMatch[1] ?? '').replace(/\s+#+\s*$/, '').trim()
			currentLines = []
		} else {
			currentLines.push(line)
		}
	}
	flush()

	return rawSections.map(({ heading, lines: sectionLines }) => {
		const normalizedHeading = heading
			? `${normalizeSearchText(heading)}\n${dropSearchStopwords(heading)}`
			: ''
		const headingMeaningfulTokens = heading
			? extractMeaningfulSearchTokens(heading).map(singularizeSearchToken)
			: []
		const headingTokens = heading
			? foldedGuideTokenSet(heading)
			: new Set<string>()
		const sectionTokens = foldedGuideTokenSet(
			`${heading}\n${sectionLines.join('\n')}`,
		)
		const sentences = extractSectionSentences(sectionLines)
		return {
			heading,
			normalizedHeading,
			headingMeaningfulTokens,
			headingTokens,
			sectionTokens,
			sentences,
		}
	})
}

let cachedGuideSectionsPromise: Promise<
	ReadonlyMap<string, ReadonlyArray<IndexedGuideSection>>
> | null = null

function loadIndexedGuideSections(): Promise<
	ReadonlyMap<string, ReadonlyArray<IndexedGuideSection>>
> {
	if (!cachedGuideSectionsPromise) {
		cachedGuideSectionsPromise = importGuideCatalog()
			.then(({ guides }) => {
				const map = new Map<string, ReadonlyArray<IndexedGuideSection>>()
				for (const guide of guides) {
					map.set(guide.id, indexGuideSections(guide.body))
				}
				return map
			})
			.catch((error) => {
				cachedGuideSectionsPromise = null
				throw error
			})
	}
	return cachedGuideSectionsPromise
}

function identityTokensCoveredByQuery(
	identityPhrase: string,
	queryTokens: ReadonlyArray<string>,
) {
	const identityTokens = guideQueryTokens(identityPhrase)
	if (identityTokens.length < 2) return false
	return identityTokens.every((token) => queryTokens.includes(token))
}

/**
 * A multi-word query that names the guide's topic and appears as a phrase in
 * its summary, e.g. "executor credential" for the credentials guide.
 */
function queryNarrowsGuideBySummary(
	tokens: ReadonlyArray<string>,
	identity: string,
	summary: string,
) {
	if (tokens.length < 2) return false
	// Tokenize the summary like the query so stopwords drop out of both.
	const summaryText = ` ${extractSearchTokens(summary)
		.filter((token) => guideQueryTokens(token).length > 0)
		.join(' ')} `
	return (
		tokens.some((token) => identity.includes(token)) &&
		summaryText.includes(` ${tokens.join(' ')} `)
	)
}

function guideHasStrongQueryMatch(query: string, guide: GuideMetadata) {
	const searchText = guideSearchText(guide)
	// The query drops stopwords, so match phrases against both forms: "ask user"
	// must hit a title that says "Ask the user".
	const identity = `${normalizeSearchText(searchText)}\n${dropSearchStopwords(searchText)}`
	const tokens = guideQueryTokens(query)
	if (tokens.length === 0) return false
	const focusedQuery = tokens.join(' ')
	if (identity.includes(focusedQuery)) return true
	const idPhrase = normalizeSearchText(guide.id)
	const slugPhrase = normalizeSearchText(guide.slug)
	if (phraseHasMultipleTokens(idPhrase) && focusedQuery.includes(idPhrase)) {
		return true
	}
	if (
		phraseHasMultipleTokens(slugPhrase) &&
		focusedQuery.includes(slugPhrase)
	) {
		return true
	}
	if (identityTokensCoveredByQuery(idPhrase, tokens)) return true
	if (identityTokensCoveredByQuery(slugPhrase, tokens)) return true
	if (queryNarrowsGuideBySummary(tokens, identity, guide.summary)) return true
	if (tokens.length === 1) {
		return extractSearchTokens(identity).includes(tokens[0] ?? '')
	}
	return buildSearchPhrases(tokens).some((phrase) => identity.includes(phrase))
}

function evaluateGuideHeadings(
	query: string,
	headings: ReadonlyArray<string>,
): {
	matched: boolean
	needsSectionCheck: boolean
	headingScore: number
	bestHeading: string | null
} {
	const tokens = guideQueryTokens(query)
	if (tokens.length === 0 || headings.length === 0) {
		return {
			matched: false,
			needsSectionCheck: false,
			headingScore: 0,
			bestHeading: null,
		}
	}
	const foldedQueryTokens = tokens.map(singularizeSearchToken)
	const foldedQuerySet = new Set(foldedQueryTokens)
	const focusedQuery = tokens.join(' ')
	const queryPhrases = buildSearchPhrases(tokens)

	let matched = false
	let needsSectionCheck = false
	let bestHeadingScore = 0
	let bestHeading: string | null = null

	for (const heading of headings) {
		const headingTokens = foldedGuideTokenSet(heading)
		const headingMatchedCount = foldedQueryTokens.filter((token) =>
			headingTokens.has(token),
		).length
		if (headingMatchedCount === 0) continue

		const headingScore = guideLexicalScore(query, heading)
		if (headingScore > bestHeadingScore) {
			bestHeadingScore = headingScore
			bestHeading = heading
		}

		const normalizedHeading = `${normalizeSearchText(heading)}\n${dropSearchStopwords(heading)}`
		const headingMeaningfulTokens = extractMeaningfulSearchTokens(heading).map(
			singularizeSearchToken,
		)
		const exactPhraseInHeading =
			tokens.length >= 2
				? normalizedHeading.includes(focusedQuery)
				: normalizeSearchText(heading) === focusedQuery
		const queryCoversHeading =
			headingMeaningfulTokens.length >= 2 &&
			headingMeaningfulTokens.every((token) => foldedQuerySet.has(token))
		const headingCoversQuery =
			foldedQueryTokens.length >= 2 &&
			headingMatchedCount === foldedQueryTokens.length

		if (exactPhraseInHeading || queryCoversHeading || headingCoversQuery) {
			matched = true
			continue
		}

		if (foldedQueryTokens.length >= 2) {
			const phraseHitInHeading = queryPhrases.some((phrase) =>
				normalizedHeading.includes(phrase),
			)
			if (phraseHitInHeading || headingMatchedCount >= 2) {
				needsSectionCheck = true
			}
		}
	}

	return {
		matched,
		needsSectionCheck,
		headingScore: bestHeadingScore,
		bestHeading,
	}
}

function evaluateGuideSections(
	query: string,
	sections: ReadonlyArray<IndexedGuideSection>,
): {
	matched: boolean
	headingScore: number
	sectionScore: number
	bestSectionSummary: string | null
} {
	const tokens = guideQueryTokens(query)
	if (tokens.length === 0 || sections.length === 0) {
		return {
			matched: false,
			headingScore: 0,
			sectionScore: 0,
			bestSectionSummary: null,
		}
	}
	const foldedQueryTokens = tokens.map(singularizeSearchToken)
	const foldedQuerySet = new Set(foldedQueryTokens)
	const focusedQuery = tokens.join(' ')
	const queryPhrases = buildSearchPhrases(tokens)
	const hasLearnIntent = queryHasGuideOrLearnIntent(query)
	const contentTokens = guideSectionContentTokens(query)

	let matched = false
	let bestHeadingScore = 0
	let bestSectionScore = 0
	let bestMatchedRank = -1
	let bestMatchedSection: IndexedGuideSection | null = null

	for (const section of sections) {
		let sectionHeadingScore = 0
		let sectionMatched = false
		if (section.heading) {
			const headingMatchedCount = foldedQueryTokens.filter((token) =>
				section.headingTokens.has(token),
			).length
			if (headingMatchedCount > 0) {
				sectionHeadingScore = guideLexicalScore(query, section.heading)
				const exactPhraseInHeading =
					tokens.length >= 2
						? section.normalizedHeading.includes(focusedQuery)
						: normalizeSearchText(section.heading) === focusedQuery
				const queryCoversHeading =
					section.headingMeaningfulTokens.length >= 2 &&
					section.headingMeaningfulTokens.every((token) =>
						foldedQuerySet.has(token),
					)
				const headingCoversQuery =
					foldedQueryTokens.length >= 2 &&
					headingMatchedCount === foldedQueryTokens.length
				const phraseHitInHeading = queryPhrases.some((phrase) =>
					section.normalizedHeading.includes(phrase),
				)
				const sectionCoversAllQueryTokens =
					foldedQueryTokens.length >= 2 &&
					foldedQueryTokens.every((token) => section.sectionTokens.has(token))

				if (
					exactPhraseInHeading ||
					queryCoversHeading ||
					headingCoversQuery ||
					((hasLearnIntent || sectionCoversAllQueryTokens) &&
						(phraseHitInHeading || headingMatchedCount >= 2) &&
						sectionCoversAllQueryTokens)
				) {
					matched = true
					sectionMatched = true
				}
				if (sectionHeadingScore > bestHeadingScore) {
					bestHeadingScore = sectionHeadingScore
				}
			}
		}

		let sectionBodyScore = 0
		if (contentTokens.length > 0) {
			const sectionMatchedCount = contentTokens.filter((token) =>
				section.sectionTokens.has(token),
			).length
			sectionBodyScore = sectionMatchedCount / contentTokens.length
			if (sectionBodyScore > bestSectionScore) {
				bestSectionScore = sectionBodyScore
			}
			if (
				(hasLearnIntent &&
					sectionMatchedCount >= 3 &&
					sectionBodyScore >= 0.7) ||
				(!hasLearnIntent &&
					sectionMatchedCount >= 4 &&
					sectionBodyScore >= 0.75)
			) {
				matched = true
				sectionMatched = true
			}
		}

		if (sectionMatched) {
			const sectionRank = Math.max(
				sectionHeadingScore * guideHeadingWeight,
				sectionBodyScore * guideSectionWeight,
			)
			if (sectionRank > bestMatchedRank) {
				bestMatchedRank = sectionRank
				bestMatchedSection = section
			}
		}
	}

	const summaryTokens =
		contentTokens.length > 0 ? contentTokens : foldedQueryTokens
	return {
		matched,
		headingScore: bestHeadingScore,
		sectionScore: bestSectionScore,
		bestSectionSummary: bestMatchedSection
			? buildGuideSectionRerankSummary(bestMatchedSection, summaryTokens)
			: null,
	}
}

export async function rankGuideSections(
	query: string,
	guideIds: ReadonlyArray<string>,
	includeAdmin: boolean,
) {
	const sectionsByGuideId = await loadIndexedGuideSections()
	const searchableIds = new Set(
		searchableGuides(includeAdmin).map(({ id }) => id),
	)
	return guideIds.map((id) =>
		evaluateGuideSections(
			query,
			(searchableIds.has(id) && sectionsByGuideId.get(id)) || [],
		),
	)
}

async function rankVisibleGuideSections(
	query: string,
	guides: ReadonlyArray<GuideMetadata>,
	includeAdmin: boolean,
) {
	const ids = guides.map((guide) => guide.id)
	if (typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__) {
		const { appCompute } = await import('#worker/app-compute-binding.ts')
		return appCompute().rankGuideSections(query, ids, includeAdmin)
	}
	return rankGuideSections(query, ids, includeAdmin)
}

export const guideSearchEntityPlugin = {
	type: 'guide',
	buildDescriptors(input) {
		if (!guideBelongsInDomain(input.domain)) return []
		return searchableGuides(input.includeAdminGuides === true).map((guide) => ({
			type: 'guide' as const,
			id: guide.id,
			title: guide.title,
			primaryAliases: [guide.id, guide.slug, guide.title],
			secondaryAliases: [
				guide.summary,
				...guide.headings,
				...(guide.provider ? [guide.provider] : []),
				'official guide',
			],
		}))
	},
	async buildCandidates(input) {
		if (!guideBelongsInDomain(input.domain)) return []
		const includeAdmin = input.includeAdminGuides === true
		const guides = searchableGuides(includeAdmin)
		const headingEvals = guides.map((guide) =>
			evaluateGuideHeadings(input.query, guide.headings),
		)
		const needsSectionBodies =
			guideSectionContentTokens(input.query).length >= 3 ||
			headingEvals.some((evalResult) => evalResult.needsSectionCheck)
		const sectionEvals = needsSectionBodies
			? await rankVisibleGuideSections(input.query, guides, includeAdmin)
			: null
		const candidates = []
		for (let index = 0; index < guides.length; index += 1) {
			const guide = guides[index]!
			const headingEval = headingEvals[index]!
			const strongIdentityMatch = guideHasStrongQueryMatch(input.query, guide)
			const sectionEval = sectionEvals?.[index] ?? {
				matched: headingEval.matched,
				headingScore: headingEval.headingScore,
				sectionScore: 0,
				bestSectionSummary: headingEval.bestHeading
					? `${headingEval.bestHeading}: ${guide.summary}`
					: null,
			}
			if (
				!strongIdentityMatch &&
				!headingEval.matched &&
				!sectionEval.matched
			) {
				continue
			}
			const rerankSummary =
				sectionEval.bestSectionSummary ??
				(headingEval.matched && headingEval.bestHeading
					? `${headingEval.bestHeading}: ${guide.summary}`
					: undefined)
			// Score across identity, headings, summary, and section body in
			// decreasing specificity so title matches still outrank heading,
			// summary, or body matches on equal token overlap.
			const lexical = Math.max(
				guideLexicalScore(input.query, guideSearchText(guide)),
				Math.max(headingEval.headingScore, sectionEval.headingScore) *
					guideHeadingWeight,
				guideLexicalScore(input.query, guide.summary) * guideSummaryWeight,
				sectionEval.sectionScore * guideSectionWeight,
			)
			const scoreComponents = buildCandidateBaseScore({ lexical })
			if (scoreComponents.base <= 0) continue
			candidates.push({
				match: {
					type: 'guide' as const,
					id: guide.id,
					title: guide.title,
					description: guide.summary,
					category: guide.category,
					slug: guide.slug,
					provider: guide.provider,
				},
				type: 'guide' as const,
				id: guide.id,
				title: guide.title,
				searchFields: [
					guide.id,
					guide.slug,
					guide.title,
					guide.summary,
					...guide.headings,
					'guide',
					...(guide.provider ? [guide.provider] : []),
				],
				identityFields: [guide.id, guide.slug],
				...(rerankSummary ? { rerankSummary } : {}),
				scoreComponents,
			})
		}
		return candidates
	},
	formatSlimMatch({ match }) {
		return {
			type: 'guide',
			id: match.id,
			entityRef: buildEntityRef(match.id, 'guide'),
			title: match.title,
			description: match.description,
			usage: buildGuideUsage(match.id),
			category: match.category,
			slug: match.slug,
			provider: match.provider,
		}
	},
	formatEntityDetail(detail, options) {
		const entityRef = buildEntityRef(detail.id, 'guide')
		const headerLines = options?.omitSharedMetadata
			? buildGuideBatchRepeatHeaderLines(detail)
			: buildGuideDetailHeaderLines(detail)
		const resolved = resolveMarkdownDocument({
			markdown: detail.body,
			maxChars: guideSearchBodyBudget({
				...detail,
				maxChars,
			}),
			entityRef,
			...(detail.section ? { section: detail.section } : {}),
		})
		const lineLabel = resolved.lines
			? formatRequestedLineLabel(resolved.lines)
			: null
		const selectedRef = lineLabel
			? buildEntityRef(detail.id, 'guide', lineLabel)
			: resolved.selected
				? buildEntityRef(detail.id, 'guide', resolved.selected.slug)
				: entityRef
		const modeLines = guideDetailModeLines(resolved)
		const bodyLines = [...headerLines, ...modeLines, '', resolved.markdown]
		return {
			markdown: bodyLines.join('\n'),
			structured: {
				kind: 'entity',
				type: 'guide',
				id: detail.id,
				entityRef: selectedRef,
				title: detail.title,
				description: detail.description,
				usage: resolved.selected
					? `search({ entity: ${JSON.stringify(selectedRef)} })`
					: buildGuideUsage(detail.id),
				category: detail.category,
				slug: detail.slug,
				body: resolved.markdown,
				bodyMode: resolved.mode,
				section: resolved.selected
					? {
							title: resolved.selected.title,
							slug: resolved.selected.slug,
						}
					: null,
				lines: resolved.lines,
				sections: resolved.headings
					.filter((heading) => heading.level >= 2)
					.map((heading) => ({
						title: heading.title,
						slug: heading.slug,
						level: heading.level,
						entityRef: buildEntityRef(detail.id, 'guide', heading.slug),
					})),
				provider: detail.provider,
				lastVerified: detail.lastVerified,
			},
		}
	},
} satisfies SearchEntityPlugin<'guide'>

function guideDetailModeLines(resolved: {
	mode: 'full' | 'toc' | 'section' | 'lines'
	selected: { slug: string } | null
	lines: { requestedStartLine: number; requestedEndLine: number } | null
}) {
	switch (resolved.mode) {
		case 'full':
			return []
		case 'toc':
			return [guideContentsModeLine]
		case 'section':
			return resolved.selected
				? [guideSectionModeLine(resolved.selected.slug)]
				: []
		case 'lines':
			return resolved.lines
				? [guideLinesModeLine(formatRequestedLineLabel(resolved.lines))]
				: []
		default: {
			const exhaustive: never = resolved.mode
			throw new Error(`Unsupported guide detail mode: ${exhaustive}`)
		}
	}
}
