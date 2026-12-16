import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HexFormatter } from '#lib/formatting'
import {
	address,
	again,
	connect,
	hash,
	link,
	lost,
	mined,
	other,
	query,
	distributed,
	fee,
	list,
	readFeeShares,
	render,
	type Result,
	sent,
	sentFromTab,
	shows,
	token,
	wallet,
	writeContract,
} from './fixtures/validator-fees'

describe('fee shares', () => {
	/** The line for the listed token's shares, if there is one, with the line of its payouts. */
	const line = () =>
		render().match(
			/<p[^>]*>Shares of .*?<\/p>(<p role="status"[^>]*>Payout of .*?<\/p>)?/,
		)?.[0]
	/** Has a claim of the token's shares send `amount` now. */
	const hold = (amount: bigint) => {
		wallet.shares = { data: { [token]: amount } }
	}

	it("reads what each token's claim would send from one simulation, by the FeeManager's own logs", async () => {
		const empty = '0x20c0000000000000000000000000000000000002'
		const simulateCalls = vi.fn(async () => ({
			results: [
				{
					status: 'success',
					logs: [
						distributed(token, undefined, 3n), // devshare's
						distributed(token, undefined, 4n), // buyback's
						distributed(token, address, 100n), // another contract's
					],
				},
				{ status: 'failure' }, // before N1, or with no wallet to send a share to
				{ status: 'success', logs: [] },
			],
		}))
		const tokens = [token, other, empty] as const
		expect(await readFeeShares({ simulateCalls } as never, tokens)).toEqual({
			[token]: 7n,
			[empty]: 0n,
		})
		expect(simulateCalls).toHaveBeenCalledOnce()
		expect((simulateCalls.mock.calls as unknown[][])[0]?.[0]).toMatchObject({
			calls: tokens.map((of) => ({
				functionName: 'claimFeeShares',
				args: [of],
			})),
		})
	})

	it('shows nothing where the chain has no claiming, or holds no shares', () => {
		expect(line()).toBeUndefined()
		wallet.shares = { data: {} }
		expect(line()).toBeUndefined()
		hold(0n)
		expect(line()).toBeUndefined()
	})

	it("offers a token's shares to a wallet on the explorer's network", () => {
		hold(6996585634n)
		expect(line()).toContain(
			'Shares of pathUSD held for the devshare and buyback wallets: 6,996.585634',
		)
		expect(line()).not.toContain('<button')
		connect()
		shows(
			'<button[^>]*aria-label="Pay out pathUSD shares"[^>]*>Pay out shares<',
			line(),
		)
		expect(line()).not.toContain('disabled=""')
		connect(1)
		expect(line()).not.toContain('<button')
	})

	it('reads them again every half minute while the panel shows', () => {
		for (const active of [true, false]) {
			query.mockClear()
			render(active)
			expect(query).toHaveBeenCalledWith(
				expect.objectContaining({
					queryKey: ['feeShares', 4217, [token]],
					enabled: active,
					refetchInterval: 30_000,
				}),
			)
		}
	})

	it("offers the default fee token's shares whatever the recipient holds", () => {
		list([{ ...fee, token: other, symbol: 'betaUSD' }])
		wallet.shares = { data: { [token]: 5n, [other]: 0n } }
		expect(line()).toContain(
			`Shares of ${HexFormatter.truncate(token)} held for the devshare and buyback wallets: 0.000005`,
		)
	})

	describe('a claim', () => {
		/** A claim of a token's shares that the recipient's fees tab sent, as the mutation cache holds it. */
		const claim = (status: string, data = hash, of = token) =>
			sent(status, { data, meta: { claim: address }, args: [of] })
		/** Has the wallet have sent a claim, with `receipt` for it. */
		const send = (receipt: Result = { isPending: true }) => {
			wallet.mutations = [claim('success')]
			wallet.receipt = receipt
		}
		beforeEach(() => {
			connect()
			hold(5n)
		})

		it('is tagged with its tab and kept like a payout, and waits on an open wallet or says "Retry" once refused', () => {
			line()
			expect(writeContract.mock.lastCall?.[0].mutation).toEqual({
				meta: { claim: address },
				gcTime: Number.POSITIVE_INFINITY,
			})
			wallet.mutations = [claim('pending')]
			shows('disabled=""[^>]*>Confirm in wallet…<', line())
			wallet.mutations = [claim('error')]
			expect(line()).toContain('>Retry<')
		})

		it('blocks a second one until it mines', () => {
			send()
			shows(link('Sending…'), line())
			expect(line()).toContain('disabled=""')
		})

		it.each([
			['Paid out', mined([distributed()])],
			['Nothing paid out', mined([distributed(token, address)])], // another claim mined first
			['Reverted', mined([], 'reverted')],
		])('reads "%s" by what its receipt shows, on a line that outlives the shares', (text, receipt) => {
			hold(0n)
			send(receipt)
			shows(
				`<p role="status"[^>]*>Payout of pathUSD shares: <a ${link(text)}`,
				line(),
			)
			expect(line()).not.toContain('<button')
		})

		it('can be looked up again, and sent again, once its wait gave up', () => {
			send(lost)
			shows(`>Could not confirm</a> ${again(hash)}</p>`, line())
			shows('<button[^>]*>Pay out shares</button>', line())
			expect(line()).not.toContain('disabled=""')
		})

		it('keeps its link and lookup, with nothing to claim, while the shares cannot be read', () => {
			// Not read yet or the read failed, then a simulation that left the token out.
			for (const unread of [{}, { data: {} }]) {
				wallet.shares = unread
				send(lost)
				shows(
					`wallets: unknown</p><p role="status".*>Could not confirm</a> ${again(hash)}</p>`,
					line(),
				)
				expect(line()).not.toContain('>Pay out shares<')
			}
		})

		it('keeps its link and lookup through a later attempt, and beside a later claim', () => {
			wallet.receipt = lost
			for (const later of ['pending', 'error']) {
				wallet.mutations = [claim('success'), claim(later)]
				shows(`>Could not confirm</a> ${again(hash)}</p>`, line())
			}
			const second = `0x${'cd'.repeat(32)}` as const
			wallet.mutations = [claim('success'), claim('success', second)]
			wallet.receipts = { [second]: mined([distributed()], 'success', second) }
			shows(
				`${link(`Could not confirm ${HexFormatter.truncate(hash)}`)} ${again(hash)}, <a ${link(`Paid out ${HexFormatter.truncate(second)}`, second)}`,
				line(),
			)
		})

		it('keeps its line once the token leaves the list', () => {
			list([])
			wallet.shares = { data: { [other]: 0n } }
			wallet.receipt = mined([distributed(other)])
			wallet.mutations = [claim('success', hash, other)]
			shows(
				`Shares of ${HexFormatter.truncate(other)} held for .*: 0<.*${link('Paid out')}`,
				line(),
			)
			// The contract writer's claim of them is not followed here.
			wallet.mutations = [sent('success', { meta: {}, args: [other] })]
			expect(line()).toBeUndefined()
		})

		it("keeps the tab it was sent from once sent, as a payout keeps its recipient's", () => {
			wallet.mutations = [claim('pending'), sent('error')]
			expect(sentFromTab(address)).toBe(false)
			for (const kept of [claim('success'), sent('success')]) {
				wallet.mutations = [kept]
				expect(sentFromTab(address)).toBe(true)
				expect(sentFromTab(other)).toBe(false) // another address's tab
			}
		})
	})
})
