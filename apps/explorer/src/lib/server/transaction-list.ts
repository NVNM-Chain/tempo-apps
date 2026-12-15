import { getChainId } from 'wagmi/actions'
import { knownSignature } from '#lib/domain/contracts'
import { distinct, indexer, list, snapshotted } from '#lib/server/dex-indexer'
import { getWagmiConfig } from '#wagmi.config'

export type ListedTransaction = {
	hash: `0x${string}`
	block: number
	timestamp: number
	from: `0x${string}`
	to: `0x${string}` | null
	method: string | null
	failed: boolean
}

/** A call's function name from the known ABIs, else its selector; none for calldata too short for one. */
function method(selector: string): string | null {
	if (selector.length < 10) return null
	return knownSignature(selector as `0x${string}`)?.split('(')[0] ?? selector
}

/** How many transactions are indexed, counted once a minute: `FINAL` reads the whole table. */
export const countTransactions = snapshotted(async () => {
	const [counted] = await indexer(
		getChainId(getWagmiConfig()),
		'SELECT count() AS n FROM txs FINAL',
	)
	return Number(counted?.n ?? 0)
}, 60_000)

/** Indexed transactions, newest first, with their method and whether they failed. */
export async function readTransactions(
	chainId: number,
	limit: number,
	offset = 0,
): Promise<ListedTransaction[]> {
	const rows = distinct(
		await indexer(
			chainId,
			`SELECT hash, block_num, toUnixTimestamp(block_timestamp) AS at, "from", "to" FROM txs
			ORDER BY block_num DESC, idx DESC LIMIT ${limit} OFFSET ${offset}`,
		),
		'hash',
	)
	if (!rows.length) return []
	// Both tables sort by block, so the page's blocks spare a scan of every hash. Calldata read
	// with the page would be opened in every part to find the newest rows.
	const page = (hash: string) =>
		`block_num >= ${Number(rows.at(-1)?.block_num)} AND block_num <= ${Number(rows[0]?.block_num)}
			AND ${hash} IN (${list(rows.map((row) => String(row.hash)))})`
	const [calls, receipts] = await Promise.all([
		indexer(
			chainId,
			`SELECT hash, left(input, 10) AS selector FROM txs WHERE ${page('hash')}`,
		),
		indexer(
			chainId,
			`SELECT tx_hash, status FROM receipts WHERE ${page('tx_hash')}`,
		),
	])
	const selector = new Map(
		calls.map((row) => [String(row.hash), String(row.selector)]),
	)
	const failed = new Set(
		receipts
			.filter((row) => Number(row.status) === 0)
			.map((row) => String(row.tx_hash)),
	)
	return rows.map((row) => ({
		hash: String(row.hash) as `0x${string}`,
		block: Number(row.block_num),
		timestamp: Number(row.at),
		from: String(row.from) as `0x${string}`,
		to: row.to ? (String(row.to) as `0x${string}`) : null,
		method: method(selector.get(String(row.hash)) ?? ''),
		failed: failed.has(String(row.hash)),
	}))
}
