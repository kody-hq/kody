import { expect, test } from 'vitest'
import { resolveDocumentHead } from '#universal/document-head.ts'

test('sign in and sign up pages get their own document titles', () => {
	expect(resolveDocumentHead('login', '/login').title).toBe('Sign in')
	expect(resolveDocumentHead('signup', '/signup').title).toBe('Sign up')
})
