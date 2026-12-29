import { createServerFn } from '@tanstack/react-start'
import { isNonProductionRuntime } from '../../src/app/deployment-env.ts'
import { getStartRequestEnv } from './request-env.ts'

/**
 * The Free pricing page ships in the code but stays off on production until
 * the free plan itself goes live, so kody.codes never says Free while
 * subscribers are still being charged. Preview deployments and local dev show
 * it now. Flip `freePricingPageReleased` to true in the same release that
 * turns on the free plan.
 */
export const freePricingPageReleased = false

export const loadFreePricingVisibility = createServerFn({
	method: 'GET',
}).handler(async () => {
	if (freePricingPageReleased) return { showFreePricing: true }
	return { showFreePricing: isNonProductionRuntime(getStartRequestEnv()) }
})
