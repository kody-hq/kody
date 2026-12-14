import { isRecord } from '@kody-internal/shared/is-record.ts'

export function parseSupplierInventoryManifest(
	content: string | null | undefined,
) {
	if (typeof content !== 'string') return null
	try {
		const parsed: unknown = JSON.parse(content)
		return isRecord(parsed) ? parsed : null
	} catch (error) {
		if (error instanceof SyntaxError) return null
		throw error
	}
}

export function explicitCredentialSuppliers(slots: Record<string, unknown>) {
	const suppliers = new Map<
		string,
		{ supplier: 'publisher' | 'executor'; required: boolean }
	>()
	for (const [key, slot] of Object.entries(slots)) {
		if (
			isRecord(slot) &&
			(slot.supplier === 'publisher' || slot.supplier === 'executor')
		) {
			suppliers.set(key, {
				supplier: slot.supplier,
				required: slot.required !== false,
			})
		}
	}
	return suppliers
}

export function hasCredentialSupplierMismatch(
	rawClosure: Array<unknown>,
	explicitSuppliers: ReturnType<typeof explicitCredentialSuppliers>,
) {
	const storedNeeds = new Map(
		rawClosure.filter(isRecord).map((need) => [need.key, need]),
	)
	return [...explicitSuppliers].some(([key, { supplier, required }]) => {
		const stored = storedNeeds.get(key)
		return (
			stored?.supplier !== supplier ||
			(supplier === 'executor' && (stored.required !== false) !== required)
		)
	})
}
