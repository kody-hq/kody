/**
 * Dialog-scoped Enter opens the selected command from the search field or the
 * Open submit button. Other focused controls (Actions, Favorites, Close, the
 * workspace select) keep their native Enter action.
 */
export function shouldOpenOnEnter(target: EventTarget | null) {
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
