import type { ErrorEvent } from '@sentry/core'
import { expect, test } from 'vitest'
import {
	buildSentryOptions,
	filterSentryEvent,
	getWorkerSentryOptions,
	resolveWorkerSentryDsn,
} from './sentry-options.ts'
import { sandboxCpuLimitExecutionMessage } from '#mcp/sandbox-cpu-limit.ts'
import { OrgHostError } from '#worker/org-host/error.ts'
import { UserCodeError } from '#worker/user-code-error.ts'

test('filterSentryEvent redacts Kody credentials from event messages', () => {
	const apiToken = `kody_at_${'a'.repeat(20)}_${'B'.repeat(43)}`
	const bootstrapCode = `kody_bc_${'c'.repeat(16)}_${'D'.repeat(32)}`
	const event: ErrorEvent = {
		type: undefined,
		message: `request failed with ${apiToken}`,
		logentry: { message: `bootstrap ${bootstrapCode}` },
		exception: {
			values: [
				{
					type: 'Error',
					value: `credentials ${apiToken} and ${bootstrapCode}`,
				},
			],
		},
	}

	expect(filterSentryEvent(event)).toBe(event)
	expect(event.message).toBe('request failed with kody_at_[redacted]')
	expect(event.logentry?.message).toBe('bootstrap kody_bc_[redacted]')
	expect(event.exception?.values?.[0]?.value).toBe(
		'credentials kody_at_[redacted] and kody_bc_[redacted]',
	)
})

test('account hints are scrubbed from request URLs and breadcrumbs', () => {
	const event: ErrorEvent = {
		type: undefined,
		request: { url: 'https://kody.codes/account?%61uthuser=sam-sample&keep=1' },
		breadcrumbs: [{ data: { url: `/account?authuser=${'a'.repeat(64)}` } }],
	}
	filterSentryEvent(event)
	expect(event.request?.url).toBe(
		'https://kody.codes/account?%61uthuser=[redacted]&keep=1',
	)
	expect(event.breadcrumbs?.[0]?.data?.url).toBe('/account?authuser=[redacted]')
})

test('a generic Worker memory limit outside a throwaway RPC stays visible to Sentry', () => {
	const message = 'Worker has exceeded memory limit.'
	const event: ErrorEvent = { type: undefined, message }

	expect(
		filterSentryEvent(event, { originalException: new Error(message) }),
	).toBe(event)
})

test('test-env config with a DSN present still yields no Sentry options', () => {
	// Local packages/worker/.env may inject a real DSN into wrangler env=test;
	// automated runs must never initialize ingest (KODY-AG / KODY-AF).
	const testEnvDsn = 'https://examplePublicKey@o0.ingest.sentry.io/0'
	const testEnv = {
		SENTRY_DSN: testEnvDsn,
		SENTRY_ENVIRONMENT: 'test',
	} as Env

	expect(resolveWorkerSentryDsn(testEnv)).toBeUndefined()
	expect(buildSentryOptions(testEnv).dsn).toBeUndefined()
	expect(getWorkerSentryOptions(testEnv)).toBeUndefined()

	const productionEnv = {
		SENTRY_DSN: testEnvDsn,
		SENTRY_ENVIRONMENT: 'production',
	} as Env
	expect(resolveWorkerSentryDsn(productionEnv)).toBe(testEnvDsn)
	expect(getWorkerSentryOptions(productionEnv)?.dsn).toBe(testEnvDsn)
})

test('a sandbox CPU-limit run stays off Sentry; a host Worker CPU-limit error still reaches it', () => {
	const ownerError = new UserCodeError(sandboxCpuLimitExecutionMessage)
	const ownerEvent: ErrorEvent = {
		type: undefined,
		exception: {
			values: [{ type: 'Error', value: sandboxCpuLimitExecutionMessage }],
		},
	}
	expect(
		filterSentryEvent(ownerEvent, { originalException: ownerError }),
	).toBeNull()

	const event: ErrorEvent = {
		type: undefined,
		exception: {
			values: [{ type: 'Error', value: 'Worker exceeded CPU time limit.' }],
		},
	}
	expect(filterSentryEvent(event)).toBe(event)
})

test('buildSentryOptions disables implicit HttpServer request-body capture', () => {
	const options = buildSentryOptions({
		SENTRY_DSN: 'https://examplePublicKey@o0.ingest.sentry.io/0',
		SENTRY_ENVIRONMENT: 'production',
	} as Env)
	const integrations = Array.isArray(options.integrations)
		? options.integrations
		: []
	expect(integrations).toContainEqual(
		expect.objectContaining({
			name: 'HttpServer',
			maxRequestBodySize: 'none',
		}),
	)
})

test('filterSentryEvent isolates OrgHostError events to strictly allowlisted fields', () => {
	const orgHostError = new OrgHostError({ stage: 'redact', kind: 'rpc_error' })
	const event: ErrorEvent = {
		type: undefined,
		event_id: 'evt-1',
		level: 'error',
		message: 'CANARY_AMBIENT_MESSAGE',
		request: {
			url: 'https://api.kody.test/v1/capability-proxy/call?q=CANARY_QUERY',
			headers: { 'x-customer': 'CANARY_HEADER' },
			data: 'CANARY_BODY',
		},
		breadcrumbs: [{ message: 'CANARY_BREADCRUMB' }],
		user: { id: 'CANARY_USER' },
		extra: { secret: 'CANARY_EXTRA' },
		tags: {
			request_id: 'req-123',
			operation: 'capabilityProxyCall',
			unsafe_tag: 'CANARY_TAG',
		},
		contexts: {
			trace: {
				trace_id: 'trace-123',
				span_id: 'span-123',
				data: { 'url.query': 'CANARY_SPAN_ATTR' },
			},
			org_host: {
				stage: 'redact',
				kind: 'rpc_error',
				requestId: 'req-123',
				operationId: 'capabilityProxyCall',
				status: 500,
			},
			open_api: { path: '/v1/CANARY_PATH' },
		},
		exception: {
			values: [{ type: 'OrgHostError', value: orgHostError.message }],
		},
	}

	const filtered = filterSentryEvent(event, { originalException: orgHostError })
	expect(filtered).not.toBeNull()
	const serialized = JSON.stringify(filtered)
	expect(serialized).not.toContain('CANARY_')
	expect(filtered?.request).toBeUndefined()
	expect(filtered?.breadcrumbs).toBeUndefined()
	expect(filtered?.user).toBeUndefined()
	expect(filtered?.extra).toBeUndefined()
	expect(filtered?.tags).toEqual({
		request_id: 'req-123',
		operation: 'capabilityProxyCall',
		'org_host.stage': 'redact',
		'org_host.kind': 'rpc_error',
	})
	expect(filtered?.contexts?.trace).toEqual({
		trace_id: 'trace-123',
		span_id: 'span-123',
	})
	expect(filtered?.fingerprint).toEqual(['org-host', 'redact', 'rpc_error'])
})
