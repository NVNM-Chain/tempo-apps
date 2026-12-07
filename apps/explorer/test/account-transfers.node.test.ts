import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchAccountTransfers } from '#lib/server/token'

const { indexer, metadata } = vi.hoisted(() => ({
	indexer: vi.fn(),
	metadata: vi.fn(),
}))

vi.mock('@tanstack/react-start', async (importOriginal) => ({
	...(await importOriginal<typeof import('@tanstack/react-start')>()),
	createServerFn: () => ({
		inputValidator: (validate: (data: unknown) => unknown) => ({
			handler:
				(handler: (input: { data: unknown }) => unknown) =>
				(input: { data: unknown }) =>
					handler({ data: validate(input.data) }),
		}),
	}),
}))

vi.mock('#lib/server/dex-indexer', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/server/dex-indexer')>()),
	indexer,
}))
vi.mock('#lib/server/verified-tokens', () => ({
	getTokensMetadata: metadata,
}))

vi.mock('#wagmi.config.ts', () => ({
	getWagmiConfig: () => ({ state: { chainId: 4217 } }),
}))

const account = '0x286ad6cfc7279c8a6d86d15dcefcb77a65aa7e92'
const [A, B] = [`0x${'a'.repeat(40)}`, `0x${'b'.repeat(40)}`]

/** Answers the account's tokens, its transfer pages and a count of 12; no row past the cap. */
function answer(
	rows: {
		tokens?: string[]
		transfers?: (sql: string) => Record<string, unknown>[]
	} = {},
) {
	indexer.mockImplementation(async (_chainId: number, sql: string) => {
		if (sql.includes('address_holder_deltas')) {
			const tokens = rows.tokens ?? []
			const asked = sql.includes('ASC')
				? tokens.slice(0, 1)
				: sql.includes('DESC')
					? tokens.slice(-1)
					: tokens.slice(1, -1)
			return asked.map((token) => ({ token }))
		}
		if (sql.includes('count()')) return [{ n: 12 }]
		return sql.includes('ORDER BY') ? (rows.transfers?.(sql) ?? []) : []
	})
}

const queries = () => indexer.mock.calls.map(([, sql]) => sql as string)

beforeEach(() => {
	indexer.mockReset()
	metadata.mockReset().mockResolvedValue([])
	answer()
})

describe('account transfer direction', () => {
	it.each([
		{
			direction: undefined,
			predicate: `("from" = '${account}' OR "to" = '${account}')`,
		},
		{ direction: 'in' as const, predicate: `"to" = '${account}'` },
		{ direction: 'out' as const, predicate: `"from" = '${account}'` },
	])('requests the $direction feed with its filtered count', async ({
		direction,
		predicate,
	}) => {
		const result = await fetchAccountTransfers({
			data: { account, page: 2, limit: 10, direction },
		})

		// The page and its count read the same one predicate.
		const transfers = queries().filter((sql) => sql.includes('token_transfers'))
		for (const sql of transfers) expect(sql).toContain(`WHERE ${predicate}`)
		expect(
			transfers.find((sql) => sql.includes('ORDER BY block_num')),
		).toContain('LIMIT 10 OFFSET 10')
		expect(result).toEqual({ transfers: [], total: 12, totalCapped: false })
	})

	it('reads one token’s transfers in the token’s block order', async () => {
		answer({ tokens: [A] })

		await fetchAccountTransfers({ data: { account, page: 2, limit: 10 } })
		expect(queries().find((sql) => sql.includes('ORDER BY block_num'))).toMatch(
			new RegExp(
				`WHERE token = '${A}' AND \\("from" = .*LIMIT 10 OFFSET 10`,
				's',
			),
		)
	})

	it('merges several tokens’ newest transfers into the page', async () => {
		// Blocks 9, 7, 5… of one token and 8, 6, 4… of the other.
		answer({
			tokens: [A, B],
			transfers: (sql) =>
				[9, 7, 5, 3, 1].map((block) => ({
					tx_hash: '0x1',
					log_idx: 0,
					block_num: sql.includes(`token = '${A}'`) ? block : block - 1,
				})),
		})

		const { transfers } = await fetchAccountTransfers({
			data: { account, page: 2, limit: 5 },
		})
		expect(transfers.map((transfer) => transfer.blockNumber)).toEqual([
			'4',
			'3',
			'2',
			'1',
			'0',
		])
		const reads = queries().filter((sql) => sql.includes('ORDER BY block_num'))
		expect(reads).toHaveLength(2)
		for (const sql of reads) expect(sql).toContain('LIMIT 10 OFFSET 0')
	})

	it.each([
		[
			'tokens',
			Array.from({ length: 11 }, (_, i) => `0x${`${i}`.padStart(40, 'c')}`),
			1,
		],
		['rows of several tokens', [A, B], 600],
	])('reads the account’s page at once past too many %s', async (_, tokens, page) => {
		answer({ tokens })

		await fetchAccountTransfers({ data: { account, page, limit: 10 } })
		const reads = queries().filter((sql) => sql.includes('ORDER BY block_num'))
		expect(reads).toHaveLength(1)
		expect(reads[0]).not.toContain('token =')
		expect(reads[0]).toContain(`LIMIT 10 OFFSET ${(page - 1) * 10}`)
	})

	// In place of upstream's Tempo API test: the page shows a fiat amount only for a listed token.
	it('carries each token’s currency, for the page to gate', async () => {
		metadata.mockResolvedValue([
			{ symbol: 'FAKE', decimals: 6, currency: 'USD' },
		])
		answer({
			tokens: [A],
			transfers: () => [{ token: A, tx_hash: '0x1', log_idx: 0, block_num: 1 }],
		})

		const { transfers } = await fetchAccountTransfers({
			data: { account, page: 1, limit: 10 },
		})
		expect(transfers[0]?.token).toEqual({
			address: A,
			symbol: 'FAKE',
			decimals: 6,
			currency: 'USD',
		})
	})

	it('does not count past what the total shows', async () => {
		indexer.mockImplementation(async (_chainId: number, sql: string) =>
			sql.includes('OFFSET 10000') ? [{ more: 1 }] : [],
		)

		await expect(
			fetchAccountTransfers({ data: { account, page: 1, limit: 10 } }),
		).resolves.toMatchObject({ total: 10_000, totalCapped: true })
		expect(indexer.mock.calls.some(([, sql]) => sql.includes('count()'))).toBe(
			false,
		)
	})
})
