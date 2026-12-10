/** @jsxImportSource @emotion/react */
import {
	useQueryClient,
	hashKey,
	notifyManager,
	type QueryClient,
	type QueryKey,
} from '@tanstack/react-query'
import {
	useCallback,
	useSyncExternalStore,
	type ComponentType,
	type ReactNode,
} from 'react'
import {
	Asset,
	useTags,
	useRouter,
	useRouterState,
	isNotFound,
	type RouterManagedTag,
} from '@tanstack/react-router'
import {
	NOT_FOUND_DOCUMENT_TITLE,
	type ResolvedDocumentHead,
} from '#universal/document-head.ts'
import { documentHead } from './document-head.ts'

export type PageHeadSelectionProps = {
	queryClient: QueryClient
	queryKey: QueryKey
	children: (head?: ResolvedDocumentHead) => ReactNode
}

declare module '@tanstack/router-core' {
	// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
	interface StaticDataRouteOption {
		pageHeadSelection?: ComponentType<PageHeadSelectionProps>
	}
}

type PageHeadReference = {
	head?: ResolvedDocumentHead
	pageHeadQueryKey: QueryKey
}

function isPageHeadReference(value: unknown): value is PageHeadReference {
	return (
		typeof value === 'object' &&
		value !== null &&
		'pageHeadQueryKey' in value &&
		Array.isArray(value.pageHeadQueryKey)
	)
}

const unavailableHead = { title: NOT_FOUND_DOCUMENT_TITLE }

const contentNames = new Set([
	'description',
	'og:title',
	'og:description',
	'og:image',
	'og:type',
	'og:url',
	'twitter:card',
	'twitter:title',
	'twitter:description',
	'twitter:image',
])

/** Only route content tags are replaced. Router still owns assets, scripts and CSP. */
function mergePageHeadTags(
	tags: Array<RouterManagedTag>,
	head: ResolvedDocumentHead,
	previousHead: ResolvedDocumentHead | undefined,
): Array<RouterManagedTag> {
	const previousLinks = previousHead?.links ?? []
	const retained = tags.filter((tag) => {
		if (tag.tag === 'title') return false
		if (
			tag.tag === 'meta' &&
			contentNames.has(String(tag.attrs?.name ?? tag.attrs?.property))
		)
			return false
		if (
			tag.tag === 'link' &&
			(tag.attrs?.rel === 'canonical' ||
				previousLinks.some(
					(link) =>
						link.rel === tag.attrs?.rel && link.href === tag.attrs?.href,
				))
		)
			return false
		return true
	})
	const resolved = documentHead(head)
	const content: Array<RouterManagedTag> = resolved.meta.map((meta) =>
		'title' in meta
			? { tag: 'title', children: meta.title }
			: { tag: 'meta', attrs: meta },
	)
	for (const link of resolved.links ?? []) {
		if (
			![...retained, ...content].some(
				(tag) =>
					tag.tag === 'link' &&
					tag.attrs?.rel === link.rel &&
					tag.attrs?.href === link.href,
			)
		)
			content.push({ tag: 'link', attrs: link })
	}
	return [...retained, ...content]
}

/** Subscribe to the presented page's cache without starting another request. */
export function PageHead({
	overrideHead,
}: { overrideHead?: ResolvedDocumentHead } = {}) {
	const tags = useTags()
	const unmatched = useRouterState({
		select: (state) => state.matches.some((match) => match._notFound),
	})
	const resolvedOverride =
		overrideHead ?? (unmatched ? unavailableHead : undefined)
	const reference = useRouterState({
		select: (state) => {
			const match = state.matches.at(-1)
			if (
				!match ||
				match.status !== 'success' ||
				state.matches.some(
					(item) => item.status === 'error' || item.status === 'notFound',
				)
			)
				return undefined
			const loaderReference = isPageHeadReference(match.loaderData)
				? match.loaderData
				: undefined
			const queryReference = isPageHeadReference(match.context)
				? match.context
				: loaderReference
			if (!queryReference) return undefined
			return {
				pageHeadQueryKey: queryReference.pageHeadQueryKey,
				head: loaderReference?.head,
				selection: match.staticData.pageHeadSelection,
			}
		},
	})
	return resolvedOverride ? (
		<HeadTags tags={mergePageHeadTags(tags, resolvedOverride, undefined)} />
	) : reference ? (
		<QueryPageHead reference={reference} tags={tags} />
	) : (
		<HeadTags tags={tags} />
	)
}

function QueryPageHead({
	reference,
	tags,
}: {
	reference: PageHeadReference & {
		selection?: ComponentType<PageHeadSelectionProps>
	}
	tags: Array<RouterManagedTag>
}) {
	const client = useQueryClient()
	const queryKey = reference.pageHeadQueryKey
	const Selection = reference.selection
	// createPageQuery uses Query's default key hashing.
	const queryHash = hashKey(queryKey)
	const subscribe = useCallback(
		(onChange: () => void) => {
			const notify = notifyManager.batchCalls(onChange)
			return client.getQueryCache().subscribe((event) => {
				if (event.query.queryHash === queryHash) notify()
			})
		},
		[client, queryHash],
	)
	const getSnapshot = useCallback(
		() =>
			client.getQueryState<{
				head?: ResolvedDocumentHead
				pages?: Array<{ head?: ResolvedDocumentHead }>
			}>(queryKey),
		[client, queryKey],
	)
	// Reading the existing cache cannot change query options, retain an otherwise
	// unused query, or trigger transport. Start hydrates Query before rendering
	// route components, so successful SSR and hydration already have this state.
	// An absent state fails closed: GC after a denied read must not restore the
	// old loader head after the body observer has unmounted.
	const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
	if (!snapshot || isNotFound(snapshot.error))
		return (
			<HeadTags
				tags={mergePageHeadTags(tags, unavailableHead, reference.head)}
			/>
		)
	const fallback = snapshot.data?.head ?? snapshot.data?.pages?.[0]?.head
	const renderHead = (head = fallback) => (
		<HeadTags
			tags={head ? mergePageHeadTags(tags, head, reference.head) : tags}
		/>
	)
	return Selection ? (
		<Selection queryClient={client} queryKey={queryKey}>
			{renderHead}
		</Selection>
	) : (
		renderHead()
	)
}

function HeadTags({ tags }: { tags: Array<RouterManagedTag> }) {
	const nonce = useRouter().options.ssr?.nonce
	return (
		<>
			{tags.map((tag) => (
				<Asset
					{...tag}
					attrs={{ ...tag.attrs, nonce }}
					key={`tsr-meta-${JSON.stringify(tag)}`}
					nonce={nonce}
				/>
			))}
		</>
	)
}
