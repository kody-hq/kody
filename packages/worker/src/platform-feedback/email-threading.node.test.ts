import { expect, test } from 'vitest'
import {
	buildPlatformFeedbackEmailSubject,
	buildPlatformFeedbackFollowUpMailMeta,
	normalizeRfcMessageId,
} from './email-threading.ts'

test('feedback subjects retain the reference even when two items share a title', () => {
	const summary = 'Setup'
	expect(
		buildPlatformFeedbackEmailSubject({ feedbackId: 'item-1', summary }),
	).toBe('Kody feedback: Setup (ref item-1)')
	expect(
		buildPlatformFeedbackEmailSubject({ feedbackId: 'item-2', summary }),
	).toBe('Kody feedback: Setup (ref item-2)')
})

test('feedback subjects collapse header controls and whitespace without escaping the title', () => {
	expect(
		buildPlatformFeedbackEmailSubject({
			feedbackId: 'item-1',
			summary: '  Setup\r\nBcc: fake\0\t &\u0085 <steps>\u2028 \u00a0 done  ',
		}),
	).toBe('Kody feedback: Setup Bcc: fake & <steps> done (ref item-1)')
})

test('feedback subjects truncate on a Unicode character boundary and retain the reference', () => {
	const prefix = '📌'.repeat(79)
	expect(
		buildPlatformFeedbackEmailSubject({
			feedbackId: 'item-1',
			summary: prefix + 'x',
		}),
	).toBe(`Kody feedback: ${prefix}x (ref item-1)`)
	expect(
		buildPlatformFeedbackEmailSubject({
			feedbackId: 'item-1',
			summary: prefix + ' more',
			reply: true,
		}),
	).toBe(`Re: Kody feedback: ${prefix}… (ref item-1)`)
})

test('feedback subjects without a usable title use a distinct reference', () => {
	expect(buildPlatformFeedbackEmailSubject({ feedbackId: 'item-1' })).toBe(
		'Kody feedback (ref item-1)',
	)
	expect(
		buildPlatformFeedbackEmailSubject({
			feedbackId: 'item-2',
			summary: ' \r\n\u0000 ',
			reply: true,
		}),
	).toBe('Re: Kody feedback (ref item-2)')
})

test('normalizeRfcMessageId wraps bare ids and rejects unusable values', () => {
	expect(normalizeRfcMessageId('<ack@email.example>')).toBe(
		'<ack@email.example>',
	)
	expect(normalizeRfcMessageId('  ack@email.example  ')).toBe(
		'<ack@email.example>',
	)
	expect(normalizeRfcMessageId('email_1')).toBeNull()
	expect(normalizeRfcMessageId('<>')).toBeNull()
	expect(normalizeRfcMessageId('<no-at-sign>')).toBeNull()
	expect(normalizeRfcMessageId('<bad\nid@email.example>')).toBeNull()
	expect(normalizeRfcMessageId(null)).toBeNull()
	expect(normalizeRfcMessageId(undefined)).toBeNull()
	expect(normalizeRfcMessageId('')).toBeNull()
	expect(normalizeRfcMessageId('   ')).toBeNull()
	expect(normalizeRfcMessageId(`<${'a'.repeat(996)}@x>`)).toBeNull()
})

test('follow-up mail meta threads when an acknowledgement Message-ID is stored', () => {
	const meta = buildPlatformFeedbackFollowUpMailMeta({
		acknowledgementMessageId: 'ack@cf.example',
		subject: 'Re: Kody feedback: Setup (ref item-1)',
	})
	expect(meta).toEqual({
		subject: 'Re: Kody feedback: Setup (ref item-1)',
		threaded: true,
		headers: {
			'In-Reply-To': '<ack@cf.example>',
			References: '<ack@cf.example>',
		},
	})
})

test('follow-up mail meta keeps the subject without usable threading headers', () => {
	const subject = 'Re: Kody feedback: Setup (ref item-1)'
	expect(
		buildPlatformFeedbackFollowUpMailMeta({
			acknowledgementMessageId: null,
			subject,
		}),
	).toEqual({
		subject,
		threaded: false,
	})
	expect(
		buildPlatformFeedbackFollowUpMailMeta({
			acknowledgementMessageId: 'not-a-message-id',
			subject,
		}),
	).toEqual({
		subject,
		threaded: false,
	})
})
