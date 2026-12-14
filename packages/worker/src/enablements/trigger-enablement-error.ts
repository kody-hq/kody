import { McpCallerError } from '#worker/errors/caller-error.ts'

export type TriggerEnablementErrorCode =
	| 'trigger_unknown'
	| 'webhook_not_minted'
	| 'webhook_ambiguous'
	| 'webhook_other_enabler'
	| 'webhook_approval_required'
	| 'email_approval_required'
	| 'email_sender_conflict'

/** A trigger the caller cannot turn on, with a code mapping surfaces can show. */
export class TriggerEnablementError extends McpCallerError {
	readonly code: TriggerEnablementErrorCode

	constructor(code: TriggerEnablementErrorCode, message: string) {
		super(message)
		this.name = 'TriggerEnablementError'
		this.code = code
	}
}
