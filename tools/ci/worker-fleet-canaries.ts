import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
	fleetImportCanaryCode,
	passesFleetImportCanary,
	passesFleetScopedCanary,
} from '@kody-internal/shared/fleet-canary.ts'
import { resolveLocalBinary } from '../node-runtime.ts'

const execute = promisify(execFile)

type CanaryInput = {
	apiUrl: string
	executeToken: string
	cliToken: string
	packageImport: string
}

type RunCli = (args: ReadonlyArray<string>, token: string) => Promise<unknown>

export async function runFleetCanaries(
	input: CanaryInput,
	runCli: RunCli = async (args, token) => {
		const { stdout } = await execute(resolveLocalBinary('kody'), args, {
			timeout: 90_000,
			env: {
				...process.env,
				KODY_API_TOKEN: token,
				KODY_SKIP_SKILL_REFRESH: '1',
				KODY_SKIP_GIT_HELPER_REFRESH: '1',
			},
		})
		return JSON.parse(stdout) as unknown
	},
) {
	if (!input.executeToken.trim() || !input.cliToken.trim()) {
		throw new Error('Both scoped fleet canary tokens are required.')
	}
	const commonArgs = ['--api-url', input.apiUrl, '--json']
	const code = fleetImportCanaryCode(input.packageImport)
	try {
		const result = await runCli(
			['execute', '--context', 'cloud', '--code', code, ...commonArgs],
			input.executeToken,
		)
		if (!passesFleetImportCanary(result)) {
			throw new Error('Unexpected execute result.')
		}
	} catch {
		throw new Error('Fleet package import execute canary failed.')
	}
	console.log('Fleet package import execute canary passed.')
	try {
		const result = await runCli(
			['api', 'integrationList', ...commonArgs],
			input.cliToken,
		)
		if (!passesFleetScopedCanary(result)) {
			throw new Error('Unexpected integrationList result.')
		}
	} catch {
		throw new Error('Fleet scoped API-token CLI canary failed.')
	}
	console.log('Fleet scoped API-token CLI canary passed.')
}

export function liveFleetCanaryInput(env: NodeJS.ProcessEnv): CanaryInput {
	return {
		apiUrl: env.KODY_FLEET_CANARY_API_URL || 'https://api.kody.codes',
		executeToken: env.KODY_FLEET_EXECUTE_TOKEN ?? '',
		cliToken: env.KODY_FLEET_CLI_TOKEN ?? '',
		packageImport: env.KODY_ROLLBACK_CANARY_PACKAGE ?? '',
	}
}
