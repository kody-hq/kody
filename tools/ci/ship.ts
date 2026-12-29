import {
	releaseMain,
	reserveMain,
	eventsFor,
	manualMilestones,
	timelineFolder,
} from './ship-store.ts'
import { parseArgs } from 'node:util'
import { isExecutedDirectly } from '../node-runtime.ts'
import { checkCapacity, checkReadiness } from './ship-readiness.ts'
import { verifyRelease } from './ship-live.ts'
import {
	collectDeployEvents,
	collectEvents,
	pullDetails,
	summarizeTrip,
} from './ship-timeline.ts'

async function main() {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			id: { type: 'string' },
			pr: { type: 'string' },
			risk: { type: 'string' },
			'approved-head': { type: 'string' },
			at: { type: 'string' },
			target: { type: 'string' },
			page: { type: 'string' },
			expect: { type: 'string' },
			'reserved-until': { type: 'string' },
			'verified-commit': { type: 'string' },
			'verified-api-commit': { type: 'string' },
			'verified-api-deployment': { type: 'string' },
			'verified-worker-checkpoint': { type: 'string' },
			'verified-worker-versions': { type: 'string' },
			evidence: { type: 'string' },
		},
	})
	const [command] = positionals
	if (
		values.target !== undefined &&
		(command !== 'verify' || values.target !== 'api')
	)
		throw new Error(
			'Use --target api only with verify for an independent API Worker change.',
		)
	if (values.at && !/(Z|[+-]\d\d:\d\d)$/i.test(values.at))
		throw new Error('Use an event timestamp with its time zone.')
	const pr = Number(values.pr)
	const at = values.at ? new Date(values.at) : new Date()
	if (!Number.isFinite(at.getTime()) || at.getTime() > Date.now() + 1000)
		throw new Error('Use the original event time, including the time zone.')
	if (command === 'capacity') return checkCapacity(at.getTime())
	if (values.pr !== undefined && !(Number.isSafeInteger(pr) && pr > 0))
		throw new Error('Invalid PR number.')
	const journal = values.id ? eventsFor(timelineFolder(), values.id) : null
	if (command === 'start' || command === 'report' || command === 'mark') {
		if (!journal)
			throw new Error('Use --id with the same request ID across restarts.')
		if (command !== 'report') {
			const kind = command === 'start' ? 'request' : positionals[1]
			if (!kind || (command === 'mark' && !manualMilestones.includes(kind)))
				throw new Error(
					'Allowed milestones include ' + manualMilestones.join(', '),
				)
			if (
				kind === 'notified' &&
				!journal.events().some((e) => e.kind === 'live')
			)
				throw new Error('Verify the changed behavior first.')
			journal.record({ kind, at: at.toISOString(), pr: pr || undefined })
		}
		return { id: values.id, ...summarizeTrip(journal.events()) }
	}
	if (command === 'release') {
		if (!values.id)
			throw new Error('Pass the request ID that reserved this merge.')
		const expires = Date.parse(values['reserved-until'] ?? '')
		if (
			!Number.isFinite(expires) ||
			new Date(expires).toISOString() !== values['reserved-until']
		)
			throw new Error(
				'Pass the reservedUntil value from reserve as --reserved-until.',
			)
		return { released: releaseMain(timelineFolder(), values.id, expires) }
	}
	if (!pr) throw new Error('Pass --pr and the PR number.')
	if (command === 'ready' || command === 'reserve') {
		if (!values.risk || !['low', 'medium', 'high'].includes(values.risk))
			throw new Error('Classify the risk as low, medium or high.')
		if (command === 'reserve' && !values.id)
			throw new Error('Reserve with the ship request ID.')
		const expires =
			command === 'reserve'
				? reserveMain(timelineFolder(), values.id!)
				: undefined
		if (expires === null) {
			process.exitCode = 2
			return {
				state: 'Checking',
				reason: 'Another local agent is finishing its merge.',
			}
		}
		let keep = false
		try {
			const result = await checkReadiness(
				pr,
				values.risk === 'high',
				values['approved-head'],
			)
			if (result.state === 'Ready to ship') {
				if (expires && Date.now() >= expires)
					throw new Error('The reservation expired. Recheck before merging.')
				journal?.record({
					kind: 'ready',
					at: result.checkedAt,
					pr,
					commit: result.head,
					tree: result.tree,
				})
				keep = true
				return {
					...result,
					reservedUntil: expires ? new Date(expires).toISOString() : undefined,
				}
			}
			journal?.record({
				kind: result.state === 'Checking' ? 'checking' : 'blocked',
				outcome: result.reason,
				at: new Date().toISOString(),
				pr,
				commit: result.head,
			})
			process.exitCode = 2
			return result
		} finally {
			if (expires && !keep) releaseMain(timelineFolder(), values.id!, expires)
		}
	}
	if (command !== 'sync' && command !== 'verify')
		throw new Error(
			'Choose capacity, start, mark, ready, reserve, release, sync, verify or report.',
		)
	const details = await pullDetails(pr)
	if (command === 'sync') {
		const events: Array<Parameters<typeof summarizeTrip>[0][number]> = []
		await collectEvents(
			details,
			journal?.record ?? ((event) => events.push(event)),
			undefined,
			journal?.events(),
		)
		return {
			id: values.id,
			...summarizeTrip(
				journal?.events() ??
					events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
			),
		}
	}
	if (!details.merged_at || !details.merge_commit_sha)
		throw new Error('The PR has not merged.')
	if (
		!journal &&
		(values['verified-commit'] !== undefined ||
			values['verified-api-commit'] !== undefined ||
			values['verified-api-deployment'] !== undefined ||
			values['verified-worker-checkpoint'] !== undefined ||
			values['verified-worker-versions'] !== undefined ||
			values.evidence !== undefined)
	)
		throw new Error('Pass --id to record direct verification.')
	const result = await verifyRelease({
		pull: details,
		apiOnly: values.target === 'api',
		path: values.page,
		expected: values.expect,
		verifiedCommit: values['verified-commit'],
		verifiedApiCommit: values['verified-api-commit'],
		verifiedApiDeployment: values['verified-api-deployment'],
		verifiedWorkerCheckpoint: values['verified-worker-checkpoint'],
		verifiedWorkerVersions: values['verified-worker-versions'],
		evidence: values.evidence,
		async loadDeployTimings(servingCommits) {
			if (!journal) return
			try {
				await collectDeployEvents(
					{ ...details, servingCommits },
					journal.record,
					journal.events(),
				)
			} catch {
				console.error(
					'Could not load deployment timings. Run sync to recover them.',
				)
			}
		},
	})
	if (result.recordedAt && !result.apiCommit)
		journal?.record({
			pr,
			kind: 'released',
			at: result.recordedAt,
			commit: result.commit,
			tree: result.tree,
			run: Number(result.runId) || undefined,
		})
	if (result.state === 'Live') {
		journal?.record({
			kind: 'live',
			at: result.verifiedAt,
			observedAt: result.observedAt,
			pr,
			target: result.target,
			mergeCommit: result.merge,
			commit: result.commit,
			tree: result.tree,
			apiCommit: result.apiCommit,
			apiDeployment: result.apiDeployment,
			apiTree: result.apiTree,
			workerCheckpoint: result.workerCheckpoint,
			workerVersions: result.workerVersions,
			url: result.url,
			expected: result.expected,
			evidence: result.evidence,
		})
	} else process.exitCode = 2
	return result
}

if (isExecutedDirectly(import.meta.url)) {
	try {
		console.log(JSON.stringify(await main(), null, 2))
	} catch (error) {
		console.error(
			'Ship check could not confirm readiness or a live release.',
			error instanceof Error ? error.message : '',
		)
		process.exitCode = 1
	}
}
