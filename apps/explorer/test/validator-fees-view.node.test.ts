import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
	ContractFunctionRevertedError,
	encodeAbiParameters,
	encodeEventTopics,
} from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { payOut, readFeeShares, ValidatorFees } from '#comps/ValidatorFees'
import { Abis } from '#lib/abis'
import { HexFormatter } from '#lib/formatting'

type Receipt = {
	data?: object
	isPending?: boolean
	isFetching?: boolean
	error?: Error
}

const { query, section, simulate, readContract, writeContract, wallet } =
	vi.hoisted(() => ({
		query: vi.fn(),
		simulate: vi.fn(),
		readContract: vi.fn(),
		writeContract: vi.fn(),
		section: { mode: 'tabs' },
		wallet: {
			status: 'disconnected',
			chainId: 4217,
			simulation: {} as {
				data?: object
				error?: Error
				isError?: boolean
				isFetching?: boolean
				isSuccess?: boolean
			},
			// The panel's lock check, where it differs from a row's `simulation`.
			probe: undefined as { error?: Error } | undefined,
			// What each token's claim would send, where the chain has claiming.
			shares: {} as { data?: Record<string, bigint> },
			// A claim of fee shares: its write, its simulation and its receipt.
			claim: {
				write: {} as { data?: string; isPending?: boolean; error?: Error },
				simulation: {} as { error?: Error; isFetching?: boolean },
				receipt: {} as Receipt,
			},
			// Mutations in the cache, as `useMutationState` filters them.
			mutations: [] as { meta?: object; state: Record<string, unknown> }[],
			receipt: {} as Receipt,
			// By hash, where one differs from `receipt`.
			receipts: {} as Record<string, Receipt>,
			// Each receipt query's options.
			wait: vi.fn(),
			held: {} as {
				data?: bigint
				error?: Error
				isError?: boolean
				isSuccess?: boolean
				isFetching?: boolean
			},
		},
	}))
vi.mock('@tanstack/react-query', () => ({
	skipToken: Symbol('skipToken'),
	queryOptions: (options: unknown) => options,
	useQuery: (options: { queryKey?: unknown[] }) =>
		options.queryKey?.[0] === 'feeShares'
			? wallet.shares
			: options.queryKey?.[0] === 'payoutReceipt'
				? wallet.claim.receipt
				: query(options),
	useQueries: ({ queries }: { queries: { queryKey: unknown[] }[] }) =>
		queries.map((options) => {
			wallet.wait(options)
			return wallet.receipts[options.queryKey[2] as string] ?? wallet.receipt
		}),
	useQueryClient: () => ({}),
	useMutationState: ({
		filters,
		select,
	}: {
		filters: { status?: string; predicate?: (m: object) => boolean }
		select: (m: { state: object }) => unknown
	}) =>
		wallet.mutations
			.filter((m) => !filters.status || m.state.status === filters.status)
			.filter((m) => filters.predicate?.(m) ?? true)
			.map(select),
}))
vi.mock('wagmi', () => ({
	useConnection: () => ({ status: wallet.status, chainId: wallet.chainId }),
	useSimulateContract: (call: { scopeKey?: string; functionName?: string }) => {
		if (call.functionName === 'claimFeeShares') return wallet.claim.simulation
		simulate(call)
		// Only a row's simulation has a scope key.
		return (call.scopeKey === undefined && wallet.probe) || wallet.simulation
	},
	useWriteContract: (options: unknown) => {
		// Only a payout's write is tagged.
		if (!options) return wallet.claim.write
		writeContract(options)
		return { mutateAsync: vi.fn() }
	},
	// A waiter that hands back what it was asked to wait for.
	usePublicClient: () => ({
		waitForTransactionReceipt: (call: object) => call,
	}),
	useReadContract: (call: unknown) => {
		readContract(call)
		return wallet.held
	},
}))
vi.mock('#comps/ConnectWallet', () => ({ ConnectWallet: () => null }))
vi.mock('#lib/hooks', () => ({ useIsMounted: () => true }))
vi.mock('#comps/TokenListMembership', () => ({
	useTokenListMembership: () => ({ isTokenListed: () => true }),
}))
vi.mock('#wagmi.config', () => ({
	getTempoChain: () => ({ id: 4217, name: 'Tempo' }),
}))
vi.mock('#lib/queries/validator-fees', () => ({
	validatorFeesQueryOptions: () => ({}),
	refetchValidatorFeesUntil: vi.fn(),
}))
vi.mock('#comps/Sections', () => ({
	Sections: { useSectionsMode: () => section.mode },
}))
vi.mock('@tanstack/react-router', () => ({
	useRouterState: () => false,
	Link: ({
		children,
		params,
		to,
		className,
		title,
	}: {
		children: React.ReactNode
		params?: Record<string, string>
		to: string
		className?: string
		title?: string
	}) =>
		createElement(
			'a',
			{
				href: params
					? to.replace(/\$(\w+)/, (_, key: string) => params[key] ?? '')
					: to,
				className,
				title,
			},
			children,
		),
}))

const address = '0x1111111111111111111111111111111111111111'
const hash = `0x${'ab'.repeat(32)}`
const token = '0x20c0000000000000000000000000000000000000'
const data = {
	blockNumber: '123456',
	fees: [
		{
			token,
			name: 'PathUSD',
			symbol: 'pathUSD',
			currency: 'USD',
			amount: '1178057',
		},
	],
}
/** A `FeesDistributed` log of `to`'s fees to the recipient, from the FeeManager or `from`. */
const payout = (
	to: string,
	from = '0xfeec000000000000000000000000000000000000',
	amount = 1178057n,
) => ({
	address: from,
	topics: encodeEventTopics({
		abi: Abis.feeManager,
		eventName: 'FeesDistributed',
		args: { validator: address, token: to },
	}),
	data: encodeAbiParameters([{ type: 'uint256' }], [amount]),
})
const render = (active = true) =>
	renderToStaticMarkup(createElement(ValidatorFees, { address, active }))

beforeEach(() => {
	section.mode = 'tabs'
	query.mockReturnValue({ data, isError: false })
	wallet.status = 'disconnected'
	wallet.chainId = 4217
	wallet.simulation = { data: { request: {} }, isSuccess: true }
	wallet.probe = undefined
	wallet.mutations = []
	wallet.receipt = { isPending: true }
	wallet.receipts = {}
	wallet.held = { data: 1n, isSuccess: true }
	wallet.shares = {}
	wallet.claim = { write: {}, simulation: {}, receipt: { isPending: true } }
})

describe('unclaimed fee grid', () => {
	it.each([
		'tabs',
		'stacked',
	])('uses the shared grid header in %s mode without block or refresh controls', (mode) => {
		section.mode = mode
		const html = render()
		expect(html).toContain('grid-cols-subgrid')
		expect(html).toContain('Fees held in the FeeManager for this recipient.')
		expect(html).toContain('>Name</span>')
		expect(html).toContain('>Amount</span>')
		// The payout column fits its link and button, which a fraction of the row can clip.
		expect(html).toMatch(/grid-template-columns:[^;"]*max-content/)
		expect(html).toContain('>PathUSD</span>')
		expect(html).toContain(`/api/token/logo/${token}`)
		expect(html).toContain('size-5 shrink-0')
		expect(html).toContain('title="1.178057">1.178057</span>')
		if (mode === 'tabs') {
			expect(html).toContain('>Ticker</span>')
			expect(html).toContain('>Currency</span>')
			expect(html).toContain('>Value</span>')
			expect(html).toContain('>pathUSD</a>')
			expect(html).toContain('>USD</span>')
			expect(html).toContain('$1.18')
		} else expect(html).toContain('>Contract</span>')
		expect(html).not.toContain('As of indexed block')
		expect(html).not.toContain(data.blockNumber)
		expect(html).not.toContain('Refresh')
		expect(html).not.toContain('<button') // the payout waits for a wallet
	})

	it('keeps missing data and failed reads distinct from zero balances', () => {
		query.mockReturnValue({ data: undefined, isError: false })
		expect(render()).toContain('aria-busy="true"')
		query.mockReturnValue({ data: undefined, isError: true })
		expect(render()).toContain('role="alert"')
		expect(render()).not.toContain('grid-cols-subgrid')
		// A refresh that failed keeps the rows it had.
		query.mockReturnValue({ data, isError: true })
		expect(render()).toContain('role="alert"')
		expect(render()).toContain('1.178057')
		query.mockReturnValue({ data: { ...data, fees: [] }, isError: false })
		expect(render()).toContain('No unclaimed fees.')
	})

	it('keeps the icon and amount when token metadata is unavailable', () => {
		query.mockReturnValue({
			data: {
				...data,
				fees: [
					{
						token,
						name: null,
						symbol: null,
						currency: null,
						amount: '1178057',
					},
				],
			},
			isError: false,
		})
		const html = render()
		expect(html).toContain('>TIP-20</span>')
		expect(html).toContain(`/api/token/logo/${token}`)
		expect(html).toContain('title="1.178057">1.178057</span>')
		expect(html).not.toContain('$1.18')
	})
})

describe('payout', () => {
	const button = () => render().match(/<button[^>]*>[^<]*<\/button>/)?.[0]
	/** A check as `payOut` reads it again. */
	const read = <data>(data: data, isSuccess = true) => ({
		refetch: async () => ({ data, isSuccess }),
	})

	it('waits for a wallet, then offers the payout without simulating it first', () => {
		// Asked for before a failed check: without one, a wallet's simulation fails.
		wallet.simulation = {
			error: new Error('Connector not connected'),
			isError: true,
		}
		expect(render()).toContain(
			'<span class="text-tertiary">Connect a wallet</span>',
		)
		expect(button()).toBeUndefined()
		wallet.simulation = { data: { request: {} }, isSuccess: true }
		wallet.status = 'connected'
		expect(button()).not.toContain('disabled=""')
		expect(button()).toContain('>Pay out<')
		expect(button()).toContain(
			`aria-label="Pay out ${HexFormatter.truncate(token)}"`,
		)
		wallet.simulation = {} // not run until the click
		expect(button()).not.toContain('disabled=""')
		wallet.simulation = { isFetching: true }
		expect(button()).toContain('disabled=""')
	})

	it('reads the fees and simulates again before the wallet sends, asks after an unconfirmed payout, and stops once its row goes', async () => {
		const call = { request: {} }
		const send = vi.fn()
		await payOut(read(1n), read(call), send)
		expect(send).toHaveBeenCalledWith(call.request)
		send.mockClear()
		await payOut(read(0n), read(call), send) // paid out by someone else meanwhile
		await payOut(read(1n, false), read(call), send) // a failed read keeps the last amount
		await payOut(read(1n), read(call, false), send)
		await payOut(read(1n), read(call), send, { signal: AbortSignal.abort() }) // the row went while it read
		expect(send).not.toHaveBeenCalled()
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
		const first = payOut(read(1n), read({ request: {} }), prompt, { busy })
		await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
		await payOut(read(1n), read({ request: {} }), prompt, { busy }) // clicked again, the wallet still open
		expect(prompt).toHaveBeenCalledOnce()
		answer()
		await first
		expect(busy.current).toBe(false)
	})

	it("asks for the explorer's network before a wallet on another one sends", () => {
		wallet.status = 'connected'
		wallet.chainId = 1
		expect(render()).toContain(
			'<span class="text-tertiary">Switch to Tempo</span>',
		)
		expect(button()).toBeUndefined()
	})

	it('shows the fees a fork holds as locked', () => {
		wallet.status = 'connected'
		const error = new ContractFunctionRevertedError({
			abi: Abis.feeManager,
			data: '0x8e2ddf3e', // FeesLocked()
			functionName: 'distributeFees',
		})
		// With a way to ask again, for when a fork opens payouts, and no payout button.
		const locked =
			/<span class="text-tertiary">Locked <button[^>]*>Check again<\/button><\/span>/
		// From the panel's one check, with no row simulated.
		wallet.probe = { error }
		wallet.simulation = {}
		const html = render()
		expect(html).toMatch(locked)
		expect(html.match(/<button/g)).toHaveLength(1)
		// In the note, as the row's cell takes no hover or focus.
		expect(html).toContain('Fees marked Locked')
		// Or from a row's own click, should the fork come with the page open.
		wallet.probe = {}
		wallet.simulation = { error, isError: true }
		expect(render()).toMatch(locked)
		expect(render().match(/<button/g)).toHaveLength(1)
		// Asking again holds until the simulation it reran comes back.
		wallet.simulation = { error, isError: true, isFetching: true }
		expect(button()).toContain('disabled=""')
	})

	const sent = (
		status: string,
		to = token,
		data: string = hash,
		meta: object = { payout: true },
	) => ({
		meta,
		state: {
			status,
			data,
			error: status === 'error' ? new Error('User rejected') : null,
			variables: { args: [address, to] },
		},
	})
	it('follows only the payouts a fees tab sent, in any letter case, while the page is open', () => {
		render()
		expect(writeContract.mock.lastCall?.[0].mutation).toEqual({
			meta: { payout: true },
			gcTime: Number.POSITIVE_INFINITY,
		})
		wallet.mutations = [sent('success', token, hash, {})] // the contract writer's
		expect(render()).not.toContain('Sending…')
		wallet.mutations = [
			sent('success', token.toUpperCase().replace('0X', '0x')),
		]
		expect(render()).toContain('>Sending…</a>')
	})

	it('asks once whether payouts are locked, while the panel shows a wallet on its network, and simulates no row', () => {
		const other = '0x20c0000000000000000000000000000000000001'
		query.mockReturnValue({
			data: {
				...data,
				fees: [data.fees[0], { ...data.fees[0], token: other }],
			},
			isError: false,
		})
		/** Whether the panel's check runs, and whether any row's simulation does. */
		const enabled = (active = true) => {
			simulate.mockClear()
			render(active)
			const [[panel], ...rows] = simulate.mock.calls
			expect(panel.args).toEqual([address, token]) // the first row's
			expect(rows).toHaveLength(2)
			return [panel.query.enabled, rows.some(([row]) => row.query.enabled)]
		}
		expect(enabled()).toEqual([false, false]) // no wallet to simulate from
		wallet.status = 'connected'
		expect(enabled(false)).toEqual([false, false]) // a hidden tab still renders its rows
		expect(enabled()).toEqual([true, false])
		section.mode = 'stacked'
		expect(enabled(false)).toEqual([true, false])
		wallet.chainId = 1
		expect(enabled()).toEqual([false, false])
	})

	it('pays out only what the chain holds now, which the list can trail', () => {
		wallet.status = 'connected'
		wallet.held = { data: 0n, isSuccess: true }
		// With a way to ask again: fees are held again as blocks are made.
		expect(render()).toMatch(
			/<span class="text-tertiary">Nothing held now <button[^>]*>Check again<\/button><\/span>/,
		)
		wallet.held = { data: 1n, isSuccess: true, isFetching: true }
		expect(button()).toContain('disabled=""')
		wallet.held = { data: 0n, isError: true } // a read that failed keeps the last amount, which says nothing
		expect(button()).toContain('>Check again<')
	})

	it("checks again when the row's amount changes or a payout mines, or by hand once a check fails", () => {
		const keys = () => [
			simulate.mock.lastCall?.[0].scopeKey,
			readContract.mock.lastCall?.[0].scopeKey,
		]
		const { amount } = data.fees[0]
		render()
		expect(keys()).toEqual([`${amount},`, `${amount},`])
		wallet.mutations = [sent('success')]
		wallet.receipt = {
			data: { status: 'success', blockNumber: 7n, logs: [] },
		}
		render()
		expect(keys()).toEqual([`${amount},7`, `${amount},7`])
		wallet.mutations = []
		wallet.status = 'connected'
		wallet.held = { isError: true, error: new Error('rate limited') }
		expect(button()).toContain('>Check again<')
		expect(button()).toContain(
			`aria-label="Check again ${HexFormatter.truncate(token)}"`,
		)
		expect(button()).not.toContain('disabled=""')
		wallet.held = { isError: true, isFetching: true }
		expect(button()).toContain('disabled=""')
	})

	it('waits on the wallet while a send is pending', () => {
		wallet.status = 'connected'
		wallet.mutations = [sent('pending')]
		expect(button()).toContain('disabled=""')
		expect(button()).toContain('>Confirm in wallet…<')
	})

	it('keeps a payout with its own row, whichever position that row is in', () => {
		const other = '0x20c0000000000000000000000000000000000001'
		query.mockReturnValue({
			data: {
				...data,
				fees: [{ ...data.fees[0], token: other }, data.fees[0]],
			},
			isError: false,
		})
		wallet.status = 'connected'
		wallet.mutations = [sent('success')]
		const html = render()
		const [first, second] = html.match(/<button[^>]*>[^<]*<\/button>/g) ?? []
		expect(first).not.toContain('disabled=""') // the other token's
		expect(second).toContain('disabled=""') // this one's, until its payout mines
		expect(html.match(/>Sending…<\/a>/g)).toHaveLength(1)
	})

	it("keeps a payout's link once its row has gone", () => {
		query.mockReturnValue({ data: { ...data, fees: [] }, isError: false })
		wallet.mutations = [sent('success')]
		const html = render()
		expect(html).toContain('No unclaimed fees.')
		expect(html).toMatch(
			new RegExp(
				`<p role="status"[^>]*>Payout of [^<]*<a href="/tx/${hash}"[^>]*>Sending…</a>`,
			),
		)
		// And the way to look it up again, which went with the row.
		wallet.receipt = { error: new Error('Transaction not found') }
		expect(render()).toMatch(
			new RegExp(
				`>Could not confirm</a> <button[^>]*aria-label="Check again ${HexFormatter.truncate(hash)}"[^>]*>Check again</button>`,
			),
		)
	})

	it('keeps the payouts when the list fails, and retries it in place of a reload', () => {
		query.mockReturnValue({ data: undefined, isError: true })
		wallet.mutations = [sent('success')]
		const html = render()
		expect(html).toContain('role="alert"')
		expect(html).toMatch(
			new RegExp(`Payout of [^<]*<a href="/tx/${hash}"[^>]*>Sending…</a>`),
		)
		expect(html).toContain('>Try again</button>')
		expect(html).not.toContain('reload')
	})

	it('lists a payout only once a wallet sends it', () => {
		query.mockReturnValue({ data: { ...data, fees: [] }, isError: false })
		for (const status of ['pending', 'error']) {
			wallet.mutations = [sent(status)]
			expect(render()).not.toContain('Payout of')
		}
		// Nor one just added, its arguments not yet set.
		query.mockReturnValue({ data, isError: false })
		wallet.mutations = [{ meta: { payout: true }, state: { status: 'idle' } }]
		expect(render()).not.toContain('Payout of')
	})

	it('keeps the payout it sent while a later attempt waits in the wallet or is refused', () => {
		wallet.status = 'connected'
		wallet.receipt = {
			data: { status: 'success', transactionHash: hash, logs: [] },
		}
		wallet.mutations = [sent('success'), sent('pending')]
		expect(render()).toContain(`href="/tx/${hash}"`)
		expect(button()).toContain('>Confirm in wallet…<')
		wallet.mutations = [sent('success'), sent('error')]
		expect(render()).toContain(`href="/tx/${hash}"`)
		expect(button()).toContain('>Retry<')
	})

	it('follows the payout it sent to the transaction that mined', () => {
		wallet.status = 'connected'
		wallet.mutations = [sent('error'), sent('success')]
		expect(render()).toMatch(new RegExp(`href="/tx/${hash}"[^>]*>Sending…</a>`))
		expect(button()).toContain('disabled=""') // no second payout before the first mines
		const mined = `0x${'cd'.repeat(32)}` // a fee bump replaced it
		const receipt = (logs: object[]) => ({
			data: { status: 'success', transactionHash: mined, logs },
		})
		wallet.receipt = receipt([payout(token)])
		expect(render()).toMatch(
			new RegExp(`href="/tx/${mined}"[^>]*>Paid out</a>`),
		)
		// Fees held since then pay out again, after a simulation of their own.
		expect(button()).not.toContain('disabled=""')
		wallet.simulation = {
			data: { request: {} },
			isSuccess: true,
			isFetching: true,
		}
		expect(button()).toContain('disabled=""')
		// A click whose simulation failed sent nothing, and the next one starts over.
		wallet.simulation = {
			data: { request: {} },
			error: new Error('reverted'),
			isError: true,
		}
		expect(button()).toContain('>Retry<')
		expect(button()).not.toContain('disabled=""')
		wallet.simulation = { data: { request: {} }, isSuccess: true }
		// A wait that gave up: the status line looks again, and the row offers to pay out again.
		const lost = new Error('Transaction not found')
		wallet.receipt = { error: lost, isFetching: true }
		expect(render()).toContain('>Sending…</a>')
		expect(button()).toContain('disabled=""')
		wallet.receipt = { error: lost }
		expect(render()).toContain('title="Transaction not found"')
		expect(render()).toMatch(
			/>Could not confirm<\/a> <button[^>]*>Check again<\/button>/,
		)
		expect(button()).toContain('>Pay out again<')
		expect(button()).not.toContain('disabled=""')
		expect(wallet.wait.mock.lastCall?.[0].queryFn()).toEqual({
			hash,
			timeout: 60_000,
		})
		expect(wallet.wait.mock.lastCall?.[0]).toMatchObject({
			retry: false,
			retryOnMount: false,
			refetchOnWindowFocus: false,
			refetchOnReconnect: false,
		})
		// A replacement that reverted.
		wallet.receipt = {
			data: { status: 'reverted', transactionHash: mined, logs: [] },
		}
		expect(render()).toMatch(
			new RegExp(`href="/tx/${mined}"[^>]*>Reverted</a>`),
		)
		expect(button()).toContain('>Pay out<')
		expect(button()).not.toContain('disabled=""') // a revert is an outcome: it can be retried
		// A cancellation mines too, and moves no fees.
		wallet.receipt = receipt([])
		expect(render()).toContain('>Not paid out</a>')
		wallet.receipt = receipt([payout(address)])
		expect(render()).toContain('>Not paid out</a>')
		wallet.receipt = receipt([payout(token, address)]) // the same event from another contract
		expect(render()).toContain('>Not paid out</a>')
	})

	it('keeps watching a payout after another sent to follow it up', () => {
		const retry = `0x${'ef'.repeat(32)}`
		wallet.mutations = [sent('success'), sent('success', token, retry)]
		wallet.receipts = {
			[hash]: {
				data: {
					status: 'success',
					transactionHash: hash,
					logs: [payout(token)],
				},
			},
			[retry]: {
				data: { status: 'success', transactionHash: retry, logs: [] },
			},
		}
		expect(render()).toMatch(
			new RegExp(
				`href="/tx/${hash}"[^>]*>Paid out ${HexFormatter.truncate(hash)}</a>, <a href="/tx/${retry}"[^>]*>Not paid out ${HexFormatter.truncate(retry)}</a>`,
			),
		)
		// One whose wait gave up is asked about until it is confirmed, whatever a later one did.
		wallet.status = 'connected'
		wallet.receipts[hash] = { error: new Error('Transaction not found') }
		expect(button()).toContain('>Pay out again<')
	})
})

describe('fee shares', () => {
	/** The line for the listed token's shares, if there is one. */
	const line = () =>
		render().match(/<p[^>]*>Devshare and buyback shares of .*?<\/p>/)?.[0]

	it("reads what each token's claim would send from one simulation, by the FeeManager's own logs", async () => {
		const [failing, empty] = [
			'0x20c0000000000000000000000000000000000001',
			'0x20c0000000000000000000000000000000000002',
		]
		const simulateCalls = vi.fn(async () => ({
			results: [
				{
					status: 'success',
					logs: [
						payout(token, undefined, 3n), // devshare's
						payout(token, undefined, 4n), // buyback's
						payout(token, address, 100n), // another contract's
					],
				},
				{ status: 'failure' }, // before N1, or with no wallet to send a share to
				{ status: 'success', logs: [] },
			],
		}))
		const tokens = [token, failing, empty] as const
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
		wallet.shares = { data: { [token]: 0n } }
		expect(line()).toBeUndefined()
	})

	it("offers a token's shares to a wallet on the explorer's network", () => {
		wallet.shares = { data: { [token]: 6996585634n } }
		expect(line()).toContain(
			'Devshare and buyback shares of pathUSD: 6,996.585634',
		)
		expect(line()).not.toContain('<button')
		wallet.status = 'connected'
		expect(line()).toMatch(
			/<button[^>]*aria-label="Claim pathUSD shares"[^>]*>Claim<\/button>/,
		)
		expect(line()).not.toContain('disabled=""')
		wallet.chainId = 1
		expect(line()).not.toContain('<button')
	})

	it('follows the claim it sent, and says whether it moved anything', () => {
		wallet.status = 'connected'
		wallet.shares = { data: { [token]: 5n } }
		wallet.claim.write = { isPending: true }
		expect(line()).toMatch(/disabled=""[^>]*>Confirm in wallet…</)
		wallet.claim.write = { error: new Error('User rejected') }
		expect(line()).toContain('>Retry<')
		wallet.claim.write = { data: hash }
		expect(line()).toMatch(new RegExp(`href="/tx/${hash}"[^>]*>Sending…</a>`))
		expect(line()).toContain('disabled=""') // no second claim before the first mines
		// Mined: the shares are gone, and the line stays for its outcome.
		wallet.shares = { data: { [token]: 0n } }
		const mined = (status: string, logs: object[]) => ({
			data: { status, transactionHash: hash, logs },
		})
		wallet.claim.receipt = mined('success', [payout(token)])
		expect(line()).toMatch(/<span role="status">.*>Claimed<\/a>/)
		expect(line()).not.toContain('<button')
		wallet.claim.receipt = mined('success', [payout(token, address)]) // another claim mined first
		expect(line()).toContain('>Nothing claimed</a>')
		wallet.claim.receipt = mined('reverted', [])
		expect(line()).toContain('>Reverted</a>')
		// A wait that gave up: shares still held can be claimed again.
		wallet.shares = { data: { [token]: 5n } }
		wallet.claim.receipt = { error: new Error('Transaction not found') }
		expect(line()).toMatch(
			new RegExp(
				`>Could not confirm</a> <button[^>]*aria-label="Check again ${HexFormatter.truncate(hash)}"[^>]*>Check again</button>`,
			),
		)
		expect(line()).toContain('>Claim</button>')
		expect(line()).not.toContain('disabled=""')
	})
})
