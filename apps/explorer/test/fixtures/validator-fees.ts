/**
 * The fees tab as its tests see it: every hook it calls is a mock that returns what `wallet` and `list` hold, and the
 * panel is rendered to markup. Tests take the component's exports from here, so the mocks are in place first.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { encodeAbiParameters, encodeEventTopics, type Hex } from 'viem'
import { beforeEach, expect, vi } from 'vitest'
import * as component from '#comps/ValidatorFees'
import { Abis } from '#lib/abis'
import { HexFormatter } from '#lib/formatting'

/** What a query or contract hook returns, as far as the panel reads it. */
export type Result = {
	data?: unknown
	error?: Error
	isError?: boolean
	isSuccess?: boolean
	isPending?: boolean
	isFetching?: boolean
	isLoading?: boolean
}

const mocks = vi.hoisted(() => ({
	query: vi.fn(),
	simulate: vi.fn(),
	readContract: vi.fn(),
	writeContract: vi.fn(),
	section: { mode: 'tabs' },
	wallet: {
		status: 'disconnected',
		chainId: 4217,
		// A row's simulation, and its read of what is held.
		simulation: {} as Result,
		held: {} as Result,
		// The panel's lock check, where it differs from a row's `simulation`.
		probe: undefined as Result | undefined,
		// Mutations in the cache, as `useMutationState` filters them.
		mutations: [] as { meta?: object; state: Record<string, unknown> }[],
		// Every sent transaction's receipt, or one by hash; `wait` takes each receipt query's options.
		receipt: {} as Result,
		receipts: {} as Record<string, Result>,
		wait: vi.fn(),
		// What each token's claim would send, where the chain has claiming, and a claim's simulation.
		shares: {} as Result,
		claimSimulation: {} as Result,
	},
}))
export const { query, section, simulate, readContract, writeContract, wallet } =
	mocks
vi.mock('@tanstack/react-query', () => ({
	skipToken: Symbol('skipToken'),
	// `query` takes every query's options, and answers for the fee list.
	useQuery: (options: { queryKey?: unknown[] }) => {
		const listed = query(options)
		return options.queryKey?.[0] === 'feeShares' ? wallet.shares : listed
	},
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
		if (call.functionName === 'claimFeeShares') return wallet.claimSimulation
		simulate(call)
		// Only a row's simulation has a scope key.
		return (call.scopeKey === undefined && wallet.probe) || wallet.simulation
	},
	useWriteContract: (options: unknown) => {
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
	Link: (props: {
		children: React.ReactNode
		params?: Record<string, string>
		to: string
		className?: string
		title?: string
	}) =>
		createElement(
			'a',
			{
				href: props.to.replace(
					/\$(\w+)/,
					(_, key) => props.params?.[key] ?? '',
				),
				className: props.className,
				title: props.title,
			},
			props.children,
		),
}))

export const address = '0x15d34aaf54267db7d7c367839aaf71a00a2c6a65'
export const hash = `0x${'ab'.repeat(32)}`
export const token = '0x20c0000000000000000000000000000000000000'
export const other = '0x20c0000000000000000000000000000000000001'
export const blockNumber = '123456'
export const fee = {
	token,
	name: 'PathUSD',
	symbol: 'pathUSD',
	currency: 'USD',
	amount: '1178057',
}

/** Lists `fees` for the recipient; `null` is a list not read yet, and `isError` a read that failed. */
export const list = (fees: object[] | null = [fee], isError = false) => {
	query.mockReturnValue({
		data: fees ? { blockNumber, fees } : undefined,
		isError,
	})
}
/** Connects a wallet, on the explorer's network unless told another. */
export const connect = (chainId = 4217) => {
	Object.assign(wallet, { status: 'connected', chainId })
}
/** A write that a fees tab sent, as the mutation cache holds it: a payout of `to`'s fees unless given other `args`. */
export const sent = (
	status: string,
	{
		to = token,
		from = address,
		data = hash,
		meta = { payout: true },
		args,
	}: {
		to?: string
		from?: string
		data?: string
		meta?: object
		args?: string[]
	} = {},
) => ({
	meta,
	state: {
		status,
		data,
		error: status === 'error' ? new Error('User rejected') : null,
		variables: { args: args ?? [from, to] },
	},
})
/** A `FeesDistributed` log of `to`'s fees to the recipient, from the FeeManager or `from`. */
export const distributed = (
	to: Hex = token,
	from: Hex = '0xfeec000000000000000000000000000000000000',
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
/** The receipt of a transaction that mined with `logs`, under `transactionHash`. */
export const mined = (
	logs: object[] = [],
	status = 'success',
	transactionHash = hash,
): Result => ({ data: { status, transactionHash, blockNumber: 7n, logs } })
/** A receipt wait that gave up. */
export const lost: Result = { error: new Error('Transaction not found') }

export const render = (active = true) =>
	renderToStaticMarkup(
		createElement(component.ValidatorFees, { address, active }),
	)
/** A pattern's source for a link to transaction `to` that reads `text`. */
export const link = (text: string, to = hash) =>
	`href="/tx/${to}"[^>]*>${text}</a>`
/** A pattern's source for the "Check again" of a token or transaction. */
export const again = (of: Hex) =>
	`<button[^>]*aria-label="Check again ${HexFormatter.truncate(of)}"[^>]*>Check again</button>`
/** Expects `html`, the panel unless given, to match the pattern `source`. */
export const shows = (source: string, html = render()) =>
	expect(html).toMatch(new RegExp(source))
/** Expects the panel's first button to read `label`, and to be enabled or not. */
export const expectButton = (label: string, enabled = true) => {
	const button = render().match(/<button[^>]*>[^<]*<\/button>/)?.[0]
	expect(button).toContain(`>${label}<`)
	expect(button?.includes('disabled=""')).toBe(!enabled)
}

beforeEach(() => {
	section.mode = 'tabs'
	list()
	Object.assign(wallet, {
		status: 'disconnected',
		chainId: 4217,
		simulation: { data: { request: {} }, isSuccess: true },
		held: { data: 1n, isSuccess: true },
		probe: undefined,
		mutations: [],
		receipt: { isPending: true },
		receipts: {},
		shares: {},
		claimSimulation: {},
	})
})

// Not `export … from`, which loads the component before the mocks.
// The hook is renamed, as a test calls it in a loop: its insides are mocks.
export const { payOut, readFeeShares, useSentFromTab: sentFromTab } = component
