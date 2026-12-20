import { css } from '@tokenami/css'
import { useServerFn } from '@tanstack/react-start'
import { useQuery } from '@tanstack/react-query'
import {
	pickAvailableHandleSuggestion,
	verifiedHandleSuggestionCacheMs,
	verifiedHandleSuggestionDebounceMs,
	waitForDebounce,
	type PickedSuggestion,
} from '#client/verified-handle-suggestion.ts'
import { checkWebsiteUsernameAvailability } from '#start/server/auth-mutations'

/**
 * The derived suggestion for `candidate`, or null until the availability
 * check confirms a free handle (the candidate or its first free variant).
 */
export function useVerifiedHandleSuggestion(candidate: string | null) {
	const checkAvailability = useServerFn(checkWebsiteUsernameAvailability)
	const query = useQuery({
		queryKey: ['verified-handle-suggestion', candidate],
		queryFn: async ({ signal }): Promise<PickedSuggestion> => {
			const username = candidate ?? ''
			await waitForDebounce(verifiedHandleSuggestionDebounceMs, signal)
			try {
				return pickAvailableHandleSuggestion(
					username,
					await checkAvailability({ signal, data: { username } }),
				)
			} catch (error) {
				if (signal.aborted) throw error
				return { suggestion: null, verified: false }
			}
		},
		enabled: Boolean(candidate),
		staleTime: (query) =>
			query.state.data?.verified ? verifiedHandleSuggestionCacheMs : 0,
		gcTime: verifiedHandleSuggestionCacheMs,
		retry: false,
		refetchOnWindowFocus: false,
	})
	return candidate && !query.isFetching
		? (query.data?.suggestion ?? null)
		: null
}

/**
 * "Try <suggestion>." where the suggestion is a link-styled button that
 * applies it. Callers pass only verified suggestions and move focus back to
 * their field in `onApply`.
 */
export function HandleSuggestion(props: {
	suggestion: string | null
	onApply: (suggestion: string) => void
	disabled?: boolean
}) {
	const { suggestion } = props
	if (!suggestion) return null
	return (
		<>
			{' '}
			Try{' '}
			{/* oxlint-disable-next-line kody-custom/prefer-shared-button -- inline text link inside a sentence of hint copy */}
			<button
				type="button"
				data-testid="handle-suggestion"
				aria-label={`Use ${suggestion}`}
				disabled={props.disabled}
				onClick={() => props.onApply(suggestion)}
				className={suggestionLinkClass}
			>
				{suggestion}
			</button>
			.
		</>
	)
}

const [suggestionLinkClass] = css.compose({
	'--appearance': 'none',
	'--display': 'inline',
	'--margin': 0,
	'--padding': 0,
	'--border': 'none',
	'--background': 'none',
	'--color': 'var(--color_primary-text)',
	'--font-weight': 'var(--weight_semibold)',
	'--text-decoration': 'underline',
	'--text-decoration-thickness': '1.5px',
	'--text-underline-offset': '3px',
	'--border-radius': 'var(--radius_sm)',
	'--cursor': 'pointer',
	'--overflow-wrap': 'anywhere',
	'--hover_color': 'var(--color_text)',
	'--focus-visible_outline': '2px solid var(--color_primary)',
	'--focus-visible_outline-offset': '2px',
	'--disabled_opacity': 0.6,
	'--disabled_cursor': 'not-allowed',
})()
