import { isValidElement, type ReactNode } from 'react'
import { expect, test } from 'vitest'
import { CopyCodeBlock } from './copy-code-block.tsx'
import { CopyTextButton } from './copy-text-button.tsx'

test('replacing a share link resets the copy actor, relabeling the same link preserves it', () => {
	const first = CopyTextButton({ value: '/share/one' })
	const same = CopyTextButton({ value: '/share/one', idleLabel: 'Copy link' })
	const replaced = CopyTextButton({ value: '/share/two' })
	expect(same.key).toBe(first.key)
	expect(replaced.key).not.toBe(first.key)
})

test('the copy actor belongs to a visible snippet and leaves with its button', () => {
	function control(code: string, copy = true) {
		const block = CopyCodeBlock({ code, copy })
		const { children } = block.props as { children: Array<ReactNode> }
		const action = children[1]
		return isValidElement(action) ? action : null
	}
	const first = control('kody one')
	const replacement = control('kody two')
	expect(first).not.toBeNull()
	expect(replacement).not.toBeNull()
	expect(replacement?.key).not.toBe(first?.key)
	expect(control('kody two', false)).toBeNull()
})
