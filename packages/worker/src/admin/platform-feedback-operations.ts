import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import {
	loadAdminPlatformFeedbackData,
	readAdminPlatformFeedbackId,
} from '#app/admin-platform-feedback-data.ts'
import { requireUserWithRole } from '#app/permissions-server.ts'

const maxAuditFeedbackIdLength = 200

export function readRequestedFeedbackId(request: Request) {
	return readAdminPlatformFeedbackId(
		new URL(request.url).searchParams.get('feedbackId'),
	)
}

function sanitizeFeedbackIdForAudit(feedbackId: string) {
	return feedbackId
		.replace(/[^A-Za-z0-9._:-]/g, '?')
		.slice(0, maxAuditFeedbackIdLength)
}

export const auditPlatformFeedbackRead = Effect.fn(
	'platform-feedback-operations.auditPlatformFeedbackRead',
)(function* (input: {
	env: Env
	request: Request
	actorEmail?: string | null
	action: 'adminPlatformFeedbackList' | 'adminPlatformFeedbackGet'
	feedbackId?: string | null
	notFound?: boolean
}) {
	yield* legacy('logAuditEvent', () =>
		logAuditEvent({
			db: auditDatabaseFromEnv(input.env),
			category: 'admin',
			action: input.action,
			result: 'success',
			email: input.actorEmail ?? undefined,
			ip: getRequestIp(input.request) ?? undefined,
			path: new URL(input.request.url).pathname,
			reason: input.feedbackId
				? `feedback_id=${sanitizeFeedbackIdForAudit(input.feedbackId)}${
						input.notFound ? ';not_found' : ''
					}`
				: 'platform_feedback_list',
		}),
	)
})

export const readAdminPlatformFeedback = Effect.fn(
	'platform-feedback-operations.readAdminPlatformFeedback',
)(function* ({ env, request }: { env: Env; request: Request }) {
	const actor = yield* legacy('requireUserWithRole', () =>
		requireUserWithRole(request, env, 'admin'),
	)
	const payload = yield* legacy('loadAdminPlatformFeedbackData', () =>
		loadAdminPlatformFeedbackData(env, request.url),
	)
	const feedbackId = readRequestedFeedbackId(request)
	yield* auditPlatformFeedbackRead({
		env,
		request,
		actorEmail: actor.email,
		action: feedbackId
			? 'adminPlatformFeedbackGet'
			: 'adminPlatformFeedbackList',
		feedbackId,
		notFound: feedbackId !== null && payload.selectedFeedback === null,
	})
	return payload
})
