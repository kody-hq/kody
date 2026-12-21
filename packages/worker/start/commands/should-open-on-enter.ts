/**
 * Dialog-scoped Open: Enter from the search field or the Open submit button
 * runs the selection. Other focused controls keep native Enter. Rebound Open
 * shortcuts that are not Enter always run, even when a control is focused.
 */
export function shouldOpenOnEnter(target: EventTarget | null, key: string) {
	if (key !== 'Enter') return true
	if (target == null || typeof (target as Element).closest !== 'function') {
		return true
	}
	const control = (target as Element).closest('button, select, textarea')
	if (control == null) return true
	return (
		control.tagName === 'BUTTON' &&
		(control.getAttribute('type') ?? 'submit') === 'submit'
	)
}
