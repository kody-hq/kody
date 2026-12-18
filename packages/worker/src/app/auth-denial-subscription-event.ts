export const authDenialBurstTopic = 'auth.denial.burst'
export const loginFailureBurstTopic = 'auth.login_failure.burst'

export type AuthBurstTopic =
	| typeof authDenialBurstTopic
	| typeof loginFailureBurstTopic

export type AuthBurstSourceAggregates = {
	distinct_sources: number
	distinct_accounts: number
	max_source_count: number
	top3_source_share: number
}

export type AuthDenialBurstAggregates = AuthBurstSourceAggregates & {
	distinct_clients: number
	reasons: Array<{ action: string; reason: string | null; count: number }>
	top_reason: string | null
	single_hit_sources: number
	null_ip_count: number
	pattern: 'one_source' | 'many_one_offs' | 'few_repeating'
}

type AuthBurstEventBase<Topic extends AuthBurstTopic> = {
	event: Topic
	count: number
	threshold: number
	window_minutes: number
	insights_url: string
	observed_at: string
}

export type AuthDenialBurstEvent = AuthBurstEventBase<
	typeof authDenialBurstTopic
> &
	Partial<AuthDenialBurstAggregates>
export type LoginFailureBurstEvent = AuthBurstEventBase<
	typeof loginFailureBurstTopic
> &
	AuthBurstSourceAggregates

export type AuthBurstEvent = AuthDenialBurstEvent | LoginFailureBurstEvent

export function buildAuthBurstEvent<Topic extends AuthBurstTopic>(input: {
	topic: Topic
	count: number
	threshold: number
	windowMinutes: number
	insightsUrl: string
	observedAt: string
}): AuthBurstEventBase<Topic> {
	return {
		event: input.topic,
		count: input.count,
		threshold: input.threshold,
		window_minutes: input.windowMinutes,
		insights_url: input.insightsUrl,
		observed_at: input.observedAt,
	}
}

export function buildAuthBurstIdempotencyKey(input: {
	event: AuthBurstEvent
	packageId: string
}) {
	const prefix =
		input.event.event === authDenialBurstTopic ? 'auth-denial' : 'login-failure'
	return `${prefix}:${input.event.event}:${input.event.observed_at}:${input.packageId}`
}
