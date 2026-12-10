import { classifyRetryableD1Error } from '#worker/d1-retry.ts'
import { summarizeInvocationError } from '#worker/package-invocations/invocation-error-summary.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { isDeadlineExceededError } from '@kody-internal/shared/with-deadline.ts'

type BuildErrorCategory = 'd1_overload' | 'deadline' | 'build_error'

function buildErrorCategory(error: unknown): BuildErrorCategory {
	if (isDeadlineExceededError(error)) return 'deadline'
	if (classifyRetryableD1Error(error) === 'overloaded') return 'd1_overload'
	// Build check results prefix the underlying errors with their target names.
	const d1Messages = getErrorMessage(error).match(/\bD1_ERROR: [^;\n]+/gu) ?? []
	return d1Messages.some(
		(message) => classifyRetryableD1Error(message) === 'overloaded',
	)
		? 'd1_overload'
		: 'build_error'
}

type BuildStep = {
	step: number
	start: number
	end?: number
	completed?: boolean
	last_error_category?: BuildErrorCategory
	last_error_message?: string
}

export function createPackageTransferTimings() {
	const phases: Array<{
		phase: string
		package_id?: string
		start: number
		end?: number
		build?: { total: number; steps: Array<BuildStep> }
	}> = []
	let planningDeadlineExceeded = false
	let packagesTotal: number | undefined
	const stagedPackages = new Set<string>()
	const currentStep = (build: NonNullable<(typeof phases)[number]['build']>) =>
		build.steps.find((step) => step.end === undefined)?.step ?? null
	function start(
		phase: string,
		packageId?: string,
		build?: (typeof phases)[number]['build'],
	) {
		const entry: (typeof phases)[number] = {
			phase,
			...(packageId !== undefined && { package_id: packageId }),
			start: Date.now(),
			...(build && { build }),
		}
		phases.push(entry)
		return () => {
			entry.end = Date.now()
		}
	}
	return {
		start,
		setStagingTotal(total: number) {
			packagesTotal = total
		},
		packageStaged(packageId: string) {
			stagedPackages.add(packageId)
		},
		stagingProgress(requestedTotal: number) {
			const activeBuild = phases.find(
				(phase) => phase.end === undefined && phase.build,
			)?.build
			const step = activeBuild && currentStep(activeBuild)
			return {
				packages_staged: stagedPackages.size,
				packages_total: packagesTotal ?? requestedTotal,
				current_wave:
					activeBuild && step
						? { index: step, total: activeBuild.total }
						: null,
			}
		},
		startBuilds(packageId: string, total: number) {
			const steps: Array<BuildStep> = []
			const finish = start('builds', packageId, { total, steps })
			return {
				finish,
				startStep(step: number) {
					const entry: BuildStep = { step, start: Date.now() }
					steps.push(entry)
					return {
						recordError(error: unknown) {
							entry.last_error_category = buildErrorCategory(error)
							const message = summarizeInvocationError(error)
							if (message) entry.last_error_message = message
						},
						finish(completed: boolean) {
							entry.completed = completed
							entry.end = Date.now()
						},
					}
				},
			}
		},
		markPlanningDeadlineExceeded() {
			planningDeadlineExceeded = true
		},
		async measure<T>(
			phase: string,
			call: () => Promise<T>,
			packageId?: string,
		) {
			const stop = start(phase, packageId)
			try {
				return await call()
			} finally {
				stop()
			}
		},
		report() {
			const now = Date.now()
			return phases.map(({ start, end, build, ...phase }) => ({
				...phase,
				elapsed_ms: Math.max(0, (end ?? now) - start),
				completed: end !== undefined,
				...(build && {
					build_progress: {
						current_step: end === undefined ? currentStep(build) : null,
						steps_completed: build.steps.filter((step) => step.completed)
							.length,
						steps_total: build.total,
						...(planningDeadlineExceeded &&
							end === undefined && {
								error_category: 'deadline' as const,
							}),
						steps: build.steps.map(({ start, end, completed, ...step }) => ({
							...step,
							elapsed_ms: Math.max(0, (end ?? now) - start),
							status:
								completed === undefined
									? ('running' as const)
									: completed
										? ('complete' as const)
										: ('failed' as const),
						})),
					},
				}),
			}))
		},
	}
}
export type PackageTransferTimings = ReturnType<
	typeof createPackageTransferTimings
>
