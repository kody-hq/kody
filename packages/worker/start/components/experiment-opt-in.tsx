/** @jsxImportSource @emotion/react */
import { Button } from './button.tsx'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { setExperiment } from '#start/server/experiment-opt-in'
import type { SelfServeExperimentId } from '#universal/feature-flags/experiments.ts'
import { spacing } from '#universal/styles/tokens.ts'

/** Turns one self-serve experiment on for the signed-in person. */
export function ExperimentOptIn({
	experiment,
	children,
}: {
	experiment: SelfServeExperimentId
	children: string
}) {
	const router = useRouter()
	const client = useQueryClient()
	const mutation = useMutation({
		mutationFn: () => setExperiment({ data: { experiment, enabled: true } }),
		onSettled: async () => {
			await client.invalidateQueries({ queryKey: ['shell'] })
			await client.invalidateQueries({ queryKey: ['page'] })
			await router.invalidate()
		},
	})
	return (
		<div css={{ margin: `${spacing.md} 0 0` }}>
			<Button
				type="button"
				data-testid={`${experiment}-flag-opt-in`}
				variant="primary"
				disabled={mutation.isPending}
				onClick={() => mutation.mutate()}
			>
				{mutation.isPending ? 'Turning on…' : children}
			</Button>
			{mutation.data && !mutation.data.enabled ? (
				<p role="status">
					Your preference was saved, but this experiment is currently disabled.
				</p>
			) : null}
			{mutation.error ? <p role="alert">{mutation.error.message}</p> : null}
		</div>
	)
}
