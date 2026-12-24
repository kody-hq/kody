import { runValidationSuite } from './ci/validation-suite.ts'

for (const suite of ['node', 'workers'] as const) {
	const status = await runValidationSuite(suite)
	if (status !== 0) {
		process.exitCode = status
		break
	}
}
