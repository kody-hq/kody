import { expect, test } from 'vitest'
import {
	readMcpVersionNegotiationMode,
	shouldKeepPersistedLegacyHandshake,
	shouldRetryLegacyHandshake,
	shouldRetryLegacyHandshakeAfterProbe,
} from './legacy-handshake.ts'
import { reconnectMcpServerOptions } from './reconnect.ts'

test('legacy handshake retry is only for auto catalog that never reaches ready', () => {
	expect(readMcpVersionNegotiationMode(undefined)).toBe('auto')
	expect(
		readMcpVersionNegotiationMode({
			versionNegotiation: { mode: 'auto' },
		}),
	).toBe('auto')
	expect(
		readMcpVersionNegotiationMode({
			versionNegotiation: { mode: 'legacy' },
		}),
	).toBe('legacy')
	expect(
		shouldRetryLegacyHandshake({
			state: 'connected',
			client: { versionNegotiation: { mode: 'auto' } },
		}),
	).toBe(true)
	expect(
		shouldRetryLegacyHandshake({
			state: 'discovering',
			client: { versionNegotiation: { mode: 'auto' } },
		}),
	).toBe(true)
	expect(
		shouldRetryLegacyHandshake({
			state: 'ready',
			client: { versionNegotiation: { mode: 'auto' } },
		}),
	).toBe(false)
	expect(
		shouldRetryLegacyHandshake({
			state: 'connected',
			client: { versionNegotiation: { mode: 'legacy' } },
		}),
	).toBe(false)
	expect(
		shouldKeepPersistedLegacyHandshake({
			serverId: 'feeds',
			keepLegacyHandshakeIds: new Set(['analytics']),
		}),
	).toBe(false)

	const legacy = reconnectMcpServerOptions(
		{
			client: { capabilities: { elicitation: { form: {} } } },
			transport: {
				type: 'auto',
				sessionId: 'stale',
				protocolVersion: '2025-11-25',
				headers: { Authorization: 'Bearer token' },
			},
		},
		'legacy',
	)
	expect(legacy.client).toEqual({
		capabilities: { elicitation: { form: {} } },
		versionNegotiation: { mode: 'legacy' },
	})
	expect(legacy.transport).toEqual({
		type: 'auto',
		headers: { Authorization: 'Bearer token' },
	})
})

test('connect-time legacy retry is only for a silent auto probe', () => {
	const auto = { versionNegotiation: { mode: 'auto' } }
	const silent = 'Version negotiation probe timed out after 10000ms'
	expect(
		shouldRetryLegacyHandshakeAfterProbe({
			connectError: silent,
			client: auto,
		}),
	).toBe(true)
	expect(
		shouldRetryLegacyHandshakeAfterProbe({
			connectError: silent,
			client: { versionNegotiation: { mode: 'legacy' } },
		}),
	).toBe(false)
	expect(
		shouldRetryLegacyHandshakeAfterProbe({
			connectError:
				'Version negotiation failed: the server requires authorization (HTTP 401)',
			client: auto,
		}),
	).toBe(false)
	expect(
		shouldRetryLegacyHandshakeAfterProbe({ connectError: null, client: auto }),
	).toBe(false)
})
