import * as Data from 'effect/Data'
import { getErrorMessage } from '../error-message.ts'

export class NonErrorEffectFailure extends Data.TaggedError(
	'NonErrorEffectFailure',
)<{ readonly cause: unknown; readonly message: string }> {}

export function toEffectError(cause: unknown): Error | NonErrorEffectFailure {
	return cause instanceof Error
		? cause
		: new NonErrorEffectFailure({ cause, message: getErrorMessage(cause) })
}
