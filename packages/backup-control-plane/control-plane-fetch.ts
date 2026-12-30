import { assertBackupDay } from '@kody-internal/shared/backup-staging.ts'

import {
	accessForbiddenResponse,
	assertSameOriginMutation,
	verifyAccessJwt,
} from './access-auth.ts'
import { BackupError, errorCode, safeLog } from './backup-policy.ts'
import type { BackupEnvironment } from './backup-types.ts'
import {
	htmlResponse,
	renderDashboard,
	renderMailboxForm,
	renderRollback,
	renderPacedDrillStatusPage,
	renderMessagePage,
	renderRestoreAlreadyStartedPage,
	renderRestorePreparePage,
	renderRestoreStatusPage,
	renderSealStatusPage,
} from './control-plane-ui.ts'
import {
	restoreWorkflowInstanceId,
	validateSealedDayForRestore,
} from './production-restore.ts'
import {
	issueRestoreConfirmToken,
	verifyRestoreConfirmToken,
} from './restore-confirm-token.ts'
import {
	dayFromPacedDrillRunId,
	latestPacedSealedDay,
	requirePacedSealedDay,
	pacedDrillRunId,
	readPacedDrillProgress,
} from './paced-restore-drill.ts'
import {
	dayFromSealWorkflowInstanceId,
	describeSealStatus,
	sealDayWorkflowInstanceId,
	sealStatusResponseStatus,
} from './seal-day-run.ts'
import { handleDrOpsMaintenanceRequest } from './dr-ops-maintenance.ts'
import { enqueueWorkflow } from './workflow-trigger.ts'
import { restoreRequest, restoreEndpoint } from './restore-client.ts'
import {
	ledgerStatus,
	prepareRollback,
	executeRollback,
} from './worker-rollback.ts'
import { mediaType } from '@kody-internal/shared/media-type.ts'

async function readForm(request: Request): Promise<URLSearchParams> {
	const contentType = mediaType(request.headers.get('content-type'))
	if (contentType === 'application/x-www-form-urlencoded') {
		return new URLSearchParams(await request.text())
	}
	if (contentType === 'multipart/form-data') {
		const form = await request.formData()
		const params = new URLSearchParams()
		for (const [key, value] of form.entries()) {
			if (typeof value === 'string') params.set(key, value)
		}
		return params
	}
	return new URLSearchParams(await request.text())
}

function seeOther(location: string): Response {
	return new Response(null, {
		status: 303,
		headers: {
			location,
			'cache-control': 'no-store',
		},
	})
}

function requireDay(value: string | null): string {
	if (value === null || value.trim().length === 0) {
		throw new BackupError('invalid-day', 'day is required')
	}
	const day = value.trim()
	try {
		assertBackupDay(day)
	} catch {
		throw new BackupError('invalid-day', 'day must be YYYY-MM-DD')
	}
	return day
}

async function handleAuthenticated(
	request: Request,
	env: BackupEnvironment,
): Promise<Response> {
	const url = new URL(request.url)
	const path = url.pathname

	if (request.method === 'GET' && path === '/') {
		return htmlResponse(await renderDashboard(env))
	}

	if (request.method === 'GET' && path === '/ledger-status') {
		const reader =
			url.searchParams.get('only') === 'new'
				? { ...env, DR_LEDGER_KEY: '' }
				: env
		return Response.json(await ledgerStatus(reader), {
			headers: { 'cache-control': 'no-store' },
		})
	}

	if (request.method === 'GET' && path === '/seal-status') {
		const id = url.searchParams.get('id')
		if (!id) {
			return htmlResponse(
				renderMessagePage('Seal status', 'Missing workflow id.', {
					danger: true,
				}),
				400,
			)
		}
		const day = dayFromSealWorkflowInstanceId(id)
		if (day === null) {
			return htmlResponse(
				renderMessagePage('Seal status', 'Unknown seal workflow id.', {
					danger: true,
				}),
				400,
			)
		}
		try {
			const instance = await env.SEAL_WORKFLOW.get(id)
			const status = await instance.status()
			const view = describeSealStatus({
				status: status.status,
				error: status.error,
				output: status.output,
			})
			return htmlResponse(
				renderSealStatusPage({ day, instanceId: id, view }),
				sealStatusResponseStatus(view),
			)
		} catch (error) {
			return htmlResponse(
				renderMessagePage(
					'Seal status',
					`Unable to read workflow status: ${error instanceof Error ? error.message : 'unknown error'}`,
					{ danger: true },
				),
				404,
			)
		}
	}

	if (request.method === 'GET' && path === '/paced-drill-status') {
		const runId = url.searchParams.get('id') ?? ''
		const progress = await readPacedDrillProgress(env, runId)
		if (progress === null) {
			return htmlResponse(
				renderPacedDrillStatusPage({
					runId,
					day: dayFromPacedDrillRunId(runId) ?? '',
					status: 'running',
					updatedAt: 'not yet, the run is queued',
					sources: [],
				}),
			)
		}
		return htmlResponse(renderPacedDrillStatusPage(progress))
	}

	if (request.method === 'GET' && path === '/restore-status') {
		const id = url.searchParams.get('id')
		if (!id) {
			return htmlResponse(
				renderMessagePage('Restore status', 'Missing workflow id.', {
					danger: true,
				}),
				400,
			)
		}
		try {
			const instance = await env.RESTORE_WORKFLOW.get(id)
			const status = await instance.status()
			const output =
				'output' in status ? (status as { output?: unknown }).output : undefined
			return htmlResponse(
				renderRestoreStatusPage({
					instanceId: id,
					status: status.status,
					progress:
						output && typeof output === 'object' ? (output as never) : null,
				}),
			)
		} catch (error) {
			return htmlResponse(
				renderMessagePage(
					'Restore status',
					`Unable to read workflow status: ${error instanceof Error ? error.message : 'unknown error'}`,
					{ danger: true },
				),
				404,
			)
		}
	}

	if (request.method !== 'POST') {
		return htmlResponse(
			renderMessagePage('Not found', 'Unknown route.', { danger: true }),
			404,
		)
	}

	assertSameOriginMutation(request)
	const form = await readForm(request)

	switch (path) {
		case '/actions/rollback/prepare':
		case '/actions/rollback/execute': {
			try {
				if (path.endsWith('/prepare')) {
					const plan = await prepareRollback(env)
					return htmlResponse(
						renderRollback(
							plan,
							await issueRestoreConfirmToken(
								env,
								'workers:' + JSON.stringify(plan),
							),
						),
					)
				}
				const completed = await executeRollback(env, form)
				return htmlResponse(
					renderMessagePage('Worker rollback complete', completed.join(', ')),
				)
			} catch (error) {
				return htmlResponse(
					renderMessagePage(
						'Worker rollback stopped',
						error instanceof Error
							? error.message
							: 'Unable to verify rollback.',
						{ danger: true },
					),
					409,
				)
			}
		}
		case '/actions/seal-day': {
			const day = requireDay(form.get('day'))
			const instanceId = sealDayWorkflowInstanceId(day)
			await enqueueWorkflow(env.SEAL_WORKFLOW, instanceId, { day })
			safeLog({
				event: 'ui-seal-day',
				status: 'success',
				day,
				instanceId,
			})
			const location = new URL('/seal-status', request.url)
			location.searchParams.set('id', instanceId)
			return seeOther(location.toString())
		}
		case '/actions/run-paced-drill': {
			const now = new Date()
			const requestedDay = form.get('day')?.trim() ?? ''
			const day = requestedDay
				? await requirePacedSealedDay(env, requireDay(requestedDay))
				: await latestPacedSealedDay(env, now)
			const runId = pacedDrillRunId(day, now)
			await enqueueWorkflow(env.PACED_DRILL_WORKFLOW, runId, { runId, day })
			safeLog({
				event: 'ui-run-paced-drill',
				status: 'success',
				day,
				instanceId: runId,
			})
			const location = new URL('/paced-drill-status', request.url)
			location.searchParams.set('id', runId)
			return seeOther(location.toString())
		}
		case '/actions/mailbox/prepare':
		case '/actions/mailbox/execute': {
			const id = form.get('id') ?? ''
			const status = await (await env.RESTORE_WORKFLOW.get(id)).status()
			const output = status.output as
				| { day: string; phase: string; storeRestoreComplete: boolean }
				| undefined
			if (
				status.status !== 'complete' ||
				output?.phase !== 'complete' ||
				!output.storeRestoreComplete
			)
				throw new BackupError(
					'mailbox-before-stores',
					'Complete the store restore first.',
				)
			const day = requireDay(output.day)
			const scope = 'mailbox:' + id + ':' + day
			let body: Record<string, unknown> = {
				owners: 'all-from-index',
				conflictPolicy: 'refuse',
			}
			let progress: string | undefined
			if (path.endsWith('/execute')) {
				await verifyRestoreConfirmToken(env, {
					day: scope,
					expiresAt: form.get('expiresAt') ?? '',
					token: form.get('token') ?? '',
				})
				if (form.get('typedDatabaseName') !== env.SOURCE_DATABASE_NAME)
					throw new BackupError(
						'restore-name-mismatch',
						'Incorrect database name.',
					)
				body = JSON.parse(form.get('request') ?? '{}')
				const response = await restoreRequest(env, '/mailbox', { ...body, day })
				const result = (await response.json()) as {
					done: boolean
					verified: boolean
					nextCursor?: string
				}
				progress = JSON.stringify(result, null, 2)
				if (!response.ok || result.done || !result.nextCursor) {
					const verified = response.ok && result.done && result.verified
					return htmlResponse(
						renderMessagePage(
							'Mailbox import',
							verified
								? 'Import verified.'
								: 'Import stopped. Check the response before resuming.',
							{ danger: !verified, details: progress },
						),
						verified ? 200 : 409,
					)
				}
				body.cursor = result.nextCursor
			}
			return htmlResponse(
				renderMailboxForm({
					id,
					day,
					token: await issueRestoreConfirmToken(env, scope),
					request: JSON.stringify(body, null, 2),
					progress,
				}),
			)
		}
		case '/actions/restore/prepare': {
			restoreEndpoint(env)
			const day = requireDay(form.get('day'))
			const validated = await validateSealedDayForRestore(env, day)
			const token = await issueRestoreConfirmToken(env, day)
			safeLog({
				event: 'ui-restore-prepare',
				status: 'success',
				day,
				manifestKey: validated.fullManifestKey,
			})
			return htmlResponse(
				renderRestorePreparePage({
					day,
					sourceDatabaseName: env.SOURCE_DATABASE_NAME,
					pacedSourceNames: validated.pacedSources.map((source) => source.name),
					token,
				}),
			)
		}
		case '/actions/restore/execute': {
			const day = requireDay(form.get('day'))
			const expiresAt = form.get('expiresAt') ?? ''
			const confirmToken = form.get('confirmToken') ?? ''
			const typedDatabaseName = form.get('typedDatabaseName') ?? ''
			await verifyRestoreConfirmToken(env, {
				day,
				expiresAt,
				token: confirmToken,
			})
			if (typedDatabaseName !== env.SOURCE_DATABASE_NAME) {
				throw new BackupError(
					'restore-name-mismatch',
					'typed database name does not match SOURCE_DATABASE_NAME',
				)
			}
			const instanceId = restoreWorkflowInstanceId(day, expiresAt)
			try {
				await env.RESTORE_WORKFLOW.create({
					id: instanceId,
					params: {
						day,
						requestedAt: new Date().toISOString(),
					},
				})
			} catch {
				let existing = false
				try {
					await env.RESTORE_WORKFLOW.get(instanceId)
					existing = true
				} catch {
					existing = false
				}
				if (existing) {
					safeLog({
						event: 'ui-restore-execute',
						status: 'failure',
						day,
						instanceId,
						errorCode: 'restore-already-started',
					})
					return htmlResponse(renderRestoreAlreadyStartedPage(instanceId), 409)
				}
				throw new BackupError(
					'restore-workflow-create-failed',
					'failed to start production restore workflow',
					true,
				)
			}
			safeLog({
				event: 'ui-restore-execute',
				status: 'success',
				day,
				instanceId,
			})
			return htmlResponse(
				renderRestoreStatusPage({
					instanceId,
					status: 'queued',
					progress: null,
				}),
			)
		}
		default:
			return htmlResponse(
				renderMessagePage('Not found', 'Unknown action.', { danger: true }),
				404,
			)
	}
}

export async function handleControlPlaneFetch(
	request: Request,
	env: BackupEnvironment,
	fetcher: typeof fetch = fetch,
): Promise<Response> {
	const drOpsResponse = await handleDrOpsMaintenanceRequest(request, env)
	if (drOpsResponse) return drOpsResponse

	try {
		await verifyAccessJwt(env, request, fetcher)
	} catch (error) {
		safeLog({
			event: 'ui-auth-rejected',
			status: 'failure',
			errorCode: errorCode(error),
		})
		return accessForbiddenResponse(error)
	}

	try {
		return await handleAuthenticated(request, env)
	} catch (error) {
		safeLog({
			event: 'ui-action-failure',
			status: 'failure',
			errorCode: errorCode(error),
		})
		if (error instanceof BackupError && error.code === 'csrf-rejected') {
			return accessForbiddenResponse(error)
		}
		return htmlResponse(
			renderMessagePage(
				'Action failed',
				error instanceof Error ? error.message : 'unexpected error',
				{
					danger: true,
					details: error instanceof BackupError ? error.code : undefined,
				},
			),
			error instanceof BackupError ? 400 : 500,
		)
	}
}
