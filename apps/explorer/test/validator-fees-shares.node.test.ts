import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
	address,
	again,
	connect,
	hash,
	link,
	lost,
	mined,
	other,
	distributed,
	readFeeShares,
	render,
	type Result,
	shows,
	token,
	wallet,
} from './fixtures/validator-fees'

describe('fee shares', () => {
	/** The line for the listed token's shares, if there is one. */
	const line = () =>
		render().match(/<p[^>]*>Devshare and buyback shares of .*?<\/p>/)?.[0]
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
			'Devshare and buyback shares of pathUSD: 6,996.585634',
		)
		expect(line()).not.toContain('<button')
		connect()
		shows('<button[^>]*aria-label="Claim pathUSD shares"[^>]*>Claim<', line())
		expect(line()).not.toContain('disabled=""')
		connect(1)
		expect(line()).not.toContain('<button')
	})

	describe('a claim', () => {
		/** Has the wallet have sent a claim, with `receipt` for it. */
		const send = (receipt: Result = { isPending: true }) => {
			wallet.claim = { ...wallet.claim, write: { data: hash }, receipt }
		}
		beforeEach(() => {
			connect()
			hold(5n)
		})

		it('waits on an open wallet, and says "Retry" once refused', () => {
			wallet.claim.write = { isPending: true }
			shows('disabled=""[^>]*>Confirm in wallet…<', line())
			wallet.claim.write = { error: new Error('User rejected') }
			expect(line()).toContain('>Retry<')
		})

		it('blocks a second one until it mines', () => {
			send()
			shows(link('Sending…'), line())
			expect(line()).toContain('disabled=""')
		})

		it.each([
			['Claimed', mined([distributed()])],
			['Nothing claimed', mined([distributed(token, address)])], // another claim mined first
			['Reverted', mined([], 'reverted')],
		])('reads "%s" by what its receipt shows, on a line that outlives the shares', (text, receipt) => {
			hold(0n)
			send(receipt)
			shows(`<span role="status">.*${link(text)}`, line())
			expect(line()).not.toContain('<button')
		})

		it('can be looked up again, and sent again, once its wait gave up', () => {
			send(lost)
			shows(`>Could not confirm</a> ${again(hash)}</span>`, line())
			shows('<button[^>]*>Claim</button>', line())
			expect(line()).not.toContain('disabled=""')
		})
	})
})
