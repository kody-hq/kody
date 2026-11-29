import * as Effect from 'effect/Effect'

export class AdminOperationError extends Error {
	readonly status: number
	readonly data: { ok: false; error: string; code?: string }
	constructor(
		message: string,
		status: number,
		data: { ok: false; error: string; code?: string } = {
			ok: false,
			error: message,
		},
	) {
		super(message)
		this.status = status
		this.data = data
	}
}

/** Domain results stay plain data. HTTP and server functions choose their own transport. */
export function adminOperationResult<T>(value: T): T {
	return value
}

/** Fail with the admin operation error the HTTP and server-function transports map. */
export function adminOperationFailure<
	T extends { ok: false; error: string; code?: string },
>(value: T, status: number): Effect.Effect<never, AdminOperationError> {
	if (status >= 400) {
		return Effect.fail(new AdminOperationError(value.error, status, value))
	}
	return Effect.succeed(value as never)
}
