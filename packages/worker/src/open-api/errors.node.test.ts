import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	d1OverloadHeaderValue,
	transientOverloadHeader,
} from '@kody-internal/shared/d1-retry.ts'
import { expect, test } from 'vitest'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { PackageNameInputError } from '#worker/package-registry/package-name.ts'
import {
	CommunityActionError,
	CommunityForkInProgressError,
} from '#worker/community/errors.ts'
import { buildRepoSessionInactiveMessage } from '#worker/repo/repo-session-caller-error.ts'
import { TriggerEnablementError } from '#worker/enablements/trigger-enablement-error.ts'
import { ExecuteRateLimitedError } from '#mcp/execute-admission.ts'
import { AccountDeletionWritersActiveError } from '#worker/account/deletion-state.ts'
import {
	AuthorizationError,
	LivePersonRequiredError,
} from '#worker/authorization/authorize.ts'
import { wrapArtifactsGitHttpError } from '#worker/repo/artifacts-git-retry.ts'
import { consoleError } from '#worker/test-support/console-spies.ts'
import { AuthorizationUnavailableError } from '#worker/authorization/authorization-unavailable.ts'
import { QuarantinedInboundReplyError } from '#worker/email/quarantined-inbound-reply.ts'
import {
	publishComputeLimitMessage,
	uploadedBuildPersistLimitMessage,
} from '#worker/repo/isolated-runner-limit-message.ts'
import { DeadlineExceededError } from '@kody-internal/shared/with-deadline.ts'
import { RemoteRefNotConfirmedError } from '#worker/repo/remote-ref-not-confirmed-error.ts'
import {
	RepoChecksFailedError,
	RepoChecksPlatformError,
} from '#worker/repo/repo-checks-failed-error.ts'
import {
	ApiError,
	apiErrorResponse,
	computeLimitExceededMessage,
	serverRestartedMessage,
	toApiError,
	transientDatabaseUnavailableMessage,
} from './errors.ts'

test('ApiError.toBody redacts Kody credentials in error details', () => {
	const apiToken = `kody_at_${'a'.repeat(20)}_${'B'.repeat(43)}`
	const bootstrapCode = `kody_bc_${'b'.repeat(16)}_${'C'.repeat(32)}`

	const body = new ApiError({
		status: 400,
		code: 'invalid_request',
		message: 'Invalid details.',
		details: {
			credentials: [apiToken, { nested: `failed with ${bootstrapCode}` }],
		},
	}).toBody()

	expect(body.error.details).toEqual({
		credentials: [
			'kody_at_[redacted]',
			{ nested: 'failed with kody_bc_[redacted]' },
		],
	})
})

function artifactsGitHttpError(statusCode: number) {
	const error = new Error(
		`HTTP Error: ${statusCode} Internal Server Error`,
	) as Error & {
		code: string
		name: string
		data: { statusCode: number; statusMessage: string; response: string }
	}
	error.code = 'HttpError'
	error.name = 'HttpError'
	error.data = {
		statusCode,
		statusMessage: 'Internal Server Error',
		response: '',
	}
	return error
}

test('toApiError maps an outbound deadline to a retryable 503', () => {
	const error = toApiError(
		new Error('authorize failed', {
			cause: new DeadlineExceededError(
				'execution_context.authorize_run_call',
				150_000,
			),
		}),
	)
	expect(error).toMatchObject({ status: 503, code: 'internal_error' })
	expect(error.message).toContain('execution_context.authorize_run_call')
	expect(error.headers).toMatchObject({ 'Retry-After': '5' })
})

test('toApiError maps a quarantined inbound reply refusal to 409 quarantined_inbound_reply', () => {
	const refused = new QuarantinedInboundReplyError()
	expect(toApiError(refused)).toMatchObject({
		status: 409,
		code: 'quarantined_inbound_reply',
		message: refused.message,
	})
	const wrapped = new Error('Capability invocation failed.', {
		cause: refused,
	})
	expect(toApiError(wrapped)).toMatchObject({
		status: 409,
		code: 'quarantined_inbound_reply',
		message: refused.message,
	})
})

test('toApiError maps exhausted Artifacts git failures to 503 internal_error with report id details', () => {
	consoleError.mockImplementation(() => {})
	const remote =
		'https://x:secret@acct.artifacts.cloudflare.net/git/production/repo-1.git'
	const wrapped = wrapArtifactsGitHttpError({
		operation: 'git clone',
		remote,
		error: artifactsGitHttpError(500),
	})

	const apiError = toApiError(wrapped)

	expect(apiError).toMatchObject({
		status: 503,
		code: 'internal_error',
	})
	expect(apiError.message).toMatch(
		/^The package source could not be read after retries \(HTTP 5xx\)\. Report id: /,
	)
	expect(apiError.message).not.toMatch(/temporarily unavailable/i)
	expect(apiError.details).toEqual({
		report_id: expect.any(String),
		upstream_status_class: 'http_5xx',
		upstream_status: 500,
	})
	expect(apiError.message).not.toContain('secret')
	expect(apiError.message).not.toContain('artifacts.cloudflare.net')
	expect(apiError.message).not.toContain('HTTP Error')
	// Not a caller error — MCP api marks callerError from status < 500.
	expect(apiError.status).toBeGreaterThanOrEqual(500)
	expect(apiError.toBody()).toEqual({
		error: {
			code: 'internal_error',
			message: apiError.message,
			details: {
				report_id: expect.any(String),
				upstream_status_class: 'http_5xx',
				upstream_status: 500,
			},
		},
	})
	expect(consoleError).toHaveBeenCalledWith(
		expect.stringContaining('"message":"artifacts-git-unavailable"'),
	)
})

test('toApiError maps transient D1 unavailability to a retryable 503', () => {
	for (const message of [
		'D1_ERROR: Currently processing a long-running export',
		'D1_ERROR: D1 DB is overloaded. Requests queued for too long.',
		'internal error; reference = abc123def456ghi789jkl0mn',
	]) {
		const original = new Error(message)
		const apiError = toApiError(new Error('load failed', { cause: original }))

		expect(apiError).toMatchObject({
			status: 503,
			code: 'internal_error',
			message: transientDatabaseUnavailableMessage,
			headers: { 'Retry-After': '5' },
		})
		expect(apiError.message).not.toContain('D1')
		expect(apiError.message).not.toContain('reference')
		expect(apiError.headers[transientOverloadHeader]).toBe(
			message.includes('D1 DB is overloaded')
				? d1OverloadHeaderValue
				: undefined,
		)
	}
})

test('does not mark caller-supplied D1 overload text as transient', () => {
	const apiError = toApiError(
		new McpCallerError(
			'D1_ERROR: D1 DB is overloaded. Requests queued for too long.',
		),
	)
	expect(apiError.status).toBe(400)
	expect(apiError.headers[transientOverloadHeader]).toBeUndefined()
})

test('toApiError remaps exhausted artifact-rebuild D1 export wrappers to 503 (KODY-AP)', () => {
	const d1Export = new Error(
		'D1_ERROR: Currently processing a long-running export.',
		{ cause: new Error('Currently processing a long-running export.') },
	)
	const rebuildFailed = new Error(
		'Package source publish succeeded, but bundle artifact rebuild failed for source "source-1" at commit "commit-1". Succeeded: none. Failed: D1_ERROR: Currently processing a long-running export. Caused by: Currently processing a long-running export.. Re-run the publish capability to repair artifacts.',
		{ cause: d1Export },
	)
	const exhausted = new Error(
		`rebuildPublishedPackageArtifactsViaRepoSession could not recover after 5 transient platform error attempts: ${rebuildFailed.message}`,
		{ cause: rebuildFailed },
	)

	const apiError = toApiError(exhausted)
	expect(apiError).toMatchObject({
		status: 503,
		code: 'internal_error',
		message: transientDatabaseUnavailableMessage,
		headers: { 'Retry-After': '5' },
	})
	expect(apiError.cause).toBe(exhausted)
})

test('toApiError keeps non-transient internal failures as generic 500', () => {
	const original = new Error('unexpected storage corruption')
	const apiError = toApiError(original)

	expect(apiError).toMatchObject({
		status: 500,
		code: 'internal_error',
		message: 'Internal error. Retry later or report it if it persists.',
	})
	expect(apiError.cause).toBe(original)
	expect(getErrorMessage(apiError.cause)).toBe('unexpected storage corruption')
})

test('toApiError does not remap bare TimeoutError or source-recovery wraps as Artifacts git', () => {
	const bareTimeout = new Error('The operation timed out.')
	bareTimeout.name = 'TimeoutError'
	expect(toApiError(bareTimeout)).toMatchObject({
		status: 500,
		code: 'internal_error',
		message: 'Internal error. Retry later or report it if it persists.',
	})

	const oauthTimeout = new Error(
		'Token refresh failed for integration "google" with HTTP 503 (server_error).',
		{ cause: bareTimeout },
	)
	expect(toApiError(oauthTimeout)).toMatchObject({
		status: 500,
		code: 'internal_error',
		message: 'Internal error. Retry later or report it if it persists.',
	})

	const recovery = new Error(
		'packageGetGitRemote stopped by the production package source safety policy. Kody could not verify a restorable backup snapshot for source "source-1" at published commit "abc": Artifacts git clone failed for https://example.test/repo.git: HTTP Error: 500 Internal Server Error. Stop and report this source recovery problem instead of rebuilding or overwriting the package in place.',
		{
			cause: wrapArtifactsGitHttpError({
				operation: 'git clone',
				remote: 'https://example.test/repo.git',
				error: artifactsGitHttpError(500),
			}),
		},
	)
	expect(toApiError(recovery)).toMatchObject({
		status: 500,
		code: 'internal_error',
		message: 'Internal error. Retry later or report it if it persists.',
	})
})

test('toApiError maps a live-person denial to 403 naming the capability', () => {
	const apiError = toApiError(new LivePersonRequiredError('orgMemberUpdate'))

	expect(apiError).toMatchObject({
		status: 403,
		code: 'insufficient_scope',
		details: {
			capability: 'orgMemberUpdate',
			denial: 'live_person_required',
		},
	})
	expect(apiError.message).toContain('"orgMemberUpdate" needs a live person')
})

test('toApiError adds required_scope and mint_scopes to credential-scope denials', () => {
	const apiError = toApiError(
		new AuthorizationError({
			code: 'credential_scope',
			permission: 'package:write',
			orgId: null,
			resource: null,
			message: 'This credential is not scoped for package:write.',
			mintScopes: ['org:execute', 'package:write'],
		}),
	)

	expect(apiError).toMatchObject({
		status: 403,
		code: 'insufficient_scope',
		details: {
			required_permission: 'package:write',
			denial: 'credential_scope',
			required_scope: 'package:write',
			mint_scopes: ['org:execute', 'package:write'],
		},
	})
})

test('toApiError maps authorization_unavailable to a retryable 503, apart from a denial', () => {
	const apiError = toApiError(
		new AuthorizationUnavailableError({ cause: new Error('D1 down') }),
	)
	expect(apiError).toMatchObject({
		status: 503,
		code: 'authorization_unavailable',
		headers: { 'Retry-After': '30' },
	})
	expect(apiError.message).toContain('(authorization_unavailable)')
	expect(apiError.headers[transientOverloadHeader]).toBeUndefined()
})

test.each([
	[
		new Error('D1_ERROR: D1 DB is overloaded. Requests queued for too long.'),
		d1OverloadHeaderValue,
	],
	[
		new McpCallerError(
			'D1_ERROR: D1 DB is overloaded. Requests queued for too long.',
		),
		null,
	],
])(
	'marks authorization unavailability only for a trusted D1 overload: %s',
	(cause, marker) => {
		const error = new AuthorizationUnavailableError({ cause })
		const response = apiErrorResponse(toApiError(error))

		expect(response.status).toBe(503)
		expect(response.headers.get('Retry-After')).toBe('30')
		expect(response.headers.get('Cache-Control')).toBe('no-store')
		expect(response.headers.get(transientOverloadHeader)).toBe(marker)
	},
)

test('toApiError leaves role denials without mint scopes', () => {
	const apiError = toApiError(
		new AuthorizationError({
			code: 'missing_permission',
			permission: 'package:write',
			orgId: null,
			resource: null,
			message: 'Missing package:write. An org Owner can grant it.',
		}),
	)

	expect(apiError.details).toEqual({
		required_permission: 'package:write',
		denial: 'missing_permission',
	})
})

test('toApiError maps missing published-snapshot McpCallerError to a clear client error', () => {
	const apiError = toApiError(
		new McpCallerError(
			'Published snapshot for package "@danj/hey-email" at commit "abc" is missing and could not be recovered from the artifact repo. Republish the package to restore it.',
		),
	)

	expect(apiError).toMatchObject({
		status: 400,
		code: 'invalid_request',
		message: expect.stringContaining('Published snapshot'),
	})
	expect(apiError.code).not.toBe('internal_error')
	expect(apiError.message).not.toBe(
		'Internal error. Retry later or report it if it persists.',
	)
})

test('toApiError maps community action refusals to caller errors', () => {
	expect(
		toApiError(new CommunityActionError('Package not found.')),
	).toMatchObject({
		status: 404,
		code: 'not_found',
		message: 'Package not found.',
	})
	expect(
		toApiError(new CommunityActionError('Rate this package before forking.')),
	).toMatchObject({ status: 400, code: 'invalid_request' })
})

test('toApiError maps an in-progress community fork to a retryable 409 conflict', () => {
	const error = new CommunityForkInProgressError(null)
	const apiError = toApiError(error)
	expect(apiError).toMatchObject({
		status: 409,
		code: 'conflict',
		message: error.message,
		details: { retryable: true, retry_after_seconds: 15 },
		headers: { 'Retry-After': '15' },
	})
	expect(toApiError(new Error('fork failed', { cause: error }))).toMatchObject({
		status: 409,
		code: 'conflict',
	})
})

test('toApiError maps a published repo session refusal from Durable Object RPC to a 400 with its guidance', () => {
	// RPC rebuilds the thrown McpCallerError as a plain Error that keeps its name.
	const rpcError = Object.assign(
		new Error(buildRepoSessionInactiveMessage('session-1', 'published')),
		{ name: 'McpCallerError' },
	)
	const apiError = toApiError(rpcError, { operation: 'repoRunChecks' })
	expect(apiError).toMatchObject({
		status: 400,
		code: 'invalid_request',
		message: expect.stringContaining('Call repoOpenSession'),
	})
})

test('toApiError maps McpCallerError wrapping retryable D1 to a retryable 503', () => {
	const d1 = new Error('D1_ERROR: Currently processing a long-running export')
	const apiError = toApiError(
		new McpCallerError('Package preparation failed.', { cause: d1 }),
	)

	expect(apiError).toMatchObject({
		status: 503,
		code: 'internal_error',
		message: transientDatabaseUnavailableMessage,
		headers: { 'Retry-After': '5' },
	})
	expect(apiError.message).not.toContain('Package preparation')
})

test('toApiError does not treat caller text that echoes D1 markers as retryable', () => {
	const apiError = toApiError(
		new McpCallerError('Job "SQLITE_BUSY" was not found.'),
	)

	expect(apiError).toMatchObject({ status: 404, code: 'not_found' })
	expect(apiError.headers).not.toHaveProperty('Retry-After')
})

test('toApiError preserves wrapped package name guidance even when the input echoes a D1 marker', () => {
	const error = new PackageNameInputError('Invalid package name "SQLITE_BUSY".')
	expect(
		toApiError(new Error('Package lookup failed.', { cause: error })),
	).toMatchObject({
		status: 400,
		code: 'invalid_request',
		message: error.message,
	})
})

test('toApiError maps a bare Durable Object CPU or memory reset to a compute-limit 503, not a storage outage (KODY-CY)', () => {
	for (const message of [
		'Durable Object exceeded its CPU time limit and was reset.',
		"Durable Object's isolate exceeded its memory limit and was reset.",
	]) {
		const apiError = toApiError(
			new Error('publish failed', { cause: new Error(message) }),
		)
		expect(apiError).toMatchObject({
			status: 503,
			code: 'internal_error',
			message: computeLimitExceededMessage,
		})
		expect(apiError.message).not.toBe(transientDatabaseUnavailableMessage)
		expect(apiError.message).toContain('compute limit')
		expect(apiError.headers?.['Retry-After']).toBeUndefined()
	}
})

test('toApiError keeps D1-prefixed Durable Object resets on the storage message', () => {
	const apiError = toApiError(
		new Error(
			'D1_ERROR: Durable Object exceeded its CPU time limit and was reset.',
		),
	)
	expect(apiError).toMatchObject({
		status: 503,
		message: transientDatabaseUnavailableMessage,
	})
})

test('toApiError maps a bare deploy reset to a retryable server-restart 503', () => {
	const apiError = toApiError(
		new Error('Durable Object reset because its code was updated.'),
	)
	expect(apiError).toMatchObject({
		status: 503,
		code: 'internal_error',
		message: serverRestartedMessage,
		headers: { 'Retry-After': '5' },
	})
})

test('toApiError keeps the uploaded-build limit message when its cause is a raw reset', () => {
	const message = uploadedBuildPersistLimitMessage({
		distinctBuilds: 1,
		batch: [{ path: 'src/index.ts (module)', bytes: 1_024 }],
	})
	const apiError = toApiError(
		new McpCallerError(message, {
			cause: new Error(
				'Durable Object exceeded its CPU time limit and was reset.',
			),
		}),
	)
	expect(apiError).toMatchObject({ status: 400, code: 'invalid_request' })
	expect(apiError.message).toBe(message)
})

test.each([
	['credentials', 'declared credential stamp'],
	['notices', 'preparing publish notices'],
	['staging', 'staging the package files'],
	[null, 'could not confirm the publish step'],
	['bundle', 'bundle validation'],
] as const)(
	'toApiError keeps the publish limit and advice for step %s even with a raw reset cause',
	(step, label) => {
		const message = publishComputeLimitMessage(step)
		const apiError = toApiError(
			new McpCallerError(message, {
				cause: new Error(
					'Durable Object exceeded its CPU time limit and was reset.',
				),
			}),
		)
		expect(apiError).toMatchObject({
			status: 400,
			code: 'invalid_request',
		})
		expect(apiError.message).toBe(message)
		expect(apiError.message).toContain('exceeded a Kody compute limit')
		expect(apiError.message).toContain(label)
		if (step === 'bundle') expect(apiError.message).toContain('kody dev check')
		else expect(apiError.message).not.toContain('kody dev check')
	},
)

test('toApiError maps an unconfirmed publish push to 409 publish_not_applied', () => {
	const notApplied = new RemoteRefNotConfirmedError({
		ref: 'refs/heads/main',
		expectedCommit: 'b'.repeat(40),
		observedCommit: 'a'.repeat(40),
	})
	const error = toApiError(new Error('rpc wrapper', { cause: notApplied }))
	expect(error.status).toBe(409)
	expect(error.code).toBe('publish_not_applied')
	expect(error.message).toBe(notApplied.message)
	expect(error.details).toEqual({
		published: false,
		retry_safe: true,
		ref: 'refs/heads/main',
		expected_commit: 'b'.repeat(40),
		observed_commit: 'a'.repeat(40),
		status_capability: 'repoGetSession',
	})
})

test('toApiError maps a publish_not_applied error rebuilt by Durable Object RPC (name and message only)', () => {
	const original = new RemoteRefNotConfirmedError({
		ref: 'refs/heads/main',
		expectedCommit: 'b'.repeat(40),
		observedCommit: 'a'.repeat(40),
	})
	const overRpc = new Error(original.message)
	overRpc.name = original.name
	const error = toApiError(overRpc)
	expect(error.code).toBe('publish_not_applied')
	expect(error.details).toMatchObject({
		ref: 'refs/heads/main',
		expected_commit: 'b'.repeat(40),
		observed_commit: 'a'.repeat(40),
	})
})

test('toApiError reports an unreadable confirm (no observed ref) as an unknown ref state, not a rejected publish', () => {
	const original = new RemoteRefNotConfirmedError({
		ref: 'refs/heads/main',
		expectedCommit: 'b'.repeat(40),
		observedCommit: null,
	})
	const overRpc = new Error(original.message)
	overRpc.name = original.name
	const error = toApiError(overRpc)
	expect(error.status).toBe(503)
	expect(error.code).toBe('internal_error')
	expect(error.details).toMatchObject({
		published_commit_moved: false,
		ref_state: 'unknown',
	})
})

test('toApiError reports a profile denial as profile_grant, not insufficient_scope', () => {
	const message =
		'Profile "helper" was not granted secret:use on credential "notes-api-key".'
	const apiError = toApiError(
		new AuthorizationError({
			code: 'profile_grant',
			permission: 'secret:use',
			orgId: null,
			resource: null,
			message,
		}),
	)
	expect(apiError).toMatchObject({
		status: 403,
		code: 'profile_grant',
		message,
		details: { required_permission: 'secret:use', denial: 'profile_grant' },
	})
	expect(apiError.details).not.toHaveProperty('mint_scopes')
	expect(
		toApiError(
			new AuthorizationError({
				code: 'profile_inactive',
				permission: 'secret:use',
				orgId: null,
				resource: null,
				message: 'Profile "helper" is revoked.',
			}),
		),
	).toMatchObject({ status: 403, code: 'profile_inactive' })
})

test('toApiError keeps RPC-rebuilt AuthorizationError as 403 with profile_grant', () => {
	const profileMessage =
		'This version imports @acme/github, which the publishing profile cannot run. Profile "status-board-runtime" was not granted package:execute on package @acme/github.'
	const rpcProfileDenial = Object.assign(new Error(profileMessage), {
		name: 'AuthorizationError',
	})
	expect(toApiError(rpcProfileDenial)).toMatchObject({
		status: 403,
		code: 'profile_grant',
		message: profileMessage,
		details: {
			required_permission: 'package:execute',
			denial: 'profile_grant',
		},
	})

	const wrapped = new McpCallerError(
		`Failed while checking and recording the source commit: ${profileMessage}`,
		{ cause: rpcProfileDenial },
	)
	expect(toApiError(wrapped)).toMatchObject({
		status: 403,
		code: 'profile_grant',
		message: wrapped.message,
		details: {
			required_permission: 'package:execute',
			denial: 'profile_grant',
		},
	})

	const inactiveMessage =
		'This version imports @acme/github, which the publishing profile cannot run. Profile "status-board-runtime" is revoked, so it cannot use package:execute on package @acme/github.'
	const rpcInactive = Object.assign(new Error(inactiveMessage), {
		name: 'AuthorizationError',
	})
	expect(toApiError(rpcInactive)).toMatchObject({
		status: 403,
		code: 'profile_inactive',
		message: inactiveMessage,
		details: {
			required_permission: 'package:execute',
			denial: 'profile_inactive',
		},
	})

	const appProfileMessage =
		'This version imports @acme/github, which the publishing profile cannot run. Package app profile "status-board" (prof_1) was not granted package:execute on package @acme/github.'
	expect(
		toApiError(
			Object.assign(new Error(appProfileMessage), {
				name: 'AuthorizationError',
			}),
		),
	).toMatchObject({
		status: 403,
		code: 'profile_grant',
		message: appProfileMessage,
		details: {
			required_permission: 'package:execute',
			denial: 'profile_grant',
		},
	})

	const scopeMessage =
		'This version imports @acme/github, which the publishing profile cannot run. This credential is not scoped for package:execute on package @acme/github.'
	const rpcScopeDenial = Object.assign(new Error(scopeMessage), {
		name: 'AuthorizationError',
	})
	expect(toApiError(rpcScopeDenial)).toMatchObject({
		status: 403,
		code: 'insufficient_scope',
		message: scopeMessage,
	})
})

test('toApiError maps a deletion refused by active writes to a retryable 409 naming the holders', () => {
	const error = new AccountDeletionWritersActiveError(
		1,
		[{ holder: 'packagePublish', acquiredAt: '2099-01-01 00:00:00' }],
		Date.UTC(2099, 0, 1, 0, 0, 30),
	)
	expect(toApiError(error)).toMatchObject({
		status: 409,
		code: 'account_writes_active',
		message: expect.stringContaining(
			'Held by: packagePublish (started 30s ago).',
		),
		details: {
			active_writes: 1,
			held_by: [
				{ holder: 'packagePublish', acquired_at: '2099-01-01 00:00:00' },
			],
			retryable: true,
		},
	})
})

test('the execute runaway brake answers 429 with Retry-After, not a server error', () => {
	const brake = new ExecuteRateLimitedError({
		limitPerMinute: 300,
		retryAfterMs: 12_300,
	})
	const apiError = toApiError(new Error('execute failed', { cause: brake }))
	expect(apiError.status).toBe(429)
	expect(apiError.headers).toEqual({ 'Retry-After': '13' })
	expect(apiError.toBody()).toEqual({
		error: {
			code: 'rate_limited',
			message: brake.message,
			details: { code: 'execute_rate_limited', retryAfterSeconds: 13 },
		},
	})
})

test('toApiError keeps a trigger refusal reason in details', () => {
	const error = toApiError(
		new TriggerEnablementError(
			'email_approval_required',
			'Subscription "email.message.received" runs only for a sender you approve.',
		),
	)
	expect(error.status).toBe(400)
	expect(error.toBody()).toEqual({
		error: {
			code: 'invalid_request',
			message:
				'Subscription "email.message.received" runs only for a sender you approve.',
			details: { code: 'email_approval_required' },
		},
	})
})

test('toApiError maps RepoChecksFailedError (live and RPC shapes) to 400 invalid_request while keeping RepoChecksPlatformError 500', () => {
	const live = toApiError(
		new RepoChecksFailedError('README.md is missing an Intent section.'),
	)
	expect(live).toMatchObject({
		status: 400,
		code: 'invalid_request',
		message: 'README.md is missing an Intent section.',
	})

	const rpcFlattened = toApiError(
		new Error('RepoChecksFailedError: publish:bundle: unresolved import'),
	)
	expect(rpcFlattened).toMatchObject({
		status: 400,
		code: 'invalid_request',
		message: 'publish:bundle: unresolved import',
	})

	const wrapped = toApiError(
		new Error('stub sync failed', {
			cause: new RepoChecksFailedError('package.json invalid'),
		}),
	)
	expect(wrapped).toMatchObject({
		status: 400,
		code: 'invalid_request',
		message: 'package.json invalid',
	})

	const platform = toApiError(
		new RepoChecksPlatformError('Publish checks could not finish.'),
	)
	expect(platform).toMatchObject({
		status: 500,
		code: 'internal_error',
	})
})
