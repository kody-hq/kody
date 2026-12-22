import { isNotFound, isRedirect } from '@tanstack/react-router'
import { isPermissionDeniedError } from '#universal/permission-denied.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

async function supportingRead<T>(label: string, read: () => Promise<T>) {
	try {
		return await read()
	} catch (error) {
		if (
			isPermissionDeniedError(error) ||
			isNotFound(error) ||
			isRedirect(error) ||
			error instanceof Response
		)
			throw error
		reportHandledError(label, error)
		return null
	}
}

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
