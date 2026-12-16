import { getAddress } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HexFormatter } from '#lib/formatting'
import {
	address,
	again,
	connect,
	expectButton,
	hash,
	link,
	list,
	lost,
	mined,
	payOut,
	distributed,
	render,
	sent,
	shows,
	token,
	wallet,
	writeContract,
} from './fixtures/validator-fees'

describe('payOut', () => {
	/** A check as `payOut` reads it again. */
	const read = <data>(data: data, isSuccess = true) => ({
		refetch: async () => ({ data, isSuccess }),
	})
	const call = { request: {} }

	it('sends what fresh reads of the fees and of its simulation allow, and nothing once its row goes', async () => {
		const send = vi.fn()
		await payOut(read(1n), read(call), send)
		expect(send).toHaveBeenCalledWith(call.request)
		send.mockClear()
		await payOut(read(0n), read(call), send) // paid out by someone else meanwhile
		await payOut(read(1n, false), read(call), send) // a failed read keeps the last amount
		await payOut(read(1n), read(call, false), send)
		await payOut(read(1n), read(call), send, { signal: AbortSignal.abort() }) // the row went while it read
		expect(send).not.toHaveBeenCalled()
	})

	it('asks before it sends after an unconfirmed payout, and only once its reads pass', async () => {
		const send = vi.fn()
		const confirm = vi.fn(() => false)
		vi.stubGlobal('window', { confirm })
		try {
			const unconfirmed = { unconfirmed: true }
			await payOut(read(0n), read(call), send, unconfirmed) // it mined: nothing to ask about
			await payOut(read(1n), read(call), send, {
				...unconfirmed,
				signal: AbortSignal.abort(),
			})
			expect(confirm).not.toHaveBeenCalled()
			await payOut(read(1n), read(call), send, unconfirmed)
			expect(confirm).toHaveBeenCalledOnce()
			expect(send).not.toHaveBeenCalled()
			confirm.mockReturnValue(true)
			await payOut(read(1n), read(call), send, unconfirmed)
			expect(send).toHaveBeenCalledWith(call.request)
		} finally {
			vi.unstubAllGlobals()
		}
	})

	it('takes one click at a time for a row, until the wallet answers', async () => {
		const busy = { current: false }
		let answer = () => {}
		const prompt = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					answer = resolve
				}),
		)
		const first = payOut(read(1n), read(call), prompt, { busy })
		await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
		await payOut(read(1n), read(call), prompt, { busy }) // clicked again, the wallet still open
		expect(prompt).toHaveBeenCalledOnce()
		answer()
		await first
		expect(busy.current).toBe(false)
	})
})

describe('a sent payout', () => {
	beforeEach(() => connect())

	it('is followed only if a fees tab sent it to this recipient, in any letter case, while the page is open', () => {
		render()
		expect(writeContract.mock.lastCall?.[0].mutation).toEqual({
			meta: { payout: true },
			gcTime: Number.POSITIVE_INFINITY,
		})
		wallet.mutations = [sent('success', { meta: {} })] // the contract writer's
		expect(render()).not.toContain('Sending…')
		const [to, from] = [
			token.toUpperCase().replace('0X', '0x'),
			getAddress(address),
		]
		wallet.mutations = [sent('success', { to, from })]
		shows(link('Sending…'))
	})

	it('is not listed before a wallet sends it', () => {
		for (const status of ['pending', 'error']) {
			list([])
			wallet.mutations = [sent(status)]
			expect(render()).not.toContain('Payout of')
		}
		// Nor one just added, its arguments not yet set.
		list()
		wallet.mutations = [{ meta: { payout: true }, state: { status: 'idle' } }]
		expect(render()).not.toContain('Payout of')
	})

	it('keeps its status once its row has gone, and when the list fails', () => {
		wallet.mutations = [sent('success')]
		list([])
		expect(render()).toContain('No unclaimed fees.')
		shows(`<p role="status"[^>]*>Payout of [^<]*<a ${link('Sending…')}`)
		// With the way to look it up again, which went with the row.
		wallet.receipt = lost
		shows(`>Could not confirm</a> ${again(hash)}`)
		// The list is retried in place: a reload would lose the payouts, which are in memory.
		list(null, true)
		shows(`role="alert".*>Try again</button>.*${link('Could not confirm')}`)
		expect(render()).not.toContain('reload')
	})

	it('blocks a second payout until it mines, then follows it to the transaction that mined', () => {
		wallet.mutations = [sent('error'), sent('success')]
		shows(link('Sending…'))
		expectButton('Pay out', false)
		const bumped = `0x${'cd'.repeat(32)}` // a fee bump replaced it
		wallet.receipt = mined([distributed()], 'success', bumped)
		shows(link('Paid out', bumped))
		expectButton('Pay out') // fees held since then pay out again
	})

	it.each([
		['Paid out', mined([distributed()])],
		['Not paid out', mined()], // a cancellation mines too, and moves no fees
		['Not paid out', mined([distributed(address)])], // another token's
		['Not paid out', mined([distributed(token, address)])], // the same event from another contract
		['Reverted', mined([], 'reverted')],
	])('reads "%s" by what its receipt shows, and leaves the row free', (text, receipt) => {
		wallet.mutations = [sent('success')]
		wallet.receipt = receipt
		shows(link(text))
		expectButton('Pay out') // a revert is an outcome too: it can be retried
	})

	it('can be looked up again, and paid out again, once its wait gave up', () => {
		wallet.mutations = [sent('success')]
		wallet.receipt = { ...lost, isFetching: true } // looked up again
		shows(link('Sending…'))
		expectButton('Pay out', false)
		wallet.receipt = lost
		shows(`title="Transaction not found">Could not confirm</a> ${again(hash)}`)
		expectButton('Pay out again')
		// The wait gives up after a minute, and nothing starts it again on its own.
		const options = wallet.wait.mock.lastCall?.[0]
		expect(options.queryFn()).toEqual({ hash, timeout: 60_000 })
		expect(options).toMatchObject({
			retry: false,
			retryOnMount: false,
			refetchOnWindowFocus: false,
			refetchOnReconnect: false,
		})
	})

	it.each([
		['pending', 'Confirm in wallet…', false],
		['error', 'Retry', true],
	])('stays linked while a later attempt is %s', (status, label, enabled) => {
		wallet.mutations = [sent('success'), sent(status)]
		wallet.receipt = mined()
		shows(link('Not paid out'))
		expectButton(label, enabled)
	})

	it('stays watched after another is sent to follow it up, each named by its transaction', () => {
		const retry = `0x${'ef'.repeat(32)}`
		wallet.mutations = [sent('success'), sent('success', { data: retry })]
		wallet.receipts = {
			[hash]: mined([distributed()]),
			[retry]: mined([], 'success', retry),
		}
		const paid = link(`Paid out ${HexFormatter.truncate(hash)}`)
		const unpaid = link(`Not paid out ${HexFormatter.truncate(retry)}`, retry)
		shows(`${paid}, <a ${unpaid}`)
		// One whose wait gave up is asked about until it is confirmed, whatever a later one did.
		wallet.receipts[hash] = lost
		expectButton('Pay out again')
	})
})
