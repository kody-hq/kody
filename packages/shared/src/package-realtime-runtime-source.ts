export const packageRunRealtimeToolName = '__kodyPackageRunRealtime'

export const packageRealtimeContextError =
	'Realtime requires a verified package app context. Run this code in a Kody app, package export, job, or subscription.'

export function createPackageRealtimeRuntimeSource(call: string) {
	return `Object.freeze({
		broadcast: async (input = {}) => (${call})({
			operation: 'broadcast', data: input.data, topic: input.topic, facet: input.facet,
		}),
		emit: async (sessionId, data) => (${call})({ operation: 'emit', sessionId, data }),
		listSessions: async (input = {}) => (${call})({
			operation: 'listSessions', topic: input.topic, facet: input.facet,
		}),
		disconnect: async (sessionId, input = {}) => (${call})({
			operation: 'disconnect', sessionId, code: input.code, reason: input.reason,
		}),
	})`
}

export const unavailablePackageRealtimeRuntimeSource =
	createPackageRealtimeRuntimeSource(
		`() => { throw new Error(${JSON.stringify(packageRealtimeContextError)}); }`,
	)
