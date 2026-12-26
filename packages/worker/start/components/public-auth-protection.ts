import { useCallback } from 'react'
import { renderTurnstileWidgets } from '#client/public-form-protection.ts'

/** Ref for the Turnstile container: renders the widget when it mounts. */
export function useTurnstileRef(siteKey: string | null) {
	return useCallback(
		(node: HTMLElement | null) => {
			if (node && siteKey) void renderTurnstileWidgets(siteKey)
		},
		[siteKey],
	)
}
