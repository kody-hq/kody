import { expect, test } from 'vitest'
import {
	buildRecapMonthlyRollups,
	longestStreak,
	recapPackageKey,
	type RecapActivityRow,
} from './recap-rollups-build.ts'

function row(overrides: Partial<RecapActivityRow>): RecapActivityRow {
	return {
		orgId: 'org-1',
		actorUserId: 'person-1',
		eventType: 'execute',
		hour: '2026-12-03T10',
		packageId: '',
		entityId: '',
		count: 1,
		...overrides,
	}
}

function bySubject(rollups: ReturnType<typeof buildRecapMonthlyRollups>) {
	return new Map(
		rollups.map((rollup) => [
			`${rollup.subjectKind}:${rollup.subjectId}`,
			rollup,
		]),
	)
}

test('folds activity into one org row and one person row per month', () => {
	const rollups = bySubject(
		buildRecapMonthlyRollups({
			month: '2026-12',
			ownPackageNames: new Map(),
			rows: [
				row({ eventType: 'execute', count: 3 }),
				row({ eventType: 'search', count: 2, hour: '2026-12-04T09' }),
				row({ eventType: 'job_run', actorUserId: '', count: 5 }),
				row({ eventType: 'execute', hour: '2026-11-30T23', count: 9 }),
			],
		}),
	)
	expect([...rollups.keys()].sort()).toEqual(['org:org-1', 'user:person-1'])
	const org = rollups.get('org:org-1')!
	expect(org.counts.executes).toBe(3)
	expect(org.counts.searches).toBe(2)
	expect(org.counts.job_runs).toBe(5)
	const person = rollups.get('user:person-1')!
	expect(person.counts.executes).toBe(3)
	expect(person.counts.job_runs).toBe(0)
	// Automation (no actor) counts toward the org but not toward active days.
	expect(org.activeDays).toBe(2)
	expect(org.busiestDay).toBe('2026-12-03')
	expect(org.busiestDayEvents).toBe(3)
	expect(org.longestStreakDays).toBe(2)
})

test('names only packages the event org owns, top lists capped and ordered', () => {
	const ownPackageNames = new Map([
		[recapPackageKey('org-1', 'pkg-own'), 'my-tool'],
		[recapPackageKey('org-2', 'pkg-other'), 'someone-elses-tool'],
	])
	const rollups = bySubject(
		buildRecapMonthlyRollups({
			month: '2026-12',
			ownPackageNames,
			rows: [
				row({ eventType: 'package_export', packageId: 'pkg-own', count: 4 }),
				row({ eventType: 'package_export', packageId: 'pkg-other', count: 9 }),
				...['a', 'b', 'c', 'd', 'e', 'f'].map((slug, index) =>
					row({
						eventType: 'credential_connect',
						entityId: slug,
						count: index === 5 ? 3 : 1,
					}),
				),
			],
		}),
	)
	const top = rollups.get('user:person-1')!.top!
	expect(top.packages).toEqual([{ name: 'my-tool', count: 4 }])
	expect(top.integrations).toEqual([
		{ name: 'f', count: 3 },
		{ name: 'a', count: 1 },
		{ name: 'b', count: 1 },
		{ name: 'c', count: 1 },
		{ name: 'd', count: 1 },
	])
	expect(rollups.get('org:org-1')!.counts.package_runs).toBe(13)
	expect(rollups.get('org:org-1')!.counts.credentials_connected).toBe(8)
})

test('longest streak counts consecutive UTC days', () => {
	expect(longestStreak([])).toBe(0)
	expect(
		longestStreak([
			'2026-12-01',
			'2026-12-02',
			'2026-12-04',
			'2026-12-05',
			'2026-12-06',
		]),
	).toBe(3)
	expect(longestStreak(['2026-12-31', '2026-12-30'])).toBe(2)
})

test('a rollup holds only ids, dates, counts, and own names (privacy)', () => {
	const [rollup] = buildRecapMonthlyRollups({
		month: '2026-12',
		ownPackageNames: new Map(),
		rows: [row({ actorUserId: '' })],
	})
	expect(Object.keys(rollup!).sort()).toEqual(
		[
			'activeDays',
			'busiestDay',
			'busiestDayEvents',
			'counts',
			'longestStreakDays',
			'month',
			'subjectId',
			'subjectKind',
			'top',
		].sort(),
	)
	expect(rollup!.activeDays).toBe(0)
	expect(rollup!.busiestDay).toBeNull()
})
