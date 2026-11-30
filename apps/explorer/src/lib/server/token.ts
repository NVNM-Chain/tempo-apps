import { createServerFn } from '@tanstack/react-start'
import type { Address, Hex } from 'ox'
import { erc20Abi } from 'viem'
import { getChainId } from 'wagmi/actions'
import * as z from 'zod/mini'
import { TOKEN_COUNT_MAX } from '#lib/constants'
import { readHeldTokens } from '#lib/server/address-balances'
import { indexer } from '#lib/server/dex-indexer'
import { getTokensMetadata } from '#lib/server/verified-tokens'
import { zAddress } from '#lib/zod'
import { getBatchedClient, getWagmiConfig } from '#wagmi.config.ts'

const COUNT_CAP = TOKEN_COUNT_MAX
/** The most tokens an account's transfers are read for, a query each. */
const ACCOUNT_TOKENS_MAX = 10

/**
 * Resolves `total`/`totalCapped` for the numbered-pagination UI: prefer the
 * exact count when the API provides one, otherwise infer from the fetched
 * page (exact when the feed ends inside it). Totals are clamped to the
 * largest page-aligned row count inside the API's positional window so every
 * page the UI offers stays requestable.
 */
export function resolveTotal(options: {
	exactCount: number | undefined
	exactCountCapped?: boolean | undefined
	page: number
	limit: number
	rows: number
	exhausted: boolean
}): { total: number; totalCapped: boolean } {
	const { exactCount, exactCountCapped, page, limit, rows, exhausted } = options
	const maxNavigableRows = Math.floor(COUNT_CAP / limit) * limit
	if (exactCount !== undefined) {
		const totalCapped =
			Boolean(exactCountCapped) || exactCount > maxNavigableRows
		return {
			total: totalCapped ? maxNavigableRows : exactCount,
			totalCapped,
		}
	}
	if (exhausted)
		return {
			total: Math.min((page - 1) * limit + rows, maxNavigableRows),
			totalCapped: false,
		}
	return { total: maxNavigableRows, totalCapped: true }
}

const FetchTokenHoldersInputSchema = z.object({
	address: zAddress({ lowercase: true }),
	page: z.coerce.number().check(z.gte(1)),
	limit: z.coerce.number().check(z.gte(5), z.lte(200)),
})

export type FetchTokenHoldersInput = z.infer<
	typeof FetchTokenHoldersInputSchema
>

export type TokenHoldersApiResponse = {
	holders: Array<{
		address: Address.Address
		balance: string
	}>
	total: number
	totalCapped: boolean
	totalBalance: string
	/** Set when holders can't be computed (a plain ERC-20 past the log scan limit). */
	unavailable?: boolean | undefined
}

const EMPTY_HOLDERS_RESPONSE: TokenHoldersApiResponse = {
	holders: [],
	total: 0,
	totalCapped: false,
	totalBalance: '0',
}

export const fetchHolders = createServerFn({ method: 'POST' })
	.inputValidator((input) => FetchTokenHoldersInputSchema.parse(input))
	.handler(async ({ data }) => {
		try {
			if (data.page * data.limit > COUNT_CAP) return EMPTY_HOLDERS_RESPONSE
			const chainId = getChainId(getWagmiConfig())

			const [rows, [counted], supply] = await Promise.all([
				// `amount`, not `balance`: an alias would shadow the column in ORDER BY.
				// `holder` gives equal balances one order across pages.
				indexer(
					chainId,
					`SELECT holder, toString(balance) AS amount FROM token_balances_snapshot
					WHERE token = '${data.address}' AND balance > 0 ORDER BY balance DESC, holder
					LIMIT ${data.limit} OFFSET ${(data.page - 1) * data.limit}`,
				),
				indexer(
					chainId,
					`SELECT holder_count FROM token_holder_counts WHERE token = '${data.address}'`,
				),
				getBatchedClient()
					.readContract({
						address: data.address,
						abi: erc20Abi,
						functionName: 'totalSupply',
					})
					.catch(() => undefined),
			])

			return {
				holders: rows.map((row) => ({
					address: String(row.holder) as Address.Address,
					balance: String(row.amount),
				})),
				...resolveTotal({
					exactCount: counted ? Number(counted.holder_count) : undefined,
					page: data.page,
					limit: data.limit,
					rows: rows.length,
					exhausted: rows.length < data.limit,
				}),
				totalBalance: supply?.toString() ?? '0',
			}
		} catch (error) {
			console.error('Failed to fetch holders:', error)
			return EMPTY_HOLDERS_RESPONSE
		}
	})

const FetchTokenTransfersInputSchema = z.object({
	address: zAddress({ lowercase: true }),
	page: z.coerce.number().check(z.gte(1)),
	limit: z.coerce.number().check(z.gte(5), z.lte(200)),
	account: z.optional(zAddress({ lowercase: true })),
})

export type FetchTokenTransfersInput = z.infer<
	typeof FetchTokenTransfersInputSchema
>

export type TokenTransfersApiResponse = {
	transfers: Array<{
		id: string
		from: Address.Address
		to: Address.Address
		value: string
		transactionHash: Hex.Hex
		blockNumber: string
		timestamp: string | null
	}>
	total: number
	totalCapped: boolean
}

const EMPTY_TRANSFERS_RESPONSE: TokenTransfersApiResponse = {
	transfers: [],
	total: 0,
	totalCapped: false,
}

const FetchAccountTransfersInputSchema = z.object({
	account: zAddress({ lowercase: true }),
	page: z.coerce.number().check(z.gte(1)),
	limit: z.coerce.number().check(z.gte(5), z.lte(200)),
	direction: z.optional(z.enum(['in', 'out'])),
})

export type AccountTransfersApiResponse = {
	transfers: Array<{
		id: string
		from: Address.Address
		to: Address.Address
		value: string
		transactionHash: Hex.Hex
		blockNumber: string
		timestamp: string | null
		token: {
			address: Address.Address
			symbol: string
			decimals: number
			currency: string
		}
	}>
	total: number
	totalCapped: boolean
}

const EMPTY_ACCOUNT_TRANSFERS_RESPONSE: AccountTransfersApiResponse = {
	transfers: [],
	total: 0,
	totalCapped: false,
}

/** A page of transfers, newest first, and how many match. */
async function indexedTransfers(params: {
	chainId: number
	page: number
	limit: number
	token?: Address.Address | undefined
	account?: Address.Address | undefined
	direction?: 'in' | 'out' | undefined
}) {
	const { account, direction } = params
	const side =
		account &&
		(direction === 'in'
			? `"to" = '${account}'`
			: direction === 'out'
				? `"from" = '${account}'`
				: `("from" = '${account}' OR "to" = '${account}')`)
	const where = (token: string | undefined = params.token) => {
		const filters = [token && `token = '${token}'`, side].filter(Boolean)
		return filters.length ? `WHERE ${filters.join(' AND ')}` : ''
	}
	const offset = (params.page - 1) * params.limit
	const read = (token: string | undefined, take: number, skip: number) =>
		indexer(
			params.chainId,
			`SELECT token, "from", "to", toString(amount) AS value, tx_hash, block_num, log_idx,
				toUnixTimestamp(block_timestamp) AS timestamp
			FROM token_transfers ${where(token)}
			ORDER BY block_num DESC, log_idx DESC
			LIMIT ${take} OFFSET ${skip}`,
		)
	// `token_transfers` sorts by token, so only one token's transfers are read in block order: an
	// account's are read a token at a time. tidx names no tokens for the zero address.
	const held: Promise<string[]> =
		account && !params.token
			? readHeldTokens(params.chainId, account, ACCOUNT_TOKENS_MAX + 1)
			: Promise.resolve([])
	const [rows, counted] = await Promise.all([
		held.then(async (tokens) => {
			if (tokens.length === 1) return read(tokens[0], params.limit, offset)
			const reach = offset + params.limit
			// Several tokens' newest rows hold the page wherever it falls among them. With none, past
			// ACCOUNT_TOKENS_MAX of them or past COUNT_CAP rows, one query reads the page.
			if (
				tokens.length === 0 ||
				tokens.length > ACCOUNT_TOKENS_MAX ||
				tokens.length * reach > COUNT_CAP
			)
				return read(params.token, params.limit, offset)
			const newest = await Promise.all(
				tokens.map((token) => read(token, reach, 0)),
			)
			return newest
				.flat()
				.sort(
					(a, b) =>
						Number(b.block_num) - Number(a.block_num) ||
						Number(b.log_idx) - Number(a.log_idx),
				)
				.slice(offset, reach)
		}),
		// The total shows no more than COUNT_CAP: a row past it spares counting every match.
		indexer(
			params.chainId,
			`SELECT 1 AS more FROM token_transfers ${where()} LIMIT 1 OFFSET ${COUNT_CAP}`,
		).then(async ([more]) => {
			if (more) return COUNT_CAP + 1
			const [exact] = await indexer(
				params.chainId,
				`SELECT count() AS n FROM token_transfers ${where()}`,
			)
			return exact ? Number(exact.n) : undefined
		}),
	])
	return {
		transfers: rows.map((row) => ({
			id: `${row.tx_hash}-${row.log_idx}`,
			token: String(row.token) as Address.Address,
			from: String(row.from) as Address.Address,
			to: String(row.to) as Address.Address,
			value: String(row.value),
			transactionHash: String(row.tx_hash) as Hex.Hex,
			blockNumber: String(row.block_num),
			timestamp: String(row.timestamp),
		})),
		...resolveTotal({
			exactCount: counted,
			page: params.page,
			limit: params.limit,
			rows: rows.length,
			exhausted: rows.length < params.limit,
		}),
	}
}

/**
 * Token transfers where the account is sender or recipient, across all
 * tokens (the address page's account-scoped Transfers tab). Rows span
 * multiple contracts, so each carries its token's symbol/decimals.
 */
export const fetchAccountTransfers = createServerFn({ method: 'POST' })
	.inputValidator((input) => FetchAccountTransfersInputSchema.parse(input))
	.handler(async ({ data }) => {
		try {
			if (data.page * data.limit > COUNT_CAP)
				return EMPTY_ACCOUNT_TRANSFERS_RESPONSE
			const chainId = getChainId(getWagmiConfig())

			const page = await indexedTransfers({ chainId, ...data })
			const metadata = await getTokensMetadata(
				page.transfers.map((transfer) => transfer.token),
			)

			return {
				...page,
				transfers: page.transfers.map(({ token, ...transfer }, i) => ({
					...transfer,
					token: {
						address: token,
						symbol: metadata[i]?.symbol ?? '',
						decimals: metadata[i]?.decimals ?? 0,
						currency: metadata[i]?.currency ?? '',
					},
				})),
			}
		} catch (error) {
			console.error('Failed to fetch account transfers:', error)
			throw error
		}
	})

export const fetchTransfers = createServerFn({ method: 'POST' })
	.inputValidator((input) => FetchTokenTransfersInputSchema.parse(input))
	.handler(async ({ data }) => {
		try {
			if (data.page * data.limit > COUNT_CAP) return EMPTY_TRANSFERS_RESPONSE
			const chainId = getChainId(getWagmiConfig())

			return await indexedTransfers({
				chainId,
				page: data.page,
				limit: data.limit,
				token: data.address,
				account: data.account,
			})
		} catch (error) {
			console.error('Failed to fetch transfers:', error)
			throw error
		}
	})
