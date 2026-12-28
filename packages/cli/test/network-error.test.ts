import assert from 'node:assert/strict'
import {
	getDefaultAutoSelectFamilyAttemptTimeout,
	setDefaultAutoSelectFamilyAttemptTimeout,
} from 'node:net'
import { test } from 'node:test'
import {
	attemptedAddressesFromError,
	configureDefaultAutoSelectFamilyAttemptTimeout,
	ConnectTimeoutError,
	defaultAutoSelectFamilyAttemptTimeoutMs,
	describeNetworkError,
	formatUnreachableApiMessage,
	hasExplicitAutoSelectFamilyTimeoutFlag,
	isConnectTimeoutError,
	networkErrorCauseCode,
	requestSentStatus,
} from '../src/network-error.js'

function fetchFailed(code: string): TypeError {
	return new TypeError('fetch failed', {
		cause: Object.assign(new Error(code), { code }),
	})
}

test('describeNetworkError appends undici cause codes', () => {
	assert.equal(
		describeNetworkError(fetchFailed('ECONNREFUSED')),
		'fetch failed: ECONNREFUSED',
	)
	assert.equal(describeNetworkError(new Error('plain')), 'plain')
	assert.equal(networkErrorCauseCode(fetchFailed('ENOTFOUND')), 'ENOTFOUND')
})

test('requestSentStatus is false for connect-phase causes', () => {
	for (const code of [
		'UND_ERR_CONNECT_TIMEOUT',
		'ECONNREFUSED',
		'ENOTFOUND',
		'EAI_AGAIN',
		'ENETUNREACH',
		'EHOSTUNREACH',
	]) {
		assert.equal(requestSentStatus(fetchFailed(code)), false, code)
	}
	assert.equal(
		requestSentStatus(
			new Error('Kody API did not connect within 200ms (/v1/x).'),
		),
		false,
	)
})

test('requestSentStatus is unknown after the request may have been sent', () => {
	assert.equal(requestSentStatus(fetchFailed('UND_ERR_SOCKET')), 'unknown')
	assert.equal(
		requestSentStatus(new Error('Kody API sent nothing for 1000ms (/v1/x).')),
		'unknown',
	)
	assert.equal(requestSentStatus(new Error('fetch failed')), 'unknown')
})

test('formatUnreachableApiMessage turns an undici response timeout into a retryable message', () => {
	const message = formatUnreachableApiMessage({
		origin: 'https://api.kody.codes',
		error: fetchFailed('UND_ERR_HEADERS_TIMEOUT'),
	})
	assert.match(message, /accepted the request but sent no answer/)
	assert.match(message, /This is retryable/)
	assert.match(message, /workflowRunList/)
	assert.equal(
		requestSentStatus(fetchFailed('UND_ERR_HEADERS_TIMEOUT')),
		'unknown',
	)
})

test('configureDefaultAutoSelectFamilyAttemptTimeout raises the default floor and honors explicit Node flags', (t) => {
	const previous = getDefaultAutoSelectFamilyAttemptTimeout()
	t.after(() => setDefaultAutoSelectFamilyAttemptTimeout(previous))

	setDefaultAutoSelectFamilyAttemptTimeout(500)
	assert.equal(
		configureDefaultAutoSelectFamilyAttemptTimeout({}),
		defaultAutoSelectFamilyAttemptTimeoutMs,
	)
	assert.equal(
		getDefaultAutoSelectFamilyAttemptTimeout(),
		defaultAutoSelectFamilyAttemptTimeoutMs,
	)

	// Does not lower a higher value.
	setDefaultAutoSelectFamilyAttemptTimeout(5_000)
	assert.equal(configureDefaultAutoSelectFamilyAttemptTimeout({}), 5_000)

	// Honors an explicit NODE_OPTIONS flag even when lower.
	setDefaultAutoSelectFamilyAttemptTimeout(400)
	assert.equal(
		hasExplicitAutoSelectFamilyTimeoutFlag({
			NODE_OPTIONS: '--network-family-autoselection-attempt-timeout=400',
		}),
		true,
	)
	assert.equal(
		configureDefaultAutoSelectFamilyAttemptTimeout({
			NODE_OPTIONS: '--network-family-autoselection-attempt-timeout=400',
		}),
		400,
	)
	assert.equal(
		configureDefaultAutoSelectFamilyAttemptTimeout({
			NODE_OPTIONS: '--network-family-autoselection-attempt-timeout 400',
		}),
		400,
	)
	assert.equal(
		configureDefaultAutoSelectFamilyAttemptTimeout({
			NODE_OPTIONS: '"--network_family_autoselection_attempt_timeout=400"',
		}),
		400,
	)
})

test('ConnectTimeoutError names tried addresses and triggers IPv6/IPv4 guidance when both families were tried', () => {
	const mixed = new ConnectTimeoutError(
		10_000,
		'/v1/local-execute/package-graph',
		[
			{ address: '192.0.2.1', family: 4 },
			{ address: '2001:db8::1', family: 6 },
		],
	)
	assert.equal(
		mixed.message,
		'Kody API did not connect within 10000ms (/v1/local-execute/package-graph; tried 192.0.2.1 (IPv4), 2001:db8::1 (IPv6)).',
	)
	assert.equal(isConnectTimeoutError(mixed), true)
	assert.equal(requestSentStatus(mixed), false)
	assert.deepEqual(attemptedAddressesFromError(mixed), [
		{ address: '192.0.2.1', family: 4 },
		{ address: '2001:db8::1', family: 6 },
	])

	const mixedMessage = formatUnreachableApiMessage({
		origin: 'https://api.kody.codes',
		error: mixed,
	})
	assert.match(
		mixedMessage,
		/tried 192\.0\.2\.1 \(IPv4\), 2001:db8::1 \(IPv6\)/,
	)
	assert.match(mixedMessage, /Both IPv4 and IPv6 addresses were tried/)
	assert.match(mixedMessage, /--network-family-autoselection-attempt-timeout/)
	assert.match(mixedMessage, /The request was not sent/)

	const v4Only = new ConnectTimeoutError(10_000, '/v1/x', [
		{ address: '192.0.2.1', family: 4 },
	])
	const v4OnlyMessage = formatUnreachableApiMessage({
		origin: 'https://api.kody.codes',
		error: v4Only,
	})
	assert.match(v4OnlyMessage, /tried 192\.0\.2\.1 \(IPv4\)/)
	assert.doesNotMatch(v4OnlyMessage, /Both IPv4 and IPv6/)

	// AggregateError from undici / net with mixed IPv4 + IPv6 also gets the hint.
	const agg = new TypeError('fetch failed', {
		cause: new AggregateError(
			[
				Object.assign(new Error('ETIMEDOUT'), {
					code: 'ETIMEDOUT',
					address: '192.0.2.1',
				}),
				Object.assign(new Error('ENETUNREACH'), {
					code: 'ENETUNREACH',
					address: '2001:db8::1',
				}),
			],
			'',
		),
	})
	assert.match(
		formatUnreachableApiMessage({
			origin: 'https://api.kody.codes',
			error: agg,
		}),
		/Both IPv4 and IPv6 addresses were tried/,
	)
})
