import { expect, test } from 'vitest'

import {
	resolveExactMatchDetailBudget,
	selectExactMatchEntities,
} from './search-exact-match.ts'
import {
	confidentMatchMinJevConfidence,
	confidentMatchMinJevScore,
} from './search-constants.ts'
import type { SearchMatch } from './search-format-types.ts'
import type { JevScoredCandidate } from './search-jev-rerank.ts'
import type { SearchCandidate } from './search-types.ts'

function packageMatch(kodyId: string, exportSubpath?: string): SearchMatch {
	return {
		type: 'package',
		packageId: `pkg-${kodyId}`,
		kodyId,
		name: `@kody/${kodyId}`,
		title: `@kody/${kodyId}`,
		description: 'Package.',
		tags: [],
		hasApp: false,
		hidden: false,
		...(exportSubpath ? { exportSubpath } : {}),
	} as SearchMatch
}

function capabilityMatch(name: string): SearchMatch {
	return {
		type: 'capability',
		name,
		domain: 'jobs',
		description: 'Capability.',
		requiredInputFields: [],
		readOnly: true,
		idempotent: true,
		destructive: false,
		usage: `execute with kody.${name}(params)`,
	} as unknown as SearchMatch
}

function candidate(
	match: SearchMatch,
	final: number,
	description = '',
): SearchCandidate {
	const id =
		match.type === 'package'
			? `${match.kodyId}#${match.exportSubpath ?? ''}`
			: match.type === 'capability'
				? match.name
				: 'id'
	return {
		match,
		type: match.type,
		id,
		title: id,
		searchFields: [id, description],
		scoreComponents: { final } as SearchCandidate['scoreComponents'],
	}
}

function scored(
	entry: SearchCandidate,
	score: number,
	confidence: number,
): JevScoredCandidate {
	return {
		candidate: entry,
		score,
		confidence,
		exactMatch:
			score >= confidentMatchMinJevScore &&
			confidence >= confidentMatchMinJevConfidence,
	}
}

test('every Jev-marked match gets full detail, any entity kind', () => {
	const emails = candidate(
		packageMatch('resend', './emails'),
		0.6,
		'Send emails with Resend',
	)
	const parent = candidate(packageMatch('resend'), 0.58, 'Send email')
	const capability = candidate(capabilityMatch('emailSend'), 0.5)
	const planetscale = candidate(
		packageMatch('planetscale', './request'),
		0.4,
		'Send email request',
	)
	const ranked = [emails, parent, capability, planetscale]
	expect(
		selectExactMatchEntities({
			query: 'send email',
			matches: ranked.map((entry) => entry.match),
			rankedCandidates: ranked,
			hybridCandidates: ranked,
			jevOutcome: 'applied',
			jevScored: [
				scored(emails, 3, 0.9),
				scored(parent, 2, 0.9),
				scored(capability, 2.6, 0.85),
				scored(planetscale, 1, 0.95),
			],
		}),
	).toEqual(['package:resend#./emails', 'capability:emailSend'])
})

test('pool-wide confidence does not matter, only each item', () => {
	const top = candidate(
		packageMatch('github', './pr/get-info'),
		0.5,
		'Get GitHub pull request info',
	)
	const rivals = [1, 2, 3].map((index) =>
		candidate(packageMatch(`other-${String(index)}`, './x'), 0.4),
	)
	const ranked = [top, ...rivals]
	expect(
		selectExactMatchEntities({
			query: 'github pull request',
			matches: ranked.map((entry) => entry.match),
			rankedCandidates: ranked,
			hybridCandidates: ranked,
			jevOutcome: 'applied',
			jevScored: [
				scored(top, 3, 0.62),
				...rivals.map((entry) => scored(entry, 0, 0.2)),
			],
		}),
	).toEqual(['package:github#./pr/get-info'])
	expect(
		selectExactMatchEntities({
			query: 'github pull request',
			matches: ranked.map((entry) => entry.match),
			rankedCandidates: ranked,
			hybridCandidates: ranked,
			jevOutcome: 'applied',
			jevScored: [
				scored(top, 2, 0.95),
				...rivals.map((entry) => scored(entry, 2, 0.95)),
			],
		}),
	).toEqual([])
})

test('a Jev mark must cover the query words', () => {
	const planetscale = candidate(
		packageMatch('planetscale', './request'),
		0.6,
		'Run a SQL request',
	)
	const github = candidate(
		packageMatch('github', './pr/get-info'),
		0.5,
		'Get GitHub pull request info',
	)
	const ranked = [planetscale, github]
	expect(
		selectExactMatchEntities({
			query: 'github pull request',
			matches: ranked.map((entry) => entry.match),
			rankedCandidates: ranked,
			hybridCandidates: ranked,
			jevOutcome: 'applied',
			jevScored: [scored(planetscale, 3, 0.95), scored(github, 3, 0.9)],
		}),
	).toEqual(['package:github#./pr/get-info'])
})

test('a skipped Jev marks only a clear hybrid top hit that covers the query', () => {
	const calendar = candidate(
		packageMatch('google', './calendar'),
		0.8,
		'List and create Google Calendar events',
	)
	const runnerUp = candidate(packageMatch('notion', './pages'), 0.5)
	const close = candidate(packageMatch('notion', './pages'), 0.7)
	for (const jevOutcome of [
		'skipped-clear-winner',
		'skipped-small-pool',
	] as const) {
		expect(
			selectExactMatchEntities({
				query: 'calendar events',
				matches: [calendar.match, runnerUp.match],
				rankedCandidates: [calendar, runnerUp],
				hybridCandidates: [calendar, runnerUp],
				jevOutcome,
			}),
		).toEqual(['package:google#./calendar'])
	}
	expect(
		selectExactMatchEntities({
			query: 'calendar events',
			matches: [calendar.match, close.match],
			rankedCandidates: [calendar, close],
			hybridCandidates: [calendar, close],
			jevOutcome: 'skipped-clear-winner',
		}),
	).toEqual([])
	const repoLog = candidate(capabilityMatch('repoLog'), 0.9, 'Read a repo log')
	expect(
		selectExactMatchEntities({
			query: 'friction log factory',
			matches: [repoLog.match, runnerUp.match],
			rankedCandidates: [repoLog, runnerUp],
			hybridCandidates: [repoLog, runnerUp],
			jevOutcome: 'skipped-clear-winner',
		}),
	).toEqual([])
	expect(
		selectExactMatchEntities({
			query: 'calendar events',
			matches: [calendar.match, runnerUp.match],
			rankedCandidates: [calendar, runnerUp],
			hybridCandidates: [calendar, runnerUp],
			jevOutcome: 'skipped-plan',
		}),
	).toEqual([])
})

test('a one-result page still checks the hybrid runner-up', () => {
	const top = candidate(
		packageMatch('google', './calendar'),
		0.8,
		'List and create Google Calendar events',
	)
	const close = candidate(packageMatch('notion', './pages'), 0.7)
	expect(
		selectExactMatchEntities({
			query: 'calendar events',
			matches: [top.match],
			rankedCandidates: [top],
			hybridCandidates: [top, close],
			jevOutcome: 'skipped-clear-winner',
		}),
	).toEqual([])
})

test('query coverage accepts regular and irregular plurals and rejects unrelated words with a shared stem', () => {
	function exact(query: string, name: string, description: string) {
		const top = candidate(capabilityMatch(name), 0.9, description)
		return selectExactMatchEntities({
			query,
			matches: [top.match],
			rankedCandidates: [top],
			hybridCandidates: [top],
			jevOutcome: 'skipped-clear-winner',
		})
	}
	expect(
		exact(
			'list feedback statuses categories',
			'feedbackList',
			'List feedback with status and category',
		),
	).toEqual(['capability:feedbackList'])
	expect(
		exact('query sql databases', 'storageQuery', 'Run SQL against a database'),
	).toEqual(['capability:storageQuery'])
	expect(exact('build states', 'buildStats', 'Show build stats')).toEqual([])
})

test('exact-match detail gets its own budget unless the caller sets maxResponseSize', () => {
	expect(resolveExactMatchDetailBudget(undefined)).toEqual({
		maxChars: 8_000,
		countsTowardResponseSize: false,
	})
	expect(resolveExactMatchDetailBudget(4_000)).toEqual({
		maxChars: 2_000,
		countsTowardResponseSize: true,
	})
})
