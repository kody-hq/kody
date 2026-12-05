import { expect, test } from 'vitest'
import generatedInputs from './api-worker-bundle-inputs.json' with { type: 'json' }
import { collectApiWorkerBundleInputs } from './api-worker-bundle-inputs.ts'
import { shouldDeployApiWorker } from './deploy-path-filter.ts'

test('the deploy filter watches every input in the production API edge bundle', () => {
	const inputs = collectApiWorkerBundleInputs()
	expect(inputs.filter((file) => !shouldDeployApiWorker([file]))).toEqual([])
	expect(
		generatedInputs,
		'Regenerate with node tools/ci/api-worker-bundle-inputs.ts > tools/ci/api-worker-bundle-inputs.json',
	).toEqual(inputs)
})

test('the API edge filter preserves config deploys and skips unrelated shared files', () => {
	expect(shouldDeployApiWorker(['packages/api-worker/wrangler.jsonc'])).toBe(
		true,
	)
	expect(shouldDeployApiWorker(['.github/workflows/deploy.yml'])).toBe(true)
	expect(
		shouldDeployApiWorker(['packages/shared/src/webhook-signed-payload.ts']),
	).toBe(false)
})
