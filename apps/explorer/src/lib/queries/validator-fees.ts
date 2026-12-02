import type { QueryClient } from '@tanstack/react-query'
import type { Address } from 'ox'
import { fetchValidatorFees } from '#lib/server/validator-fees'
import { getTempoChain } from '#wagmi.config'

type Fees = Awaited<ReturnType<typeof fetchValidatorFees>>

export function validatorFeesQueryOptions(address: Address.Address) {
	return {
		queryKey: ['validator-fees', getTempoChain().id, address.toLowerCase()],
		queryFn: () => fetchValidatorFees({ data: address }),
		staleTime: 15_000,
		retry: false,
		// Each write keeps the later block, the poll's too: a slow read must not bring back fees paid out since.
		structuralSharing: (shown: unknown, read: unknown) => {
			const [a, b] = [shown as Fees | undefined, read as Fees]
			return a && BigInt(a.blockNumber) > BigInt(b.blockNumber) ? a : b
		},
	}
}

/**
 * Reloads `address`'s fees until the panel shows `block`, for up to a minute: the indexer trails receipts. Each read
 * is a full lookup, so they come 2 s apart, then 4, 8 and so on. Resolves to whether the panel shows it.
 */
export async function refetchValidatorFeesUntil(
	queryClient: QueryClient,
	address: Address.Address,
	block: bigint,
	signal: AbortSignal,
): Promise<boolean> {
	// Read apart from the shown query, where a failed read would replace the list with an alert.
	const { queryKey, queryFn } = validatorFeesQueryOptions(address)
	const reached = () => {
		const shown = queryClient.getQueryData<Fees>(queryKey)
		return shown !== undefined && BigInt(shown.blockNumber) >= block
	}
	// A deadline rather than a count of tries: each read can take its own 15 s. A read or a sleep still out when it
	// passes is not waited for.
	const deadline = Date.now() + 60_000
	const expired = new Promise<undefined>((resolve) =>
		setTimeout(resolve, 60_000),
	)
	for (
		let wait = 2_000;
		!reached() && !signal.aborted && Date.now() < deadline;
		wait *= 2
	) {
		const fees = await Promise.race([queryFn().catch(() => undefined), expired])
		if (signal.aborted) break
		if (fees) queryClient.setQueryData(queryKey, fees)
		if (!reached())
			await Promise.race([
				new Promise((resolve) => setTimeout(resolve, wait)),
				expired,
			])
	}
	return reached()
}
