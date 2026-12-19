// Run with bash docs/models/check.sh --replay. All inputs are local fixtures.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { createActor, type AnyStateMachine } from 'xstate'

import {
	environment,
	exportEnvelope,
} from '../../packages/backup-control-plane/backup-control-plane-test-support.ts'
import { BackupError } from '../../packages/backup-control-plane/backup-policy.ts'
import { awaitExportReady } from '../../packages/backup-control-plane/d1-export-api.ts'
import { buildPackageJobId } from '../../packages/shared/src/jobs/package-job-id.ts'
import { createD1JobsStore } from '../../packages/shared/src/jobs/store.ts'
import { ownerIdFromStored } from '../../packages/shared/src/owner-person-ids.ts'
import { applyAllMigrations } from '../../packages/worker/src/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '../../packages/worker/src/test-support/create-d1-from-sqlite.ts'
import { connectOauthDeviceState } from '../../packages/worker/client/routes/connect-oauth-device-state.ts'
import { loginState } from '../../packages/worker/client/routes/login-state.ts'
import { passwordResetState } from '../../packages/worker/client/routes/password-reset-state.ts'
import { twoFactorVerifyState } from '../../packages/worker/client/routes/two-factor-verify-state.ts'
import { usernameSignupState } from '../../packages/worker/client/routes/username-signup-state.ts'
import { sendUiEvent } from '../../packages/worker/client/ui-actor.ts'

type Observation = {
	action?: string
	state: Record<string, string | number | boolean>
}

function retry(machine: AnyStateMachine, delayedFirst: boolean) {
	const actor = createActor(machine).start()
	const observations: Array<Observation> = []
	let overlap = false
	function observe(action?: string) {
		const { value, context } = actor.getSnapshot()
		const message = context.data.message ?? 'none'
		// Only the new attempt's error can count as settled.
		const state = value === 'error' && message === 'second' ? 'settled' : value
		observations.push({ action, state: { state, message, overlap } })
	}
	try {
		if (machine === usernameSignupState) {
			actor.send({ type: 'CONFIRM_USERNAME', data: { message: 'Confirm' } })
		}
		const error = {
			type: 'RESPONSE_ERROR',
			data: { message: 'first' },
			requestId: 1,
		}
		actor.send({ type: 'SUBMIT', data: {}, requestId: 1 })
		actor.send(error)
		observe()
		actor.send({ type: 'SUBMIT', data: {}, requestId: 2 })
		observe('Retry')
		for (const action of delayedFirst
			? ['Delayed', 'Click']
			: ['Click', 'Delayed']) {
			if (action === 'Click') {
				overlap = sendUiEvent(actor, { type: 'SUBMIT', data: {}, requestId: 3 })
			} else {
				actor.send(error)
			}
			observe(action)
		}
		actor.send({
			type: 'RESPONSE_ERROR',
			data: { message: 'second' },
			requestId: 2,
		})
		observe('Reply')
		return observations
	} finally {
		actor.stop()
	}
}

function device(reset: boolean) {
	const actor = createActor(connectOauthDeviceState).start()
	const observations: Array<Observation> = []
	const view = {
		userCode: 'CODE',
		verificationUri: 'https://example.com',
		verificationUriComplete: null,
		expiresIn: 0,
	}
	const session = { ...view, sessionId: 'one', interval: 5 }
	function observe(action?: string) {
		observations.push({ action, state: { state: actor.getSnapshot().value } })
	}
	try {
		actor.send({ type: 'START', data: {}, requestId: 1 })
		actor.send({
			type: 'SESSION_OK',
			data: { session: { ...session, expiresIn: 1 } },
			requestId: 1,
		})
		observe()
		actor.send({ type: 'TICK', data: { session } })
		observe('Tick')
		actor.send({
			type: 'RESPONSE_ERROR',
			data: { message: 'Expired', view },
			requestId: 1,
		})
		observe('Expire')
		if (reset) {
			actor.send({ type: 'RESET', data: {} })
			actor.send({ type: 'START', data: {}, requestId: 2 })
			actor.send({
				type: 'SESSION_OK',
				data: { session: { ...session, sessionId: 'two' } },
				requestId: 2,
			})
			observe('Reset')
		}
		actor.send({ type: 'RESPONSE_OK', data: { view }, requestId: 1 })
		observe('Reply')
		return observations
	} finally {
		actor.stop()
	}
}

async function exportRun(final: 'complete' | 'active' | 'lost') {
	const observations: Array<Observation> = []
	const replies = [
		exportEnvelope('lost'),
		exportEnvelope('active', 'replacement'),
		exportEnvelope(final, 'replacement'),
	]
	let polls = 0
	let starts = 0
	let action: string | undefined
	function observe(phase: string, bookmark?: string) {
		const state: Observation['state'] = { phase, polls, starts }
		if (bookmark !== undefined) {
			state.bookmark = ['original', 'replacement'].indexOf(bookmark)
		}
		observations.push({ action, state })
	}
	try {
		const ready = await awaitExportReady(
			environment(),
			{ kind: 'pending', bookmark: 'original' },
			{
				maxPollAttempts: 2,
				maxExportRestarts: 1,
				fetcher: async (_url, init) => {
					// The next request reveals how the controller interpreted the last reply.
					const { current_bookmark: bookmark } = JSON.parse(
						String(init?.body),
					) as { current_bookmark?: string }
					if (bookmark === undefined) {
						observe('lost')
						action = 'Restart'
						starts++
					} else {
						observe('pending', bookmark)
						action = 'Poll'
						polls++
					}
					const response = replies.shift()
					assert.ok(response, 'unexpected export request')
					return response
				},
				sleep: async () => assert.fail('unexpected delay'),
			},
		)
		assert.equal(final, 'complete')
		observe(ready.kind, ready.bookmark)
	} catch (error) {
		if (!(error instanceof BackupError) || final === 'complete') throw error
		assert.equal(
			error.code,
			final === 'lost' ? 'export-restart-limit' : 'export-poll-limit',
		)
		observe(final === 'lost' ? 'lost' : 'pending')
		action = 'Stop'
		observe('limit')
	}
	assert.equal(replies.length, 0)
	return observations
}

// Exercise the same Jobs store methods as the Worker using a migrated
// in-memory database. No RPC, scheduler, or live job is required.
async function editJob(other: 'pause' | 'claim' | 'retry') {
	const sqlite = new DatabaseSync(':memory:')
	try {
		applyAllMigrations(
			sqlite,
			new URL('../../packages/jobs-worker/migrations/', import.meta.url),
		)
		const store = createD1JobsStore(createD1FromSqlite(sqlite))
		const userId = ownerIdFromStored('org-fixture')
		const key = { userId, jobId: buildPackageJobId('example', 'fixture') }
		const now = '2026-09-01T00:00:00.000Z'
		await store.insertJob({
			userId,
			callerContextJson: '{}',
			job: {
				version: 1,
				id: key.jobId,
				userId,
				name: 'fixture',
				sourceId: 'example-source',
				publishedCommit: null,
				storageId: 'job:example',
				schedule: { type: 'interval', every: '1h' },
				timezone: 'UTC',
				enabled: true,
				killSwitchEnabled: false,
				expiresAt: null,
				createdAt: now,
				updatedAt: now,
				nextRunAt: now,
				runCount: 0,
				successCount: 0,
				errorCount: 0,
			},
		})
		const read = async () => {
			const row = await store.getJobById(key)
			assert.ok(row)
			return row
		}
		function snapshot(row: Awaited<ReturnType<typeof read>>) {
			return {
				enabled: row.record.enabled,
				claim: row.claim_token !== null,
				retry: row.retry_scheduled_for !== null,
			}
		}
		const observations: Array<Observation> = [{ state: snapshot(await read()) }]
		const expected = await read()
		observations.push({ action: 'Read', state: snapshot(expected) })
		const edit = {
			userId,
			expected,
			callerContextJson: expected.callerContextJson,
		}
		if (other === 'pause') {
			assert.ok(
				await store.updateJobIfCurrent({
					...edit,
					job: { ...expected.record, enabled: false },
				}),
			)
		} else {
			const claimToken = 'fixture'
			assert.ok(
				await store.claimJob({ ...key, nowMs: Date.parse(now), claimToken }),
			)
			if (other === 'retry') {
				assert.ok(
					await store.retryClaimedJob({ ...key, claimToken, nextRunAt: now }),
				)
			}
		}
		observations.push({
			action: 'Concurrent',
			state: { other, ...snapshot(await read()) },
		})
		const applied = await store.updateJobIfCurrent({
			...edit,
			job: { ...expected.record, killSwitchEnabled: true },
		})
		const after = await read()
		assert.equal(applied, after.record.killSwitchEnabled)
		observations.push({
			action: 'Write',
			state: { applied, ...snapshot(after) },
		})
		return observations
	} finally {
		sqlite.close()
	}
}

const work = mkdtempSync(join(tmpdir(), 'kody-replay-'))
const trace = join(work, 'trace.json')
let runs = 0
let comparisons = 0
function check(
	label: string,
	model: string,
	observations: Array<Observation>,
	controls: Record<string, string>,
) {
	const [directory, spec] = model.split('/')
	writeFileSync(trace, JSON.stringify(observations))
	if (process.env.TRACE === '1')
		console.log(label, JSON.stringify(observations))
	for (const config of [spec, ...Object.keys(controls)]) {
		const run = spawnSync(
			'everystate',
			[
				'conform',
				'-json',
				'-trace',
				trace,
				'-config',
				config + '.cfg',
				spec + '.tla',
			],
			{
				cwd: join(import.meta.dirname, directory),
				encoding: 'utf8',
				timeout: 60_000,
				killSignal: 'SIGKILL',
			},
		)
		if (run.error) throw run.error
		const mismatch = controls[config]
		const detail = [label, config, run.stderr, run.stdout].join('\n')
		assert.equal(run.status, mismatch ? 20 : 0, detail)
		const result = JSON.parse(run.stdout) as {
			status: string
			ignored: number
			matched: number
			failed?: { observation: { action: string } }
		}
		assert.equal(result.ignored, 0, detail)
		assert.equal(result.status, mismatch ? 'mismatch' : 'conforms', detail)
		if (mismatch) {
			assert.equal(result.failed?.observation.action, mismatch, detail)
			// IgnoreFinalPoll must disagree at the last poll, never the first.
			assert.equal(
				result.matched,
				observations.findLastIndex((step) => step.action === mismatch),
				detail,
			)
		} else {
			assert.equal(result.matched, observations.length, detail)
		}
	}
	runs++
	comparisons += Object.keys(controls).length
	console.log(`OK ${label} (${spec}, ${observations.length} observations)`)
}

try {
	for (const other of ['pause', 'claim', 'retry'] as const) {
		const control = {
			pause: 'Reenable',
			claim: 'ClearClaim',
			retry: 'ForgetRetry',
		}[other]
		check('job edit after ' + other, 'job-edit/JobEdit', await editJob(other), {
			[control]: 'Write',
		})
	}
	for (const form of [
		loginState,
		usernameSignupState,
		passwordResetState,
		twoFactorVerifyState,
	]) {
		for (const delayedFirst of [true, false]) {
			check(
				`${form.id} ${delayedFirst ? 'reply' : 'click'} first`,
				'ui-feedback/FormRetry',
				retry(form, delayedFirst),
				{
					KeepPriorError: 'Retry',
					DoubleRetry: 'Click',
					ReplyAfterRetry: 'Delayed',
				},
			)
		}
	}
	check('expired view', 'ui-feedback/DeviceReply', device(false), {
		LoseTickRequest: 'Reply',
		FreezeTimerError: 'Reply',
	})
	check('next view', 'ui-feedback/DeviceReply', device(true), {
		OldPollAfterReset: 'Reply',
	})
	for (const final of ['complete', 'active', 'lost'] as const) {
		const control = {
			complete: 'IgnoreFinalPoll',
			active: 'ResetPolls',
			lost: 'ExtraRestart',
		}[final]
		check(
			'export ' + final,
			'backup-writes/ExportBudget',
			await exportRun(final),
			{
				ReuseBookmark: 'Restart',
				[control]: final === 'complete' ? 'Poll' : 'Stop',
			},
		)
	}
	console.log(
		`Replayed ${runs} runs and checked ${comparisons} negative controls with everystate.`,
	)
} finally {
	rmSync(work, { force: true, recursive: true })
}
