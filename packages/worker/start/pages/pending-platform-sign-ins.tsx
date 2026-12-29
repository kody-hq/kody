import { useState, useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { normalizeProviderKey } from '@kody-internal/shared/url-hosts.ts'
import { checkConnectSubmission } from '#start/server/connect-integration'
import { Inline } from '../components/layout.tsx'
import { Button } from '../components/button.tsx'
import { settleCredentialConnectionResources } from '../connection-resource-settlement.ts'
import {
	forgetSubmission,
	pendingSubmissions,
	readSubmissions,
	previousGrantNotice,
	subscribeToSubmissions,
	type PlatformSubmission,
	type SubmissionScope,
} from '../platform-submissions.ts'
import { AccountManagementMessage } from './account-management-components.tsx'

export function PendingPlatformSignIns(
	props: SubmissionScope & {
		name?: string
		platformAppSlug?: string
	},
) {
	const raw = useSyncExternalStore(
		subscribeToSubmissions,
		() => readSubmissions(props),
		() => null,
	)
	if (!raw || !props.orgSlug) return null
	const orgSlug = props.orgSlug
	return pendingSubmissions(raw)
		.filter(
			(item) =>
				(!props.name ||
					normalizeProviderKey(item.name) ===
						normalizeProviderKey(props.name)) &&
				(!props.platformAppSlug ||
					item.platformAppSlug === props.platformAppSlug),
		)
		.map((item) => (
			<CheckSignIn
				key={item.attemptId}
				item={item}
				actorKey={props.actorKey}
				orgSlug={orgSlug}
			/>
		))
}

function CheckSignIn({
	item,
	actorKey,
	orgSlug,
}: {
	item: PlatformSubmission
	actorKey: string | null
	orgSlug: string
}) {
	const client = useQueryClient()
	const check = useServerFn(checkConnectSubmission)
	const [status, setStatus] = useState<
		'pending' | 'checking' | 'saved' | 'review' | 'unknown' | 'error'
	>('pending')
	const saved = status === 'saved' || status === 'review'
	const { attemptId, name, platformAppSlug } = item
	async function confirm() {
		setStatus('checking')
		try {
			const result = await check({
				data: { orgSlug, attemptId, name, platformAppSlug },
			})
			if (!result?.saved) {
				setStatus('unknown')
				return
			}
			setStatus(result.reviewPreviousGrant ? 'review' : 'saved')
			void settleCredentialConnectionResources(client, actorKey, orgSlug, [
				'loadIntegrationPlatformCatalog',
			])
		} catch {
			setStatus('error')
		}
	}
	return (
		<Inline>
			<AccountManagementMessage tone={status === 'error' ? 'error' : 'info'}>
				{saved ? (
					<>
						Kody saved the sign-in for <strong>{name}</strong>.{' '}
						{status === 'review'
							? previousGrantNotice
							: 'Check Credentials for current access.'}
					</>
				) : status === 'error' ? (
					<>
						Couldn’t check <strong>{name}</strong>. Try checking again.
					</>
				) : status === 'unknown' ? (
					<>
						No confirmation yet for <strong>{name}</strong>. Wait a moment and
						check again before restarting.
					</>
				) : (
					<>
						Check whether <strong>{name}</strong> was saved before signing in
						again.
					</>
				)}
			</AccountManagementMessage>
			{!saved ? (
				<Button
					type="button"
					variant="secondary"
					size="sm"
					disabled={status === 'checking'}
					onClick={() => void confirm()}
					pending={status === 'checking'}
					pendingLabel="Checking…"
				>
					Check sign-in
				</Button>
			) : null}
			<Button
				type="button"
				variant="ghost"
				size="sm"
				onClick={() => forgetSubmission({ actorKey, orgSlug }, attemptId)}
			>
				Dismiss
			</Button>
		</Inline>
	)
}
