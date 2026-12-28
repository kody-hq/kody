import { isNotFound, isRedirect } from '@tanstack/react-router'
import { isPermissionDeniedError } from '#universal/permission-denied.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

// Degrade only the optional read, never a request for access or navigation.
export async function supportingRead<T>(label: string, read: () => Promise<T>) {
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
