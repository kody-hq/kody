import { supportingRead } from './supporting-read.ts'

// Only called after membership has been verified. An inventory outage isn't
// evidence that the workspace is empty, or that no agent is connected.
export async function readWorkspaceLibrary<T>(
	loadItems: () => Promise<Array<T>>,
	loadAgent: () => Promise<boolean>,
) {
	const items = await supportingRead('workspace-library', loadItems)
	const hasAgent = items?.length
		? null
		: await supportingRead('workspace-agent', loadAgent)
	return { items: items ?? [], inventoryUnavailable: items === null, hasAgent }
}
