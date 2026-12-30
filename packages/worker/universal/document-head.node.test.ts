import { expect, test } from 'vitest'
import {
	fileDocumentHead,
	resolveDocumentHead,
} from '#universal/document-head.ts'

test('sign in and sign up pages get their own document titles', () => {
	expect(resolveDocumentHead('login', '/login').title).toBe('Sign in')
	expect(resolveDocumentHead('signup', '/signup').title).toBe('Sign up')
})

test('Business keeps its original share image URL across rollbacks', () => {
	const head = resolveDocumentHead('forAudience', '/for/business')
	expect(head.og?.imagePath).toBe('/og/business.png')
})

test('file heads use the selected name and keep the view label as the fallback', () => {
	expect(fileDocumentHead('Meeting notes', 'Files').title).toBe(
		'Meeting notes | Kody',
	)
	expect(fileDocumentHead(' ', 'Files').title).toBe('Files')
	expect(fileDocumentHead(undefined, 'Shared file').title).toBe('Shared file')
	expect(fileDocumentHead(undefined, 'Link unavailable').title).toBe(
		'Link unavailable',
	)
})

test('the Partners page shares its paper plane artwork', () => {
	const head = resolveDocumentHead('partners', '/partners')
	expect(head.og?.imagePath).toBe('/images/partners/paper-plane.png')
})
