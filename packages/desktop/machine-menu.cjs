function isMachinePanelOpen(value, origin, path) {
	try {
		const url = new URL(value)
		return url.origin === origin && url.pathname === path
	} catch {
		// A newly created window can still have an empty URL.
		return false
	}
}

function createMachineMenuQueue() {
	const commands = []
	return {
		push(contextId, command) {
			commands.push({ contextId, command })
		},
		take(contextId) {
			// A replacement registration must not inherit the previous one's work.
			while (commands.length) {
				const next = commands.shift()
				if (next.contextId === contextId) return next.command
			}
			return null
		},
	}
}

module.exports = { createMachineMenuQueue, isMachinePanelOpen }
