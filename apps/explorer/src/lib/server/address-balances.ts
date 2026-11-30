import { createServerFn } from '@tanstack/react-start'
import type { Address } from 'ox'
import { erc20Abi, formatUnits } from 'viem'
import { getChainId } from 'wagmi/actions'

import type { BalancesResponse, TokenBalance } from '#lib/address-balances'
import { addressOf, indexer } from '#lib/server/dex-indexer'
import {
	getTokensMetadata,
	getVerifiedTokens,
} from '#lib/server/verified-tokens'
import { zAddress } from '#lib/zod'
import { getBatchedClient, getWagmiConfig } from '#wagmi.config.ts'

export const TIP20_DECIMALS = 6
export const MAX_TOKENS = 50

/** USD-denominated tokens first by value, then others by raw balance. */
function sortBalances(balances: TokenBalance[]): TokenBalance[] {
	return balances.sort((a, b) => {
		const aIsUsd = a.currency === 'USD'
		const bIsUsd = b.currency === 'USD'

		if (aIsUsd && bIsUsd) {
			const aValue = Number(
				formatUnits(BigInt(a.balance), a.decimals ?? TIP20_DECIMALS),
			)
			const bValue = Number(
				formatUnits(BigInt(b.balance), b.decimals ?? TIP20_DECIMALS),
			)
			return bValue - aValue
		}

		if (aIsUsd) return -1
		if (bIsUsd) return 1

		return Number(BigInt(b.balance) - BigInt(a.balance))
	})
}

/**
 * At most `limit` tokens `holder`'s balance has changed in. `address_holder_deltas` sorts by
 * holder, then token: the first and the last are a row each, and only those between are scanned.
 */
export async function readHeldTokens(
	chainId: number,
	holder: string,
	limit: number,
): Promise<Address.Address[]> {
	const held = `FROM address_holder_deltas WHERE holder = '${holder}'`
	const [first, last] = await Promise.all(
		['ASC', 'DESC'].map((order) =>
			indexer(
				chainId,
				`SELECT token ${held} ORDER BY token ${order} LIMIT 1`,
			).then(([row]) => addressOf(row?.token)),
		),
	)
	if (!first || !last) return []
	if (first === last) return [first]
	const between = await indexer(
		chainId,
		`SELECT DISTINCT token ${held} AND token > '${first}' AND token < '${last}' LIMIT ${limit}`,
	)
	return [
		first,
		...between.flatMap((row) => addressOf(row.token) ?? []),
		last,
	].slice(0, limit)
}

/**
 * The address's `maxTokens` largest balances, read from the node for the tokens
 * tidx has seen it hold and every listed token: tidx misses balances set at genesis.
 */
export async function fetchAddressBalancesData(params: {
	address: Address.Address
	chainId: number
	maxTokens?: number | undefined
}): Promise<BalancesResponse> {
	const { address, chainId } = params
	const maxTokens = params.maxTokens ?? MAX_TOKENS

	const [held, listed] = await Promise.all([
		readHeldTokens(chainId, address.toLowerCase(), maxTokens),
		getVerifiedTokens(chainId),
	])
	const tokens = [
		...new Set([...held, ...listed.map((token) => token.address)]),
	]

	const client = getBatchedClient()
	const [amounts, metadata] = await Promise.all([
		Promise.all(
			tokens.map((token) =>
				client
					.readContract({
						address: token,
						abi: erc20Abi,
						functionName: 'balanceOf',
						args: [address],
					})
					.catch(() => undefined),
			),
		),
		getTokensMetadata(tokens),
	])
	const balances = tokens.flatMap((token, i): TokenBalance[] => {
		const balance = amounts[i]
		return balance ? [{ token, balance: String(balance), ...metadata[i] }] : []
	})

	return { balances: sortBalances(balances).slice(0, maxTokens) }
}

export const fetchAddressBalances = createServerFn({ method: 'GET' })
	.inputValidator((input) => zAddress().parse(input))
	.handler(({ data }) =>
		fetchAddressBalancesData({
			address: data,
			chainId: getChainId(getWagmiConfig()),
		}),
	)
