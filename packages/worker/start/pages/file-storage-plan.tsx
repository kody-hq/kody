/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { usePageInvalidation } from '../page-invalidation.ts'
import { filesAccessResources } from '../files-query.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import {
	filePackBytes,
	filePackPriceCents,
	maxFilePacks,
} from '#universal/file-storage.ts'
import { formatTimestampDate } from '../components/local-timestamp.tsx'
import { colors, typography } from '#universal/styles/tokens.ts'
import {
	readFileStoragePlan,
	previewFileStorageChange,
	confirmFileStorageChange,
	fileStoragePaymentMethod,
} from '#start/server/file-storage'
import { Button } from '../components/button.tsx'
import { Select } from '../components/input.tsx'
import { Field } from '../components/field.tsx'
import { inlineCss, stackCss } from '../components/layout.tsx'
import { formatStorageSize } from './workspace-storage-controls.tsx'

type Plan = Awaited<ReturnType<typeof readFileStoragePlan>>
type Quote = Extract<
	Awaited<ReturnType<typeof previewFileStorageChange>>,
	{ ok: true }
>['value']
const muted = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
	lineHeight: 1.5,
}
function usd(cents: number) {
	return (cents / 100).toLocaleString('en-US', {
		currency: 'USD',
		style: 'currency',
		minimumFractionDigits: cents % 100 ? 2 : 0,
	})
}

export function StoragePlan({
	orgSlug,
	plan,
	usedBytes,
	external,
	busy,
	onBusy,
	onChanged,
	onCheckout,
	onCheckPayment,
}: {
	orgSlug: string
	plan: Plan
	usedBytes: number | null
	external: boolean
	busy: boolean
	onBusy: (busy: boolean) => void
	onChanged: () => Promise<void>
	onCheckout?: () => void
	onCheckPayment?: () => Promise<boolean>
}) {
	const [interval, setInterval] = useState(plan.interval)
	const [waiting, setWaiting] = useState(false)
	const [portal, setPortal] = useState('')
	const canBuy = plan.canAdd && !external
	const stopOnly = plan.paymentRequired || plan.awaitingPayment
	const limit = canBuy ? maxFilePacks : stopOnly ? 0 : plan.packs
	const [quantity, setQuantity] = useState(
		stopOnly && !plan.canceling
			? 0
			: plan.packs ||
					Math.min(
						limit,
						Math.max(
							1,
							Math.ceil(
								((usedBytes ?? 0) - plan.baseBytes + 1) / filePackBytes,
							),
						),
					),
	)
	const [quote, setQuote] = useState<Quote>()
	const [error, setError] = useState('')
	const recurring = (packs: number) =>
		`${usd(filePackPriceCents[interval] * packs)}/${interval}`
	const end = plan.periodEnd
		? formatTimestampDate(new Date(plan.periodEnd * 1000).toISOString())
		: null
	async function paymentMethod() {
		onBusy(true)
		setError('')
		try {
			const result = await fileStoragePaymentMethod({ data: { orgSlug } })
			if (result.ok) setPortal(result.value.url)
			else setError(result.message)
		} catch {
			setError('We couldn’t open your payment settings. Try again.')
		} finally {
			onBusy(false)
		}
	}
	async function change() {
		onBusy(true)
		setError('')
		try {
			if (!quote) {
				const result = await previewFileStorageChange({
					data: { orgSlug, quantity, interval },
				})
				if (!result.ok) {
					setError(result.message)
					return
				}
				setQuote(result.value)
				return
			}
			if (quote.action === 'checkout') {
				if (!(await onCheckPayment?.()))
					setError('Payment hasn’t been confirmed yet.')
				return
			}
			const result = await confirmFileStorageChange({
				data: { orgSlug, token: quote.token },
			})
			if (!result.ok) {
				setQuote(undefined)
				setError(result.message)
				return
			}
			setQuote(undefined)
			await onChanged()
		} catch (reason) {
			setQuote(undefined)
			setError(
				reason instanceof Error
					? reason.message
					: 'We couldn’t verify the charge. Check Billing before trying again.',
			)
		} finally {
			onBusy(false)
		}
	}

	if (plan.processing)
		return (
			<p role="status" css={muted}>
				Waiting for payment confirmation. Your files are still available.
			</p>
		)
	if (!plan.canChange && !canBuy)
		return plan.packs ? (
			<p css={muted}>
				You have {formatStorageSize(plan.packs * filePackBytes)} of extra
				storage. Contact support to change it.
			</p>
		) : null

	return (
		<div css={stackCss('sm')}>
			{!quote ? (
				<>
					{plan.packs > 0 && (
						<div css={inlineCss('xs', 'center', 'between')}>
							<p css={muted}>
								{plan.renewing ? (
									'Your renewal is processing. You can keep using your current space.'
								) : plan.awaitingPayment ? (
									'Extra storage will be available once Stripe confirms payment.'
								) : plan.paymentRequired ? (
									'Payment failed. Update your card to restore your extra storage.'
								) : plan.canceling ? (
									<>
										Your extra {formatStorageSize(plan.packs * filePackBytes)}{' '}
										ends on {end}.
									</>
								) : (
									`You pay ${recurring(plan.packs)} for ${formatStorageSize(plan.packs * filePackBytes)} of extra storage.`
								)}
							</p>
							{portal ? (
								<Button
									size="xs"
									variant="secondary"
									reloadDocument
									href={portal}
									target="_blank"
									rel="noopener noreferrer"
								>
									Open Stripe
								</Button>
							) : (
								<Button
									size="xs"
									variant="ghost"
									type="button"
									disabled={busy}
									onClick={paymentMethod}
								>
									Update card
								</Button>
							)}
						</div>
					)}
					{plan.canceling ? (
						canBuy && (
							<div>
								<Button
									type="button"
									size="sm"
									variant="secondary"
									disabled={busy}
									onClick={change}
								>
									Keep extra storage
								</Button>
							</div>
						)
					) : (
						<div css={inlineCss('sm', 'end', 'between')}>
							<Field label="Extra storage" css={{ flex: '1 1 11rem' }}>
								<Select
									value={quantity}
									disabled={busy}
									onChange={(event) => {
										setError('')
										setQuantity(Number(event.target.value))
									}}
								>
									{plan.packs > 0 && (
										<option value={0}>No extra storage</option>
									)}
									{Array.from({ length: limit }, (_, i) => (
										<option key={i} value={i + 1}>
											{formatStorageSize((i + 1) * filePackBytes)} for{' '}
											{recurring(i + 1)}
										</option>
									))}
								</Select>
							</Field>
							{plan.packs === 0 && plan.intervals.length > 1 && (
								<Field label="Billing">
									<Select
										value={interval}
										disabled={busy}
										onChange={(event) => {
											setError('')
											setInterval(
												event.target.value === 'year' ? 'year' : 'month',
											)
										}}
									>
										<option value="month">Monthly</option>
										<option value="year">Yearly</option>
									</Select>
								</Field>
							)}
							<Button
								type="button"
								variant="primary"
								size="sm"
								onClick={change}
								pending={busy}
								pendingLabel="Checking price…"
								disabled={quantity === plan.packs || busy}
							>
								{plan.packs ? 'Review change' : 'Add storage'}
							</Button>
						</div>
					)}
				</>
			) : (
				<div css={stackCss('sm')}>
					<div css={inlineCss('sm', 'center', 'between')}>
						<span>
							{quote.action === 'stop' ? (
								<>Workspace total after {end}</>
							) : (
								'New workspace total'
							)}
						</span>
						<strong>{formatStorageSize(quote.includedBytes)}</strong>
					</div>
					<div css={inlineCss('sm', 'center', 'between')}>
						<span>
							{quote.action === 'checkout'
								? 'Extra storage'
								: quote.action === 'stop'
									? 'Future storage payments'
									: 'Extra storage at renewal'}
						</span>
						<strong>{quote.quantity ? recurring(quote.quantity) : '$0'}</strong>
					</div>
					{quote.action === 'checkout' ? (
						<p css={muted}>
							Storage is billed separately from usage credits. It renews each{' '}
							{interval} until you cancel. Stripe shows any tax before you pay.
						</p>
					) : (
						<>
							{quote.action !== 'stop' && (
								<div css={inlineCss('sm', 'center', 'between')}>
									<span>Due today</span>
									<strong>{usd(quote.dueCents)}</strong>
								</div>
							)}
							{quote.totalCents < 0 && (
								<p css={muted}>
									{usd(-quote.totalCents)} will be credited to your storage
									bill.
								</p>
							)}
						</>
					)}
					{(usedBytes === null || quote.action === 'stop') &&
						quote.quantity < plan.packs &&
						!external &&
						(usedBytes ?? 0) < quote.includedBytes && (
							<p css={muted}>
								If your files exceed the new limit, you can still open and
								download them. Free up space to save new files.
							</p>
						)}
					{usedBytes !== null &&
						usedBytes >= quote.includedBytes &&
						!external && (
							<p role="status" css={{ ...muted, color: colors.warningText }}>
								You’ll be out of space. Your files stay available to view and
								download. Free up space before saving anything new.
							</p>
						)}
					<div css={inlineCss('sm', 'center', 'end')}>
						<Button
							type="button"
							variant="secondary"
							size="sm"
							disabled={busy}
							onClick={() => {
								setQuote(undefined)
								setWaiting(false)
								setError('')
							}}
						>
							Back
						</Button>
						{quote.action === 'checkout' ? (
							<>
								{waiting && (
									<Button
										type="button"
										variant="secondary"
										size="sm"
										disabled={busy}
										onClick={change}
									>
										Check payment
									</Button>
								)}
								<Button
									variant="primary"
									size="sm"
									href={quote.url}
									reloadDocument
									target="_blank"
									rel="noopener noreferrer"
									onClick={() => {
										setWaiting(true)
										onCheckout?.()
									}}
								>
									Continue to payment
								</Button>
							</>
						) : (
							<Button
								type="button"
								variant="primary"
								size="sm"
								pending={busy}
								pendingLabel="Saving…"
								disabled={busy}
								onClick={change}
							>
								{quote.action === 'stop'
									? 'Stop renewal'
									: quote.action === 'resume'
										? 'Resume renewal'
										: quote.dueCents > 0
											? `Confirm and pay ${usd(quote.dueCents)}`
											: 'Confirm change'}
							</Button>
						)}
					</div>
				</div>
			)}
			{error && (
				<p role="alert" css={{ margin: 0, color: colors.danger }}>
					{error}
				</p>
			)}
		</div>
	)
}

// Billing can reduce existing charges even if Files is unavailable. New
// purchases start in Files, where the owner can see usage and any connected bucket.
export function BillingStoragePlan({
	orgSlug,
	onDone,
}: {
	orgSlug: string
	onDone: () => void
}) {
	const [busy, setBusy] = useState(false)
	const { actorKey } = useMatchedPageScope()
	const refresh = usePageInvalidation([
		...filesAccessResources,
		'loadBillingPage',
	])
	const plan = useQuery({
		queryKey: ['file-storage-plan', actorKey, orgSlug],
		meta: { actorKey },
		queryFn: ({ signal }) => readFileStoragePlan({ data: { orgSlug }, signal }),
		retry: false,
		refetchOnWindowFocus: false,
	})
	if (plan.isPending) return <LoadingIndicator label="Checking storage plan" />
	if (!plan.data?.packs || !plan.data.canChange)
		return (
			<p role="alert" css={muted}>
				We couldn’t verify your storage subscription. Refresh Billing or contact
				support.
			</p>
		)
	return (
		<StoragePlan
			key={plan.data.packs}
			orgSlug={orgSlug}
			plan={{ ...plan.data, canAdd: false }}
			usedBytes={null}
			external={false}
			busy={busy}
			onBusy={setBusy}
			onChanged={async () => {
				await Promise.all([plan.refetch(), refresh()])
				onDone()
			}}
		/>
	)
}
