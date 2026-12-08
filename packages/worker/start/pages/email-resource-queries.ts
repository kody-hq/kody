import { useFilteredPageQuery } from '../page-query.ts'
import {
	queryOptions,
	useSuspenseQuery,
	type QueryClient,
} from '@tanstack/react-query'
import { isNotFound } from '@tanstack/react-router'
import {
	loadEmailDeliveryEvents,
	loadEmailSenderOptions,
	loadEmailUsage,
	loadEmailList,
	loadEmailDetail,
	loadEmailText,
	loadEmailDestinations,
} from '#start/server/email'
import {
	emailKeys,
	isEmailMissingGrant,
	type EmailResourceInput,
	type EmailListInput,
} from './email-resources.ts'

function emailListQuery(actor: string | null, input: EmailListInput) {
	return queryOptions({
		queryKey: emailKeys.list(actor, input),
		queryFn: ({ signal }) => loadEmailList({ data: input, signal }),
		staleTime: 10_000,
		meta: { actorKey: actor },
	})
}
function emailDetailQuery(
	actor: string | null,
	org: string | null,
	messageId: string | null,
) {
	return queryOptions({
		queryKey: emailKeys.detail(actor, org, messageId),
		queryFn: ({ signal }) =>
			messageId === null
				? Promise.resolve(null)
				: loadEmailDetail({ data: { org, messageId }, signal }),
		staleTime: 10_000,
		meta: { actorKey: actor },
	})
}
export function emailTextQuery(
	actor: string | null,
	org: string | null,
	messageId: string,
) {
	return queryOptions({
		queryKey: emailKeys.text(actor, org, messageId),
		queryFn: ({ signal }) =>
			loadEmailText({ data: { org, messageId }, signal }),
		staleTime: 10_000,
		meta: { actorKey: actor },
	})
}
export function emailSenderOptionsQuery(
	actor: string | null,
	org: string | null,
	messageId: string,
) {
	return queryOptions({
		queryKey: emailKeys.senderOptions(actor, org, messageId),
		queryFn: ({ signal }) =>
			loadEmailSenderOptions({ data: { org, messageId }, signal }),
		staleTime: 10_000,
		meta: { actorKey: actor },
	})
}
export function emailDeliveryEventsQuery(
	actor: string | null,
	org: string | null,
	messageId: string,
) {
	return queryOptions({
		queryKey: emailKeys.deliveryEvents(actor, org, messageId),
		queryFn: ({ signal }) =>
			loadEmailDeliveryEvents({ data: { org, messageId }, signal }),
		staleTime: 10_000,
		meta: { actorKey: actor },
	})
}
export function emailUsageQuery(actor: string | null, org: string | null) {
	return queryOptions({
		queryKey: emailKeys.usage(actor, org),
		queryFn: ({ signal }) => loadEmailUsage({ data: { org }, signal }),
		staleTime: 30_000,
		meta: { actorKey: actor },
	})
}
export function emailDestinationsQuery(actor: string | null) {
	return queryOptions({
		queryKey: emailKeys.destinations(actor),
		queryFn: ({ signal }) => loadEmailDestinations({ signal }),
		staleTime: 30_000,
		meta: { actorKey: actor },
	})
}
function queries(actor: string | null, input: EmailResourceInput) {
	const { list, messageId } = input
	return [
		emailListQuery(actor, list),
		emailDetailQuery(actor, list.org, messageId),
	] as const
}
export async function loadEmailResources(
	client: QueryClient,
	actor: string | null,
	input: EmailResourceInput,
) {
	const [list, detail] = queries(actor, input)
	// Start every independent read before awaiting, including on the server.
	await Promise.all([
		client.ensureQueryData({ ...list, revalidateIfStale: true }),
		client.ensureQueryData({ ...detail, revalidateIfStale: true }),
	])
}
export function useEmailResources(
	actor: string | null,
	input: EmailResourceInput,
) {
	const list = useFilteredPageQuery(emailListQuery(actor, input.list), [
		actor,
		input.list.org,
		'email-list',
	])
	const detail = useSuspenseQuery(
		emailDetailQuery(actor, input.list.org, input.messageId),
	)
	for (const result of [list, detail])
		if (isNotFound(result.error)) throw result.error
	if (isEmailMissingGrant(list.data))
		return { missingGrant: true as const, payload: undefined }
	return {
		missingGrant: false as const,
		payload: list.data
			? { ...list.data, selectedMessage: detail.data }
			: undefined,
	}
}
