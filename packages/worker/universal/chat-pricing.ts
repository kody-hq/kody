/** Cloudflare R2 Standard, existing PAYG subscription. https://developers.cloudflare.com/r2/pricing/ */
export const chatDebitMeter = 'chat_r2'
export const chatDebitLabel = 'Chat attachments'

const priceChangeDay = '2027-03-15'
const markupPercent = 5
const withMarkup = (listMicroUsd: number) =>
	(listMicroUsd * (100 + markupPercent)) / 100
const oldGbMonth = withMarkup(15_000)
const newGbMonth = withMarkup(18_500)
const millionWrites = withMarkup(4_500_000)
const millionReads = withMarkup(360_000)

const dollars = (microUsd: number) => `$${microUsd / 1_000_000}`
export const chatRateSummary = `Chat attachments use credits only on eligible Pro plans with a positive balance. Rates are ${markupPercent}% above Cloudflare R2 Standard. Storage costs ${dollars(oldGbMonth)} per GB-month until March 15, 2027, then ${dollars(newGbMonth)}. Chunk writes cost ${dollars(millionWrites)} per million and reads cost ${dollars(millionReads)} per million.`

export type ChatUsageDay = {
	day: string
	peakBytes: number
	writes: number
	reads: number
}

/**
 * Price a UTC month to date. A GB-month is 30 daily peaks of 10^9 bytes.
 * Use a common denominator for storage and requests so fractional charges
 * accumulate together. Even ordinary uploads can exceed Number.MAX_SAFE_INTEGER
 * in the numerator. Only the final wallet amount is floored to micro-USD.
 */
export function chatCostMicroUsd(days: ReadonlyArray<ChatUsageDay>) {
	const byteDaysPerGbMonth = 30n * 1_000_000_000n
	const requestScale = byteDaysPerGbMonth / 1_000_000n
	let total = 0n
	for (const { day, peakBytes, writes, reads } of days) {
		const storageRate = day < priceChangeDay ? oldGbMonth : newGbMonth
		total += BigInt(peakBytes) * BigInt(storageRate)
		total +=
			(BigInt(writes) * BigInt(millionWrites) +
				BigInt(reads) * BigInt(millionReads)) *
			requestScale
	}
	const cost = Number(total / byteDaysPerGbMonth)
	if (!Number.isSafeInteger(cost) || cost < 0) {
		throw new Error('Invalid Chat charge.')
	}
	return cost
}
