import { expect, test } from 'vitest'

import { selectExactMatchEntities } from './search-exact-match.ts'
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

function candidate(match: SearchMatch, final: number): SearchCandidate {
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
		searchFields: [id],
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
		exactMatch: score >= 2.5 && confidence >= 0.8,
	}
}

test('every Jev-marked match gets full detail, any entity kind', () => {
	const emails = candidate(packageMatch('resend', './emails'), 0.6)
	const parent = candidate(packageMatch('resend'), 0.58)
	const capability = candidate(capabilityMatch('jobSchedule'), 0.5)
	const planetscale = candidate(packageMatch('planetscale', './request'), 0.4)
	const ranked = [emails, parent, capability, planetscale]
	expect(
		selectExactMatchEntities({
			matches: ranked.map((entry) => entry.match),
			rankedCandidates: ranked,
			jevOutcome: 'applied',
			jevScored: [
				scored(emails, 3, 0.9),
				scored(parent, 2, 0.9),
				scored(capability, 2.6, 0.85),
				scored(planetscale, 1, 0.95),
			],
		}),
	).toEqual(['package:resend#./emails', 'capability:jobSchedule'])
})

test('pool-wide confidence does not matter, only each item', () => {
	const top = candidate(packageMatch('github', './pr/get-info'), 0.5)
	const rivals = [1, 2, 3].map((index) =>
		candidate(packageMatch(`other-${String(index)}`, './x'), 0.4),
	)
	const ranked = [top, ...rivals]
	expect(
		selectExactMatchEntities({
			matches: ranked.map((entry) => entry.match),
			rankedCandidates: ranked,
			jevOutcome: 'applied',
			jevScored: [
				scored(top, 3, 0.82),
				...rivals.map((entry) => scored(entry, 0, 0.2)),
			],
		}),
	).toEqual(['package:github#./pr/get-info'])
	expect(
		selectExactMatchEntities({
			matches: ranked.map((entry) => entry.match),
			rankedCandidates: ranked,
			jevOutcome: 'applied',
			jevScored: [
				scored(top, 2, 0.95),
				...rivals.map((entry) => scored(entry, 2, 0.95)),
			],
		}),
	).toEqual([])
})

test('without Jev, only a clear hybrid winner gets full detail', () => {
	const top = candidate(packageMatch('google', './calendar'), 0.8)
	const second = candidate(packageMatch('notion', './pages'), 0.5)
	expect(
		selectExactMatchEntities({
			matches: [top.match, second.match],
			rankedCandidates: [top, second],
			jevOutcome: 'skipped-clear-winner',
		}),
	).toEqual(['package:google#./calendar'])
	const close = candidate(packageMatch('notion', './pages'), 0.75)
	expect(
		selectExactMatchEntities({
			matches: [top.match, close.match],
			rankedCandidates: [top, close],
			jevOutcome: 'skipped-clear-winner',
		}),
	).toEqual([])
})
