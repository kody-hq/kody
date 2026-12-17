import { ToolDispatcher } from '@cloudflare/codemode'
import { serializeMcpCallerError } from '#worker/errors/caller-error.ts'

type Tools = ConstructorParameters<typeof ToolDispatcher>[0]

export class KodyToolDispatcher extends ToolDispatcher {
	constructor(tools: Tools) {
		super(
			Object.fromEntries(
				Object.entries(tools).map(([name, tool]) => [
					name,
					async (...args: Array<unknown>) => {
						try {
							return { result: await tool(...args) }
						} catch (error) {
							const callerError = serializeMcpCallerError(error)
							if (!callerError) throw error
							return { error: callerError }
						}
					},
				]),
			),
		)
	}

	override async call(name: string, argsJson?: string): Promise<string> {
		const outcome = JSON.parse(await super.call(name, argsJson))
		return outcome.error === undefined
			? JSON.stringify(outcome.result)
			: JSON.stringify(outcome)
	}
}
