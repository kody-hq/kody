/**
 * Dialog-scoped Open leaves Enter to non-submit buttons, selects, and
 * textareas. Open shortcuts using another key bypass this focus check.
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
