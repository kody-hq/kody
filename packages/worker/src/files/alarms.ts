/** File cleanup, transfer recovery and collaboration share one alarm per object. */
export async function scheduleFileAlarm(
	storage: Pick<DurableObjectTransaction, 'getAlarm' | 'setAlarm'>,
	at = Date.now() + 5000,
) {
	const current = await storage.getAlarm()
	if (current !== null && current <= at) return current
	await storage.setAlarm(at)
	return at
}
