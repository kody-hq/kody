/** @jsxImportSource @emotion/react */
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import {
	readAdminFileStorageQuota,
	updateAdminFileStorageQuota,
} from '#start/server/admin-controls'
import { fieldCss, fieldLabelCss } from '#universal/styles/style-primitives.ts'
import {
	AccountManagementMessage,
	AccountManagementPanel,
} from './account-management-components.tsx'

import { filePackBytes } from '#universal/file-storage.ts'
import { formatStorageSize } from './workspace-storage-controls.tsx'
import { Input } from '../components/input.tsx'
import { Button } from '../components/button.tsx'
import { spacing } from '#universal/styles/tokens.ts'

const bytesPerGB = 1_000_000_000

export function AdminFileStorageQuota({ orgId }: { orgId?: string }) {
	const client = useQueryClient()
	const queryKey = ['admin-file-storage-quota', orgId] as const
	const quota = useQuery({
		queryKey,
		queryFn: () => readAdminFileStorageQuota({ data: { orgId } }),
	})
	const [reason, setReason] = useState('')
	const quotaInput = useRef<HTMLInputElement>(null)
	const save = useMutation({
		mutationFn: (bytes: number | null) =>
			updateAdminFileStorageQuota({ data: { orgId, bytes, reason } }),
		onSuccess: (result) => {
			client.setQueryData(queryKey, result)
			if (quotaInput.current) {
				quotaInput.current.value = String(result.includedBytes / bytesPerGB)
			}
			setReason('')
			void client.invalidateQueries({ queryKey: ['admin-file-storage-quota'] })
		},
	})
	const data = quota.data
	return (
		<AccountManagementPanel
			title={orgId ? 'File storage quota' : 'Default file storage quota'}
		>
			{quota.isPending && <p role="status">Loading quota…</p>}
			{quota.isError && (
				<p role="alert">Could not load the file storage quota.</p>
			)}
			{orgId && data && data.packs > 0 && (
				<p>
					This workspace pays for{' '}
					{formatStorageSize(data.packs * filePackBytes)} of extra storage.
					Overriding the total limit won’t change the bill.
				</p>
			)}
			{data && (
				<form
					aria-label={
						orgId
							? 'Organization file storage quota'
							: 'Default file storage quota'
					}
					css={{
						display: 'flex',
						flexWrap: 'wrap',
						alignItems: 'end',
						gap: spacing.md,
					}}
					onSubmit={(event) => {
						event.preventDefault()
						const value = new FormData(event.currentTarget).get('quota')
						if (typeof value !== 'string' || !value) return
						const bytes = Math.round(Number(value) * bytesPerGB)
						if (Number(value) > 0 && bytes === 0) {
							quotaInput.current?.setCustomValidity(
								'Enter zero or at least 0.000000001 GB (1 byte).',
							)
							quotaInput.current?.reportValidity()
							return
						}
						save.mutate(bytes)
					}}
				>
					<label css={fieldCss}>
						<span css={fieldLabelCss}>Storage limit (GB)</span>
						<Input
							ref={quotaInput}
							key={data.includedBytes}
							onChange={(event) => event.currentTarget.setCustomValidity('')}
							name="quota"
							type="number"
							min="0"
							max={Number.MAX_SAFE_INTEGER / bytesPerGB}
							step="any"
							required
							defaultValue={data.includedBytes / bytesPerGB}
						/>
					</label>
					<label css={fieldCss}>
						<span css={fieldLabelCss}>Reason</span>
						<Input
							required
							maxLength={500}
							value={reason}
							onChange={(event) => setReason(event.target.value)}
						/>
					</label>
					<Button
						variant="secondary"
						size="sm"
						type="submit"
						disabled={save.isPending}
					>
						{orgId ? 'Save override' : 'Save default'}
					</Button>
					{orgId && data.overrideBytes !== null && (
						<Button
							variant="secondary"
							size="sm"
							type="button"
							disabled={save.isPending || !reason.trim()}
							onClick={() => save.mutate(null)}
						>
							{data.packs
								? `Use default + extra storage (${formatStorageSize(data.defaultBytes ? data.defaultBytes + data.packs * filePackBytes : 0)})`
								: `Use default (${formatStorageSize(data.defaultBytes)})`}
						</Button>
					)}
					{save.isSuccess && <span role="status">Quota saved.</span>}
				</form>
			)}
			{save.isError && (
				<AccountManagementMessage tone="error">
					{save.error.message}
				</AccountManagementMessage>
			)}
		</AccountManagementPanel>
	)
}
