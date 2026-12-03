import { ContractFunctionRevertedError } from 'viem'
import { beforeEach, describe, expect, it } from 'vitest'
import { Abis } from '#lib/abis'
import { HexFormatter } from '#lib/formatting'
import {
	address,
	again,
	blockNumber,
	connect,
	expectButton,
	fee,
	list,
	mined,
	other,
	readContract,
	render,
	section,
	sent,
	shows,
	simulate,
	token,
	wallet,
} from './fixtures/validator-fees'

describe('fee list', () => {
	it.each([
		[
			'tabs',
			[
				'>Ticker</span>',
				'>Currency</span>',
				'>Value</span>',
				'>pathUSD</a>',
				'>USD</span>',
				'$1.18',
			],
		],
		['stacked', ['>Contract</span>']],
	])('uses the shared grid header in %s mode without block or refresh controls', (mode, own) => {
		section.mode = mode
		const html = render()
		for (const text of [
			'grid-cols-subgrid',
			'Fees held in the FeeManager for this recipient.',
			'>Name</span>',
			'>Amount</span>',
			'>PathUSD</span>',
			`/api/token/logo/${token}`,
			'size-5 shrink-0',
			'title="1.178057">1.178057</span>',
			...own,
		])
			expect(html).toContain(text)
		// The payout column fits its link and button, which a fraction of the row can clip.
		expect(html).toMatch(/grid-template-columns:[^;"]*max-content/)
		// And no payout button before a wallet connects.
		for (const text of [
			'As of indexed block',
			blockNumber,
			'Refresh',
			'<button',
		])
			expect(html).not.toContain(text)
	})

	it('keeps missing data and failed reads distinct from zero balances', () => {
		list(null)
		expect(render()).toContain('aria-busy="true"')
		list(null, true)
		expect(render()).toContain('role="alert"')
		expect(render()).not.toContain('grid-cols-subgrid')
		list([fee], true) // a refresh that failed keeps the rows it had
		expect(render()).toContain('role="alert"')
		expect(render()).toContain('1.178057')
		list([])
		expect(render()).toContain('No unclaimed fees.')
	})

	it('keeps the icon and amount when token metadata is unavailable', () => {
		list([{ ...fee, name: null, symbol: null, currency: null }])
		const html = render()
		expect(html).toContain('>TIP-20</span>')
		expect(html).toContain(`/api/token/logo/${token}`)
		expect(html).toContain('title="1.178057">1.178057</span>')
		expect(html).not.toContain('$1.18')
	})
})

describe('a row', () => {
	it.each([
		['Connect a wallet', 'disconnected', 4217],
		['Switch to Tempo', 'connected', 1],
	])('says "%s" in place of a button', (why, status, chainId) => {
		Object.assign(wallet, { status, chainId })
		// Asked for before a failed check: without a wallet on the network, a simulation fails.
		wallet.simulation = { error: new Error('no connector'), isError: true }
		const html = render()
		expect(html).toContain(`<span class="text-tertiary">${why}</span>`)
		expect(html).not.toContain('<button')
	})

	it("checks again when the row's amount changes or a payout mines", () => {
		const keys = () => [
			simulate.mock.lastCall?.[0].scopeKey,
			readContract.mock.lastCall?.[0].scopeKey,
		]
		render()
		expect(keys()).toEqual([`${fee.amount},`, `${fee.amount},`])
		wallet.mutations = [sent('success')]
		wallet.receipt = mined()
		render()
		expect(keys()).toEqual([`${fee.amount},7`, `${fee.amount},7`])
	})

	describe('with a wallet on the network', () => {
		beforeEach(() => connect())

		it('offers the payout without simulating it first, and holds it while a click simulates', () => {
			expectButton('Pay out')
			shows(`aria-label="Pay out ${HexFormatter.truncate(token)}"`)
			wallet.simulation = {} // not run until the click
			expectButton('Pay out')
			wallet.simulation = { isFetching: true }
			expectButton('Pay out', false)
		})

		it('says "Retry" after a click that failed, and waits on an open wallet', () => {
			// A click whose simulation failed sent nothing, and the next one starts over.
			wallet.simulation = { error: new Error('reverted'), isError: true }
			expectButton('Retry')
			wallet.simulation = {}
			wallet.mutations = [sent('error')] // refused in the wallet
			expectButton('Retry')
			wallet.mutations = [sent('pending')]
			expectButton('Confirm in wallet…', false)
		})

		it('pays out only what the chain holds now, which the list can trail', () => {
			wallet.held = { data: 0n, isSuccess: true }
			// With a way to ask again: fees are held again as blocks are made.
			shows(`<span class="text-tertiary">Nothing held now ${again(token)}`)
			wallet.held = { data: 1n, isSuccess: true, isFetching: true }
			expectButton('Pay out', false)
		})

		it('offers only to check again once its read of what is held fails', () => {
			// A failed read keeps the last amount, which says nothing.
			wallet.held = { data: 0n, isError: true }
			expect(render()).not.toContain('Nothing held now')
			shows(again(token))
			expectButton('Check again')
			wallet.held = { isError: true, isFetching: true }
			expectButton('Check again', false)
		})

		it('keeps a payout with its own row, whichever position that row is in', () => {
			list([{ ...fee, token: other }, fee])
			wallet.mutations = [sent('success')]
			const html = render()
			const [first, second] = html.match(/<button[^>]*>[^<]*<\/button>/g) ?? []
			expect(first).not.toContain('disabled=""') // the other token's
			expect(second).toContain('disabled=""') // this one's, until its payout mines
			expect(html.match(/>Sending…<\/a>/g)).toHaveLength(1)
		})
	})
})

describe('the lock', () => {
	const error = new ContractFunctionRevertedError({
		abi: Abis.feeManager,
		data: '0x8e2ddf3e', // FeesLocked()
		functionName: 'distributeFees',
	})
	beforeEach(() => connect())

	it.each([
		["the panel's one check, with no row simulated", { error }, {}],
		[
			"a row's own click, should the fork come later",
			{},
			{ error, isError: true },
		],
	])('shows from %s, with a way to ask again', (_, probe, simulation) => {
		Object.assign(wallet, { probe, simulation })
		const html = render()
		shows(`<span class="text-tertiary">Locked ${again(token)}</span>`, html)
		expect(html.match(/<button/g)).toHaveLength(1) // and no payout button
		// Why is in the note, as the row's cell takes no hover or focus.
		expect(html).toContain('Fees marked Locked')
	})

	it('offers no payout while the panel has yet to hear', () => {
		wallet.probe = { isLoading: true }
		const html = render()
		shows('<span class="text-tertiary">Checking…</span>', html)
		expect(html).not.toContain('<button')
	})

	it('holds asking again until the simulation it reran comes back', () => {
		wallet.simulation = { error, isError: true, isFetching: true }
		expectButton('Check again', false)
	})

	it('is asked once, while the panel shows a wallet on its network, and simulates no row', () => {
		list([fee, { ...fee, token: other }])
		/** Whether the panel's check runs, and whether any row's simulation does. */
		const enabled = (active = true) => {
			simulate.mockClear()
			render(active)
			const [[panel], ...rows] = simulate.mock.calls
			expect(panel.args).toEqual([address, token]) // the first row's
			expect(rows).toHaveLength(2)
			return [panel.query.enabled, rows.some(([row]) => row.query.enabled)]
		}
		expect(enabled(false)).toEqual([false, false]) // a hidden tab still renders its rows
		expect(enabled()).toEqual([true, false])
		section.mode = 'stacked'
		expect(enabled(false)).toEqual([true, false])
		connect(1)
		expect(enabled()).toEqual([false, false])
		wallet.status = 'disconnected' // no wallet to simulate from
		expect(enabled()).toEqual([false, false])
	})
})
