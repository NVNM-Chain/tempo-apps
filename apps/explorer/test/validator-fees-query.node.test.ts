import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	refetchValidatorFeesUntil,
	validatorFeesQueryOptions,
} from '#lib/queries/validator-fees'

const { fetchValidatorFees } = vi.hoisted(() => ({
	fetchValidatorFees: vi.fn(),
}))
vi.mock('#lib/server/validator-fees', () => ({ fetchValidatorFees }))
vi.mock('#wagmi.config', () => ({ getTempoChain: () => ({ id: 4217 }) }))

const address = '0x1111111111111111111111111111111111111111'
const key = ['validator-fees', 4217, address]
/** The fees as read at `blockNumber`. */
const at = (blockNumber: number) => ({
	blockNumber: String(blockNumber),
	fees: [],
})

beforeEach(() => {
	fetchValidatorFees.mockReset()
})

describe('the poll for block 100', () => {
	/** Runs it over what `cache` shows, and keeps what the cache shows after each of its writes. */
	const run = (
		signal = new AbortController().signal,
		cache: { shown?: object } = {},
	) => {
		const shows: unknown[] = []
		const setQueryData = vi.fn((_: unknown, fees: object) => {
			cache.shown = fees
			shows.push(fees)
		})
		const done = refetchValidatorFeesUntil(
			{ setQueryData, getQueryData: () => cache.shown } as never,
			address,
			100n,
			signal,
		)
		return { setQueryData, shows, done }
	}
	beforeEach(() => vi.useFakeTimers())
	afterEach(() => vi.useRealTimers())

	it('reloads until the indexer reaches the block, and shows only reads that succeeded', async () => {
		fetchValidatorFees
			.mockResolvedValueOnce(at(99))
			.mockRejectedValueOnce(new Error('indexer down'))
			.mockResolvedValue(at(100))
		const { setQueryData, shows, done } = run()
		await vi.runAllTimersAsync()
		expect(await done).toBe(true)
		expect(fetchValidatorFees).toHaveBeenCalledTimes(3)
		expect(setQueryData.mock.calls.map(([k]) => k)).toEqual([key, key])
		expect(shows).toEqual([at(99), at(100)])
	})

	it('reads nothing once the panel shows the block', async () => {
		await run(undefined, { shown: at(100) }).done
		expect(fetchValidatorFees).not.toHaveBeenCalled()
	})

	it('writes nothing once stopped during a read', async () => {
		const stop = new AbortController()
		fetchValidatorFees.mockImplementation(async () => {
			stop.abort()
			return at(100)
		})
		const { setQueryData, done } = run(stop.signal)
		await done
		expect(setQueryData).not.toHaveBeenCalled()
	})

	it('gives up after a minute, or when stopped', async () => {
		fetchValidatorFees.mockResolvedValue(at(99))
		const stop = new AbortController()
		void run(stop.signal).done
		await vi.advanceTimersByTimeAsync(10_000)
		stop.abort()
		await vi.runAllTimersAsync()
		expect(fetchValidatorFees).toHaveBeenCalledTimes(3) // at 0, 2 and 6 s
		fetchValidatorFees.mockClear()
		const { done } = run()
		await vi.runAllTimersAsync()
		expect(await done).toBe(false) // the panel offers to read again
		expect(fetchValidatorFees).toHaveBeenCalledTimes(5) // then at 14 and 30 s: each is a full lookup
	})

	it('starts no read after a minute, however long each one takes', async () => {
		// An indexer that answers, slowly: each read takes 15 s, with 2, 4 and 8 s between them.
		fetchValidatorFees.mockImplementation(
			() => new Promise((resolve) => setTimeout(() => resolve(at(99)), 15_000)),
		)
		const { setQueryData, done } = run()
		const start = Date.now()
		const took = done.then(() => Date.now() - start)
		await vi.runAllTimersAsync()
		expect(fetchValidatorFees).toHaveBeenCalledTimes(4) // at 0, 17, 36 and 59 s
		// The last one, still out at the minute, is neither waited for nor shown.
		expect(await took).toBe(60_000)
		expect(setQueryData).toHaveBeenCalledTimes(3)
	})
})

describe('the fees cache', () => {
	it("keeps the later block, whether the panel's read or the poll's lands last", async () => {
		const client = new QueryClient()
		const options = validatorFeesQueryOptions(address)
		fetchValidatorFees.mockResolvedValueOnce(at(100))
		await client.fetchQuery(options)
		client.setQueryData(key, at(99)) // a poll's read of an older block
		expect(client.getQueryData(key)).toEqual(at(100))
		client.setQueryData(key, at(101)) // the poll reaches the payout's block
		fetchValidatorFees.mockResolvedValueOnce(at(100)) // the panel's slow read, sent before it
		await client.fetchQuery({ ...options, staleTime: 0 })
		expect(client.getQueryData(key)).toEqual(at(101))
	})
})
