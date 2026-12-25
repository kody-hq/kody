/** Public connection details only. A preset never supplies credentials. */
export type HostedMcpPreset = {
	name: string
	label: string
	url: string
	description: string
	revision: number
}

/** A name or a matching host alone must never identify a custom destination as official. */
export function resolveHostedMcpSetup(
	prefill: { name: string; url: string },
	preset: HostedMcpPreset | null,
	servers: ReadonlyArray<{ id: string; name: string; url: string }>,
) {
	if (!preset || preset.name !== prefill.name || preset.url !== prefill.url)
		return undefined
	const existing = servers.find((item) => item.url === preset.url)
	return {
		preset,
		existingId: existing?.id ?? null,
		nameTaken: !existing && servers.some((item) => item.name === preset.name),
	}
}
