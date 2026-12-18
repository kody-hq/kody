import { Buffer } from 'node:buffer'
import {
	BoundedBodyTooLargeError,
	readBoundedBodyBytes,
} from '#mcp/capabilities/integrations/read-bounded-body.ts'

export const capabilityProxyAuthenticatedFetchMaxBodyBytes = 4 * 1024 * 1024

export async function encodeFetchResult(response: Response) {
	let buffer: Uint8Array
	try {
		buffer = await readBoundedBodyBytes(
			response,
			capabilityProxyAuthenticatedFetchMaxBodyBytes,
		)
	} catch (error) {
		if (error instanceof BoundedBodyTooLargeError) return null
		throw error
	}
	const headers: Record<string, string> = {}
	response.headers.forEach((value, key) => {
		headers[key] = value
	})
	return {
		status: response.status,
		statusText: response.statusText,
		headers,
		bodyBase64: Buffer.from(
			buffer.buffer,
			buffer.byteOffset,
			buffer.byteLength,
		).toString('base64'),
	}
}
