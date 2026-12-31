import { isUploadBuild } from '#universal/builds.ts'
import { checkCoverage } from '#universal/package-check-coverage.ts'
import type { readBuild } from '#start/server/builds'

export type BuildDetail = Awaited<ReturnType<typeof readBuild>>
export type BuildRun = BuildDetail['run']
export type BuildState = BuildRun['state']

const phaseNames: Record<string, string> = {
	startup: 'Startup',
	local_build: 'Local build',
	asset_upload: 'Upload assets',
	builder_upload: 'Upload',
	context_build: 'Context build',
	upload_sealed: 'Upload ready',
	upload_failed: 'Upload failed',
	publish_prepare: 'Set up publish',
	head: 'Resolve commit',
	retry: 'Retry delay',
	bundle: 'Bundle',
	docs: 'Documentation',
	skills: 'Skills',
	manifest: 'Manifest',
	lint: 'Lint',
	typecheck: 'Typecheck',
	source: 'Source files',
	metadata: 'Package metadata',
	dependencies: 'Dependencies & lint',
	checks_summary: 'Check results',
	checks_imports: 'Imports',
	prepare: 'Prepare',
	route: 'Select builder',
	clone: 'Clone',
	checks: 'Checks',
	checks_typecheck: 'Typecheck',
	checks_bundle: 'Bundle check',
	artifact_reuse_scan: 'Scan artifacts',
	artifact_build: 'Build artifacts',
	rebuild: 'Rebuild',
	dependents: 'Dependents',
	finish: 'Collect notices',
	publish: 'Publish',
	confirm: 'Verify commit',
	checks_failed: 'Checks failed',
	checks_passed: 'Checks passed',
	approval_required: 'Approval required',
	held_for_approval: 'Held for approval',
	deduped: 'Already published',
	superseded: 'Superseded',
	protected: 'Protected branch',
}

export const stateLabels: Record<BuildState, string> = {
	active: 'In progress',
	passed: 'Succeeded',
	failed: 'Failed',
	approval: 'Needs approval',
	cancelled: 'Cancelled',
	skipped: 'Skipped',
	finished: 'Finished',
}

export function phaseName(phase: string) {
	return phaseNames[phase] ?? phase.replaceAll('_', ' ')
}
export function statusLabel(run: BuildRun) {
	if (run.state === 'skipped' && run.progress?.phase === 'superseded')
		return 'Superseded'
	if (isUploadBuild(run.kind) && run.state === 'passed') return 'Ready'
	if (!run.active) return stateLabels[run.state]
	if (run.status === 'waitingForPause') return 'Pausing'
	if (run.progress?.phase === 'retry') return 'Retrying'
	if (run.status === 'unknown') return 'Pending'
	return run.status.slice(0, 1).toUpperCase() + run.status.slice(1)
}
export function buildRefLabel(ref: string) {
	return ref.startsWith('refs/tags/')
		? 'Tag ' + ref.slice('refs/tags/'.length)
		: ref.replace(/^refs\/heads\//, '')
}
export function duration(ms: number) {
	const m = Math.max(0, Math.round(ms))
	if (m < 1000) return m + ' ms'
	if (m < 60_000) return (m / 1000).toFixed(m < 10_000 ? 1 : 0) + ' s'
	if (m < 3_600_000)
		return Math.floor(m / 60_000) + 'm ' + Math.floor((m % 60_000) / 1000) + 's'
	return (
		Math.floor(m / 3_600_000) +
		'h ' +
		Math.floor((m % 3_600_000) / 60_000) +
		'm'
	)
}
export function elapsed(run: BuildRun, now: number) {
	const end = run.ended ? Date.parse(run.ended) : run.active ? now : null
	return end == null ? null : Math.max(0, end - Date.parse(run.created))
}

export function historySummary(runs: ReadonlyArray<BuildRun>) {
	const passed = runs.filter((r) => r.state === 'passed').length
	const decided = passed + runs.filter((r) => r.state === 'failed').length
	const times = runs
		.filter((r) => r.ended && (r.state === 'passed' || r.state === 'failed'))
		.map((r) => elapsed(r, 0)!)
		.sort((a, b) => a - b)
	const middle = Math.floor(times.length / 2)
	const median = times.length
		? (times[middle]! + times[Math.floor((times.length - 1) / 2)]!) / 2
		: null
	return { passed, decided, median }
}

// Long-running retries can exceed the typical run by several orders of
// magnitude. log1p keeps zero on the axis and uses one millisecond as the
// smallest unit. The middle tick is the exact inverse at half height.
export function durationScale(
	times: ReadonlyArray<number>,
	preferLog?: boolean,
) {
	const sorted = times.filter((ms) => ms > 0).sort((a, b) => a - b)
	const max = sorted.at(-1) ?? 1
	const typical = sorted[Math.floor((sorted.length - 1) / 2)] ?? max
	const skewed = sorted.length >= 3 && max >= 12 * typical
	const logarithmic = skewed && (preferLog ?? true)
	const limit = logarithmic ? Math.log1p(max) : max
	return {
		max,
		middle: logarithmic ? Math.expm1(limit / 2) : limit / 2,
		skewed,
		logarithmic,
		height(ms: number) {
			return (100 * (logarithmic ? Math.log1p(ms) : ms)) / limit
		},
	}
}

function retainedChecks({ result }: BuildDetail) {
	return result?.checks?.length ? result.checks : (result?.failed_checks ?? [])
}

export function checkResults(detail: BuildDetail) {
	const retained = retainedChecks(detail)
	if (!detail.run.active && detail.result?.checks?.length) return retained
	const checks = new Map<string, (typeof retained)[number]>()
	for (const event of detail.events) {
		if (event.phase === 'retry') checks.clear()
		for (const entry of event.output ?? []) {
			if (entry.check)
				checks.set(entry.check.kind, { ...entry.check, message: entry.message })
		}
	}
	for (const check of retained) checks.set(check.kind, check)
	return [...checks.values()]
}

const conclusions = new Set([
	'upload_sealed',
	'upload_failed',
	'checks_passed',
	'checks_failed',
	'held_for_approval',
	'approval_required',
	'superseded',
	'deduped',
	'protected',
])

type StageGroup = {
	key: string
	phase: string
	at: number
	events: BuildDetail['events']
	task?: 'started' | 'passed' | 'failed'
	batches?: { done: number; total: number }
	until?: number
}

function groupEvents(detail: BuildDetail) {
	const stages: Array<StageGroup> = []
	if (
		!isUploadBuild(detail.run.kind) &&
		(detail.events.length || detail.run.active)
	) {
		stages.push({
			key: 'start',
			phase: 'startup',
			at: Date.parse(detail.run.created),
			events: [],
		})
	}
	const tasks = new Map<string, StageGroup>()
	for (const event of detail.events) {
		if (event.phase === 'output') {
			for (const { batch } of event.output ?? []) {
				if (!batch) continue
				const task = tasks.get('checks_' + batch.kind)
				if (!task) continue
				task.batches ??= { done: 0, total: batch.total }
				task.batches.done++
			}
			continue
		}
		const last = stages.at(-1)
		if (event.phase === 'retry') {
			// A retry closes the failed attempt, including any in-flight checks.
			// Its backoff belongs to a separate row on the timeline.
			for (const task of tasks.values()) {
				task.until = Date.parse(event.at)
				task.task = 'failed'
			}
			tasks.clear()
			if (last && !last.task) last.task = 'failed'
		}
		const task =
			/^(checks_(?:typecheck|bundle|imports))_(started|passed|failed)$/.exec(
				event.phase,
			)
		const phase = task?.[1] ?? event.phase
		const status = task?.[2] as StageGroup['task']
		const open = tasks.get(phase)
		if (open && status && status !== 'started') {
			open.task = status
			open.until = Date.parse(event.at)
			open.events.push(event)
			tasks.delete(phase)
			continue
		}
		if (
			last &&
			!task &&
			(last.phase === event.phase ||
				conclusions.has(event.phase) ||
				event.phase === 'checks_summary')
		) {
			last.events.push(event)
			continue
		}
		const stage: StageGroup = {
			key: 's' + event.seq,
			phase,
			at: Date.parse(event.at),
			task: status,
			events: [event],
		}
		if (status === 'started') tasks.set(phase, stage)
		stages.push(stage)
	}
	return stages
}
function checkStage(stages: Array<StageGroup>, kind: string) {
	const relevant = stages.slice(
		Math.max(
			0,
			stages.findLastIndex(
				(s) =>
					s.phase === 'prepare' || s.phase === 'clone' || s.phase === 'retry',
			),
		),
	)
	const find = (...phases: Array<string>) =>
		relevant.findLast((s) => phases.includes(s.phase))
	const general = find('checks')
	if (kind === 'manifest' || kind === 'docs' || kind === 'skills')
		return find('metadata') ?? general ?? find('prepare', 'clone')
	if (kind === 'dependencies' || kind === 'lint')
		return find('dependencies') ?? general
	if (kind === 'typecheck') return find('checks_typecheck') ?? general
	if (kind === 'bundle')
		return find('checks_bundle', 'checks_imports')?.task === 'failed'
			? find('checks_bundle', 'checks_imports')
			: find('artifact_build', 'checks_bundle', 'checks_imports', 'checks')
	return general
}

function failedStage(detail: BuildDetail, stages: Array<StageGroup>) {
	const problem = checkResults(detail).find((check) => !check.ok)
	return (
		(problem && checkStage(stages, problem.kind)) ??
		stages.findLast((s) => s.task === 'failed') ??
		stages.at(-1)
	)
}
export function pipeline(detail: BuildDetail, now: number) {
	const { run } = detail
	const start = Date.parse(run.created)
	const total = Math.max(
		1,
		elapsed(run, now) ??
			Date.parse(detail.events.at(-1)?.at ?? run.created) - start,
	)
	const stages = groupEvents(detail)
	const failedChecks = new Set(
		checkResults(detail)
			.filter((c) => !c.ok)
			.map((c) => checkStage(stages, c.kind)),
	)
	const failure = run.state === 'failed' ? failedStage(detail, stages) : null
	return stages.map((stage, index) => {
		const last = index === stages.length - 1
		const until =
			stage.until ??
			(stage.task === 'started' ? start + total : stages[index + 1]?.at) ??
			start + total
		const offset = Math.min(
			100,
			Math.max(0, (100 * (stage.at - start)) / total),
		)
		const ms = Math.max(0, until - stage.at)
		const live =
			run.active && (stage.task === 'started' || (last && !stage.task))
		const state: BuildState =
			stage === failure || failedChecks.has(stage) || stage.task === 'failed'
				? 'failed'
				: live
					? 'active'
					: stage.task === 'passed'
						? 'passed'
						: stage.task === 'started' && run.state === 'cancelled'
							? 'cancelled'
							: last && !failure
								? run.state
								: stage.phase === 'finish' ||
									  stage.phase === 'startup' ||
									  stage.phase === 'retry'
									? 'finished'
									: 'passed'
		return {
			...stage,
			offset,
			width: Math.max(0, Math.min(100 - offset, (100 * ms) / total)),
			ms,
			live,
			state,
		}
	})
}

type Stage = ReturnType<typeof pipeline>[number]

// Pair repeated stages from the end. A failed retry early in this run
// shouldn't steal the successful attempt's comparison.
export function compareStages(stages: Array<Stage>, baseline: Array<Stage>) {
	const byPhase = new Map<string, Array<Stage>>()
	for (const stage of baseline) {
		const group = byPhase.get(stage.phase) ?? []
		group.push(stage)
		byPhase.set(stage.phase, group)
	}
	const pairs = new Map<string, Stage>()
	for (const stage of stages.toReversed()) {
		const previous = byPhase.get(stage.phase)?.pop()
		if (previous) pairs.set(stage.key, previous)
	}
	return { pairs, omitted: [...byPhase.values()].flat() }
}

export type BuildLine = {
	number: number
	text: string
	at: string | null
	stage: string | null
	label: string
	level: 'info' | 'error' | 'warn' | 'pass'
	checkIndex?: number
	executor?: boolean
	attemptId?: string
}

export function buildLines(detail: BuildDetail) {
	const { run, result, attempts } = detail
	const lines: Array<BuildLine> = []
	let number = 0
	const checks = checkResults(detail)
	const streamedChecks = new Set<number>()
	const hasOutput = detail.events.some((event) => event.outputLines)
	const retained = retainedChecks(detail)
	// Match by attempt and occurrence. Repeated console messages are real
	// lines, even when the final run log retains only the last 200.
	const streamed = new Map<string, Map<string, number>>()
	const logKey = (level: string, text: string) => level + '\n' + text
	const stages = groupEvents(detail)
	const last = stages.at(-1)
	const failed = failedStage(detail, stages)
	const diagnostics = new Set<string>()
	function append(
		text: string,
		options: Partial<Omit<BuildLine, 'text' | 'number'>> = {},
	) {
		const parts = text.split(/\r?\n/)
		for (const [index, part] of parts.entries())
			lines.push({
				number: ++number,
				...(options.executor ? { executor: true } : {}),
				...(options.attemptId ? { attemptId: options.attemptId } : {}),
				text: part,
				level: options.level ?? 'info',
				stage: options.stage ?? null,
				label: index === 0 ? (options.label ?? '') : '',
				at: index === 0 ? (options.at ?? null) : null,
				checkIndex: options.checkIndex,
			})
	}
	function appendCheck(
		check: { kind: string; ok: boolean; message: string },
		stage?: StageGroup,
		checkIndex?: number,
		at?: string,
	) {
		const coverage = checkCoverage(check)
		append(check.message, {
			label:
				{
					passed: 'PASS  ',
					failed: 'FAIL  ',
					skipped: 'SKIP  ',
					deferred: 'DEFER  ',
				}[coverage] + check.kind,
			stage: stage?.key,
			level:
				coverage === 'passed'
					? 'pass'
					: coverage === 'failed'
						? 'error'
						: 'info',
			checkIndex,
			at,
			executor: true,
		})
		if (!check.ok) diagnostics.add(check.message)
	}
	// Preserve arrival order and line numbers when concurrent tasks finish
	// in a different order than they started.
	const bySequence = new Map<number, StageGroup>()
	for (const stage of stages)
		for (const event of stage.events) bySequence.set(event.seq, stage)
	if (stages[0]?.phase === 'startup')
		append('Build requested.', {
			at: run.created,
			stage: 'start',
			label: 'Startup',
		})
	let current = stages[0]
	const retry = detail.events.findLast((e) => e.phase === 'retry')?.seq ?? 0
	for (const event of detail.events) {
		if (event.outputLines) {
			const upload = bySequence.get(event.seq)
			if (upload) current = upload
			if (!event.output) {
				if (upload)
					append(event.message, {
						label: phaseName(upload.phase),
						stage: upload.key,
						at: event.at,
					})
				number += event.outputLines - Number(!!upload)
			}
			for (const entry of event.output ?? []) {
				const { message, level, attemptId, check, batch } = entry
				if (batch) {
					const stage = stages.findLast(
						(s) =>
							s.phase === 'checks_' + batch.kind &&
							(s.events[0]?.seq ?? 0) < event.seq,
					)
					append(message, {
						label:
							(batch.kind === 'typecheck' ? 'Typecheck ' : 'Bundle ') +
							batch.index +
							'/' +
							batch.total,
						at: event.at,
						stage: (stage ?? current)?.key,
						executor: true,
						level: level === 'error' ? 'error' : 'pass',
					})
					continue
				}
				if (check) {
					const index =
						event.seq > retry
							? checks.findIndex(
									(c) =>
										c.kind === check.kind &&
										c.ok === check.ok &&
										c.message === message,
								)
							: -1
					if (index !== -1) streamedChecks.add(index)
					const stage = checkStage(
						stages.filter((s) => (s.events[0]?.seq ?? 0) < event.seq),
						check.kind,
					)
					appendCheck(
						{ ...check, message },
						stage ?? current,
						index === -1 ? undefined : index,
						event.at,
					)
					continue
				}
				if (attemptId) {
					const entries = streamed.get(attemptId) ?? new Map<string, number>()
					const key = logKey(level, message)
					entries.set(key, (entries.get(key) ?? 0) + 1)
					streamed.set(attemptId, entries)
				}
				append(message, {
					label:
						entry.source === 'artifact'
							? 'Artifact'
							: entry.source === 'builder' && level === 'log'
								? 'Builder'
								: level,
					at: event.at,
					stage: current?.key,
					executor: true,
					attemptId,
					level: level === 'error' || level === 'warn' ? level : 'info',
				})
			}
			continue
		}
		const stage = bySequence.get(event.seq)!
		current = stage
		if (event.phase.endsWith('_failed')) diagnostics.add(event.message)
		append(event.message, {
			at: event.at,
			stage:
				event.phase === 'checks_failed'
					? failed?.key
					: event.phase === 'checks_summary'
						? stages.findLast(
								(s) => s.phase === 'checks' && s.at <= Date.parse(event.at),
							)?.key
						: stage.key,
			label: conclusions.has(event.phase)
				? 'Result'
				: event.phase === 'checks_summary'
					? 'Checks'
					: phaseName(stage.phase),
			level: event.phase.endsWith('_failed')
				? 'error'
				: event.phase.endsWith('_passed') || event.phase === 'upload_sealed'
					? 'pass'
					: event.phase === 'protected' || event.phase === 'retry'
						? 'warn'
						: 'info',
		})
	}
	if (!stages.length && run.progress)
		append(run.progress.message, { label: phaseName(run.progress.phase) })
	const origin = result?.build_origin
	const route = stages.findLast((s) => s.phase === 'route')?.key
	for (const attempt of origin?.attempts ?? []) {
		append(
			[attempt.name ?? attempt.target, attempt.outcome, attempt.reason]
				.filter(Boolean)
				.join(' · '),
			{
				label: 'Builder',
				stage: route,
				level: attempt.reason ? 'warn' : 'info',
			},
		)
	}
	if (origin?.fell_back_to_cloud)
		append('Fell back to Kody cloud. ' + (origin.fallback_reason ?? ''), {
			label: 'Builder',
			stage: route,
			level: 'warn',
		})
	// Older attempts and any missing output still have a terminal fallback.
	function appendAttempts() {
		for (const [i, attempt] of attempts.entries()) {
			if (
				hasOutput &&
				attempts.length === 1 &&
				attempt.status === 'success' &&
				!attempt.error &&
				!attempt.logs.length
			)
				continue
			const label = 'Attempt ' + (i + 1)
			append(attempt.status, {
				label,
				at: attempt.started,
				level: attempt.status === 'error' ? 'error' : 'info',
			})
			const seen = streamed.get(attempt.id)
			for (const log of attempt.logs) {
				const key = logKey(log.level, log.message)
				const count = seen?.get(key) ?? 0
				if (count > 0) {
					seen!.set(key, count - 1)
					continue
				}
				append(log.message, {
					executor: true,
					attemptId: attempt.id,
					label: log.level,
					level:
						log.level === 'error'
							? 'error'
							: log.level === 'warn'
								? 'warn'
								: 'info',
				})
			}
			if (
				attempt.error &&
				attempt.error !== run.error &&
				!diagnostics.has(attempt.error) &&
				!checks.some((c) => !c.ok && attempt.error?.includes(c.message))
			) {
				append(attempt.error, { label, level: 'error' })
				diagnostics.add(attempt.error)
			}
		}
	}
	// The terminal result is public to package readers. A private streamed
	// diagnostic must not change which public lines exist, or their numbers.
	const publicDiagnostics = new Set(
		retained.filter((c) => !c.ok).map((c) => c.message),
	)
	for (const event of detail.events)
		if (event.phase.endsWith('_failed')) publicDiagnostics.add(event.message)
	function appendRetainedChecks() {
		for (const check of retained) {
			const index = checks.indexOf(check)
			if (index !== -1 && streamedChecks.has(index)) {
				// The same lines appear at their live positions above. Leave
				// these fallback slots for readers who cannot see the stream.
				number += check.message.split('\n').length
			} else {
				appendCheck(
					check,
					checkStage(stages, check.kind) ?? last,
					index === -1 ? undefined : index,
				)
			}
		}
	}
	// Preserve line numbers on older builds with no streamed output.
	if (!hasOutput) appendRetainedChecks()
	for (const notice of result?.notices ?? [])
		append(notice, { label: 'Notice', level: 'warn', stage: last?.key })
	function repeats(message: string) {
		return [...publicDiagnostics].some(
			(item) => item.length > 0 && message.includes(item),
		)
	}
	if (result?.message && !repeats(result.message)) {
		append(result.message, {
			label: 'Result',
			stage: failed?.key,
			level: run.state === 'failed' ? 'error' : 'info',
		})
		publicDiagnostics.add(result.message)
		diagnostics.add(result.message)
	}
	if (run.error && !repeats(run.error))
		append(run.error, {
			label: 'Result',
			stage: failed?.key,
			level: run.state === 'failed' ? 'error' : 'info',
		})
	if (hasOutput) appendRetainedChecks()
	if (!run.active) appendAttempts()
	return lines
}

// Only link compiler positions relative to the checked tree. An upload
// has no corresponding Git snapshot, even if its manifest matches a repo.
export function diagnosticLocation(run: BuildRun, text: string) {
	if (!run.repo || !run.commit || !/^[a-f0-9]{7,40}$/i.test(run.commit))
		return null
	const match =
		/^(?:\.\/)?([^:#?%\\\p{Cc}]+\.(?:[cm]?[jt]sx?|json|css)):(\d+):(\d+)\b/iu.exec(
			text.slice(0, 512).trimStart(),
		)
	if (!match) return null
	const path = match[1]!
	const line = Number(match[2])
	if (
		!Number.isSafeInteger(line) ||
		line < 1 ||
		path.split('/').some((part) => !part || part === '..' || part === '.')
	)
		return null
	return { repo: run.repo, commit: run.commit, path, line, position: match[0] }
}

export function logText(lines: ReadonlyArray<BuildLine>) {
	return lines
		.map((line) =>
			[line.at, line.label, line.text]
				.filter((part) => part != null && part !== '')
				.join('  '),
		)
		.join('\n')
}

export function searchLog(lines: ReadonlyArray<BuildLine>, query: string) {
	const term = query.toLowerCase()
	if (!term) return []
	const matches: Array<number> = []
	for (const [i, line] of lines.entries()) {
		if ((line.label + ' ' + line.text).toLowerCase().includes(term))
			matches.push(i)
	}
	return matches
}
