// Only reviewed, built-in extensions implement this interface. The public API
// accepts a manifest action and JSON, never a command or a module path.
export type DeviceCommand = {
	file: string
	args: Array<string>
	stdin: string
	timeoutMs: number
	maxOutputBytes: number
}
export type CommandResult = {
	exitCode: number | null
	stdout: string
	signal?: string | null
	timedOut?: boolean
	stdoutTruncated?: boolean
}

export type OperationReceipt = { state: string; updatedAt: number }
export type DeviceExtensionHost = {
	contextId: string
	command: (command: DeviceCommand) => Promise<CommandResult>
	// The session signs a fingerprint, never the underlying user content.
	sign: (fingerprint: string) => Promise<string>
	verify: (fingerprint: string, signature: string) => Promise<boolean>
	// A null result means this invocation won the atomic claim.
	claim: (id: string) => Promise<OperationReceipt | null>
	finish: (id: string, state: string) => Promise<boolean>
	receipt: (id: string) => Promise<OperationReceipt | null>
}

export type DeviceAction = (
	host: DeviceExtensionHost,
	input: unknown,
) => Promise<unknown>
export type DeviceExtensionManifest = {
	id: string
	name: string
	description: string
	platform: string
	keywords: Array<string>
	instructions: string
	actions: Record<string, string>
}
