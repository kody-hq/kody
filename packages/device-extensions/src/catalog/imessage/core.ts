import type { DeviceExtensionHost } from '../../contract.ts'
import { nativeSource, sendSource } from './native.ts'
export function object(
	raw: unknown,
	keys: Array<string>,
): Record<string, unknown> {
	if (
		!raw ||
		typeof raw !== 'object' ||
		Array.isArray(raw) ||
		(Object.getPrototypeOf(raw) !== Object.prototype &&
			Object.getPrototypeOf(raw) !== null)
	)
		throw new Error('Pass an input object.')
	for (const key of Object.keys(raw))
		if (!keys.includes(key))
			throw new Error(
				'Unknown input field. Check the action in deviceExtensionList.',
			)
	return raw as Record<string, unknown>
}
export function integer(
	value: unknown,
	label: string,
	fallback?: number,
	max = Number.MAX_SAFE_INTEGER,
): number {
	if (value === undefined && fallback !== undefined) return fallback
	if (
		typeof value !== 'number' ||
		!Number.isSafeInteger(value) ||
		value < 1 ||
		value > max
	)
		throw new Error(label + ' must be an integer from 1 to ' + max + '.')
	return value
}
export function text(value: unknown, label: string, max: number): string {
	if (
		typeof value !== 'string' ||
		!value.trim() ||
		value.length > max ||
		value.includes('\0')
	)
		throw new Error(
			label +
				' must be non-empty text of at most ' +
				max +
				' characters, without null bytes.',
		)
	return value
}
function nativeScript(input: Record<string, unknown>): string {
	return (
		(input.action === 'send' ? sendSource : nativeSource) +
		'\nfunction run() { return JSON.stringify(nativeMain(' +
		JSON.stringify(input)
			.replace(/\u2028/g, '\\u2028')
			.replace(/\u2029/g, '\\u2029') +
		')); }'
	)
}
export async function native<T>(
	host: DeviceExtensionHost,
	input: Record<string, unknown>,
): Promise<T> {
	let result: Awaited<ReturnType<DeviceExtensionHost['command']>>
	try {
		result = await host.command({
			file: '/usr/bin/osascript',
			args: ['-l', 'JavaScript', '-'],
			stdin: nativeScript(input),
			// Leave time for routing and the receipt inside the 90 second run.
			timeoutMs: input.action === 'send' ? 75_000 : 45_000,
			maxOutputBytes: 1024 * 1024,
		})
	} catch (error) {
		if (input.action === 'send')
			return {
				status: 'uncertain',
				retrySafe: false,
				issue:
					'The host connection failed. Inspect Messages before sending again.',
			} as T
		throw error
	}
	if (result.timedOut || result.stdoutTruncated || result.exitCode !== 0) {
		if (input.action === 'send')
			return {
				status: 'uncertain',
				retrySafe: false,
				issue:
					'The native command did not complete reliably. Inspect Messages before sending again.',
			} as T
		const problem = result.timedOut
			? 'timed out'
			: result.stdoutTruncated
				? 'exceeded the output limit'
				: 'stopped (' + (result.signal || result.exitCode) + ')'
		throw new Error(
			'The Mac ' +
				input.action +
				' operation ' +
				problem +
				'. Run the status check and narrow the request.',
		)
	}
	let response: { ok: boolean; result?: unknown; error?: string }
	try {
		response = JSON.parse(result.stdout.trim())
	} catch {
		if (input.action === 'send')
			return {
				status: 'uncertain',
				retrySafe: false,
				issue:
					'The send result was unreadable. Inspect Messages before retrying.',
			} as T
		throw new Error('The macOS Messages helper returned invalid JSON.')
	}
	if (!response?.ok) {
		if (input.action === 'send')
			return {
				status: 'uncertain',
				retrySafe: false,
				issue:
					'No send result was returned. Inspect Messages before sending again.',
			} as T
		throw new Error(response?.error ?? 'Messages operation failed.')
	}
	return response.result as T
}

export async function fingerprint(value: unknown): Promise<string> {
	const bytes = new TextEncoder().encode(JSON.stringify(value))
	return Array.from(
		new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
		(b) => b.toString(16).padStart(2, '0'),
	).join('')
}
