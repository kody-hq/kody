import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'

export const textFileLimitMessage =
	'Text files may contain at most 64 KiB. Split editable text across files, or create a new file with encoding set to base64 for up to 16 MiB of raw bytes.'

export function validateFileInput<T>(parse: () => T, message: string): T {
	try {
		return parse()
	} catch (error) {
		if (error instanceof z.ZodError || error instanceof SyntaxError)
			throw new McpCallerError(message, { cause: error })
		throw error
	}
}
