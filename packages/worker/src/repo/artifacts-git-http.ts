// effect-edge: isomorphic-git HTTP client callback must return Promise
/**
 * Git smart HTTP for Artifacts ref discovery.
 *
 * isomorphic-git's web client calls `fetch` with no deadline (`signal` is
 * reserved and ignored). A stalled `info/refs` response then holds
 * `packageGetGitRemote` until the MCP client times out. This client aborts
 * the request so the retry loop can fail with an explicit error instead.
 */

import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	OutboundCallError,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import {
	gitRemoteReadOnlyPushRejectedMessage,
	isGitReceivePackUrl,
	mapGitRemotePushAuthFailure,
} from './git-remote-scope.ts'

export const artifactsGitRequestTimeoutMs = 8_000

export class ArtifactsGitTimeoutError extends Error {
	constructor(timeoutMs: number, options?: { cause?: unknown }) {
		super(`Artifacts git request timed out after ${timeoutMs}ms.`, options)
		this.name = 'ArtifactsGitTimeoutError'
	}
}

type ArtifactsGitHttpRequest = {
	url: string
	method?: string
	headers?: Record<string, string>
	body?: AsyncIterable<Uint8Array>
}

async function collectAsyncBytes(iterable: AsyncIterable<Uint8Array>) {
	const chunks: Array<Uint8Array> = []
	let size = 0
	for await (const chunk of iterable) {
		chunks.push(chunk)
		size += chunk.byteLength
	}
	const result = new Uint8Array(size)
	let offset = 0
	for (const chunk of chunks) {
		result.set(chunk, offset)
		offset += chunk.byteLength
	}
	return result
}

async function* singleChunk(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
	yield bytes
}

function isFetchDeadline(error: unknown) {
	// `AbortSignal.timeout` rejects with TimeoutError. Some runtimes surface
	// the same deadline as AbortError. This client only installs that signal,
	// so either name is the deadline.
	return (
		error instanceof Error &&
		(error.name === 'TimeoutError' || error.name === 'AbortError')
	)
}

const executeArtifactsGitHttpRequest = Effect.fn(
	'repo.artifactsGitHttpRequest',
)(function* (input: {
	request: ArtifactsGitHttpRequest
	body: Uint8Array | undefined
	timeoutMs: number
}) {
	const { request, body, timeoutMs } = input
	const timeout = Duration.millis(timeoutMs)
	return yield* Effect.gen(function* () {
		const response = yield* outbound(
			'artifacts-git-http.fetch',
			(signal) =>
				fetch(request.url, {
					method: request.method ?? 'GET',
					headers: request.headers,
					signal,
					...(body ? { body: body as BodyInit } : {}),
				}),
			{ timeout },
		)
		const requestUrl = request.url
		const responseUrl = response.url || requestUrl
		const pushAuthFailure = mapGitRemotePushAuthFailure({
			url: isGitReceivePackUrl(responseUrl) ? responseUrl : requestUrl,
			statusCode: response.status,
		})
		if (pushAuthFailure) return yield* Effect.fail(pushAuthFailure)
		const headers: Record<string, string> = {}
		response.headers.forEach((value, key) => {
			headers[key] = value
		})
		const bytes = new Uint8Array(
			yield* outbound(
				'artifacts-git-http.arrayBuffer',
				() => response.arrayBuffer(),
				{ timeout },
			),
		)
		return {
			url: responseUrl,
			method: request.method ?? 'GET',
			statusCode: response.status,
			statusMessage: response.statusText,
			body: singleChunk(bytes),
			headers,
		}
	}).pipe(
		Effect.catch((error) => {
			if (error instanceof ArtifactsGitTimeoutError) return Effect.fail(error)
			if (error instanceof OutboundCallError) {
				if (error.reason === 'timeout') {
					return Effect.fail(
						new ArtifactsGitTimeoutError(timeoutMs, { cause: error }),
					)
				}
				const cause = outboundCause(error)
				if (cause instanceof ArtifactsGitTimeoutError) return Effect.fail(cause)
				if (
					cause instanceof Error &&
					cause.message === gitRemoteReadOnlyPushRejectedMessage
				) {
					return Effect.fail(cause)
				}
				if (isFetchDeadline(cause)) {
					return Effect.fail(new ArtifactsGitTimeoutError(timeoutMs, { cause }))
				}
				return Effect.fail(cause)
			}
			if (
				error instanceof Error &&
				error.message === gitRemoteReadOnlyPushRejectedMessage
			) {
				return Effect.fail(error)
			}
			if (isFetchDeadline(error)) {
				return Effect.fail(
					new ArtifactsGitTimeoutError(timeoutMs, { cause: error }),
				)
			}
			return Effect.fail(error)
		}),
	)
})

export function createArtifactsGitHttp(input?: { timeoutMs?: number }) {
	const timeoutMs = input?.timeoutMs ?? artifactsGitRequestTimeoutMs
	return {
		async request(request: ArtifactsGitHttpRequest) {
			const body = request.body
				? await collectAsyncBytes(request.body)
				: undefined
			return await runEdge(
				executeArtifactsGitHttpRequest({ request, body, timeoutMs }),
			)
		},
	}
}
