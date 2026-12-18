import type {
	DesktopExecutionBridge,
	DesktopMachineMenuCommand,
} from '../desktop-shell.ts'

export type DesktopMenuClaim = {
	orgSlug: string
	contextId: string
	command: DesktopMachineMenuCommand
}

// The native read removes a command. Keep one result in the desktop provider
// until a live panel starts it, even if a route remounts while IPC is pending.
export function createDesktopMachineMenu(
	bridge: Pick<
		DesktopExecutionBridge,
		'takeMenuCommand' | 'onMenuCommand'
	> | null,
) {
	const take = bridge?.takeMenuCommand
	if (!take) return null
	let reads = Promise.resolve()
	let held: DesktopMenuClaim | null = null
	return {
		onMenuCommand: bridge?.onMenuCommand,
		claim(orgSlug: string, contextId: string) {
			const result = reads.then(async () => {
				if (held?.orgSlug === orgSlug && held.contextId === contextId)
					return held
				held = null
				const command = await take()
				if (command) held = { orgSlug, contextId, command }
				return held
			})
			reads = result.then(
				() => undefined,
				() => undefined,
			)
			return result
		},
		consume(claim: DesktopMenuClaim, orgSlug: string, contextId: string) {
			if (held !== claim) return false
			held = null
			return claim.orgSlug === orgSlug && claim.contextId === contextId
		},
	}
}
