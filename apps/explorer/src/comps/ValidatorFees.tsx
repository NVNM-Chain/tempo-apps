import {
	type Mutation,
	skipToken,
	useMutationState,
	useQueries,
	useQuery,
	useQueryClient,
} from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { Address } from 'ox'
import * as React from 'react'
import {
	BaseError,
	ContractFunctionRevertedError,
	type Hex,
	isAddressEqual,
	parseEventLogs,
} from 'viem'
import { Addresses } from 'viem/tempo'
import {
	useConnection,
	usePublicClient,
	useReadContract,
	useSimulateContract,
	useWriteContract,
} from 'wagmi'
import {
	AssetName,
	AssetSymbol,
	AssetContract,
	AssetCurrency,
	AssetAmount,
	AssetValue,
} from '#comps/AssetCells'
import { ConnectWallet } from '#comps/ConnectWallet'
import { DataGrid } from '#comps/DataGrid'
import { Sections } from '#comps/Sections'
import { Abis } from '#lib/abis'
import { HexFormatter } from '#lib/formatting'
import { useIsMounted } from '#lib/hooks'
import {
	refetchValidatorFeesUntil,
	validatorFeesQueryOptions,
} from '#lib/queries/validator-fees'
import { getTempoChain } from '#wagmi.config'

const columns: Record<'stacked' | 'tabs', DataGrid.Column[]> = {
	stacked: [
		{ label: 'Name', align: 'start', width: '1fr' },
		{ label: 'Contract', align: 'start', width: '1fr' },
		{ label: 'Amount', align: 'end', width: '0.5fr' },
		{ label: 'Payout', align: 'end', width: 'max-content' },
	],
	tabs: [
		{ label: 'Name', align: 'start', width: '1fr' },
		{ label: 'Ticker', align: 'start', width: '0.5fr' },
		{ label: 'Currency', align: 'start', width: '0.5fr' },
		{ label: 'Amount', align: 'end', width: '0.5fr' },
		{ label: 'Value', align: 'end', width: '0.5fr' },
		{ label: 'Payout', align: 'end', width: 'max-content' },
	],
}

/** The panel's text buttons. */
const action =
	'text-accent cursor-pointer press-down disabled:opacity-50 disabled:cursor-not-allowed'

export function ValidatorFees(props: ValidatorFees.Props): React.JSX.Element {
	const { address, active } = props
	const isMounted = useIsMounted()
	const mode = Sections.useSectionsMode()
	const visible = isMounted && (active || mode === 'stacked')
	const query = useQuery({
		...validatorFeesQueryOptions(address),
		enabled: visible,
	})
	const paidTokens = usePaidTokens(address)
	const queryClient = useQueryClient()
	// The latest block a payout from this page mined in: one poll reads the fees until they show it.
	const [minedAt, setMinedAt] = React.useState<bigint>()
	const onMined = React.useCallback(
		(block: bigint) =>
			setMinedAt((top) => (top !== undefined && top >= block ? top : block)),
		[],
	)
	// The block that poll gave up on: until the list shows it, the panel offers to read again.
	const [missed, setMissed] = React.useState<bigint>()
	React.useEffect(() => {
		if (minedAt === undefined) return
		const stop = new AbortController()
		void refetchValidatorFeesUntil(
			queryClient,
			address,
			minedAt,
			stop.signal,
		).then((shown) => {
			if (!shown && !stop.signal.aborted) setMissed(minedAt)
		})
		return () => stop.abort()
	}, [address, minedAt, queryClient])
	const behind =
		missed !== undefined &&
		query.data !== undefined &&
		BigInt(query.data.blockNumber) < missed

	const fees = query.data?.fees ?? []
	const symbols = new Map(
		fees.map((fee) => [fee.token.toLowerCase(), fee.symbol]),
	)
	const chain = getTempoChain()
	const connection = useConnection()
	// Asked once, of the first row, from a wallet on this chain: a fork locks every payout alike.
	const asks =
		visible &&
		fees.length > 0 &&
		connection.status === 'connected' &&
		connection.chainId === chain.id
	const probe = useSimulateContract({
		chainId: chain.id,
		address: Addresses.feeManager,
		abi: Abis.feeManager,
		functionName: 'distributeFees',
		args: fees[0] && [address, fees[0].token],
		query: { enabled: asks },
	})
	const locked = isLocked(probe.error)
	return (
		<>
			{/* Retried in place: the payouts below are in memory, which a reload would lose. */}
			{query.isError && (
				<p role="alert" className="p-[16px] text-[13px] text-red-400">
					Unable to load the latest unclaimed fees.{' '}
					<button
						type="button"
						disabled={query.isFetching}
						onClick={() => void query.refetch()}
						className={action}
					>
						{query.isFetching ? 'Retrying…' : 'Try again'}
					</button>
				</p>
			)}
			{/* A refresh that failed keeps the rows it had, and their payouts. */}
			{(query.data || !query.isError) && (
				<DataGrid
					columns={columns}
					items={(mode) =>
						fees.map((fee) => {
							const asset = {
								address: fee.token,
								metadata: {
									name: fee.name ?? fee.symbol ?? 'TIP-20',
									symbol: fee.symbol ?? undefined,
									currency: fee.currency ?? undefined,
									decimals: 6,
								},
								balance: BigInt(fee.amount),
								valuation: undefined,
							}
							const payout = (
								<Payout
									key="payout"
									recipient={address}
									token={fee.token}
									visible={visible}
									amount={fee.amount}
									locked={locked}
									reload={() => {
										void query.refetch()
										if (asks) void probe.refetch()
									}}
								/>
							)
							return {
								key: fee.token,
								className: 'copy-13',
								cells:
									mode === 'stacked'
										? [
												<AssetName key="name" asset={asset} />,
												<AssetContract key="contract" asset={asset} />,
												<AssetAmount key="amount" asset={asset} />,
												payout,
											]
										: [
												<AssetName key="name" asset={asset} />,
												<AssetSymbol key="symbol" asset={asset} />,
												<AssetCurrency key="currency" asset={asset} />,
												<AssetAmount key="amount" asset={asset} />,
												<AssetValue key="value" asset={asset} />,
												payout,
											],
								link: {
									href: `/address/${fee.token}?tab=transfers` as const,
									search: { a: address },
									title: `View token ${fee.token}`,
								},
							}
						})
					}
					totalItems={fees.length}
					page={1}
					pagination={null}
					loading={!query.data}
					emptyState="No unclaimed fees."
				/>
			)}
			<div className="px-[16px] py-3 flex flex-col gap-[8px]">
				<p className="text-[13px] text-secondary">
					Fees held in the FeeManager for this recipient. Anyone may pay them
					out; they go to the recipient, not to the sender. Fees marked Locked
					stay held until a later fork opens payouts.
				</p>
				{behind && (
					<p className="text-[13px] text-secondary">
						The list has not caught up with the payout yet.{' '}
						<button
							type="button"
							disabled={query.isFetching}
							onClick={() => void query.refetch()}
							className={action}
						>
							{query.isFetching ? 'Refreshing…' : 'Refresh'}
						</button>
					</p>
				)}
				{/* Outside the rows, which go once nothing is held. Each line is read out whole when its outcome comes. */}
				{paidTokens.map((token) => (
					<p key={token} role="status" className="text-[13px] text-secondary">
						Payout of {symbols.get(token) ?? HexFormatter.truncate(token)}:{' '}
						<PayoutStatus recipient={address} token={token} onMined={onMined} />
					</p>
				))}
				{/* A row of its own: beside the note, it shrinks to nothing and draws over the text. */}
				<div className="flex">
					<ConnectWallet />
				</div>
			</div>
		</>
	)
}

export declare namespace ValidatorFees {
	type Props = { address: Address.Address; active: boolean }
}

/** The token of a cached wagmi write, if it is a payout to `recipient` that a fees tab sent. */
function payoutToken(
	mutation: Pick<Mutation, 'meta' | 'state'>,
	recipient: Address.Address,
): Address.Address | undefined {
	// Tagged: the contract writer sends the same call through the same mutation, on whichever network the wallet is.
	if (mutation.meta?.payout !== true) return undefined
	// Unset until the write starts.
	const { args } = (mutation.state.variables ?? {}) as {
		args?: readonly [Address.Address, Address.Address]
	}
	return args && isAddressEqual(args[0], recipient)
		? (args[1].toLowerCase() as Address.Address)
		: undefined
}

/** The tokens of payouts to `recipient` a fees tab sent, lowercased: the mutation cache keeps them past their rows. */
export function usePaidTokens(recipient: Address.Address): Address.Address[] {
	const tokens = useMutationState({
		filters: { mutationKey: ['writeContract'], status: 'success' },
		select: (mutation) => payoutToken(mutation, recipient),
	})
	return [...new Set(tokens.filter((token) => token !== undefined))]
}

/** The latest attempt to pay `token` out to `recipient`, and each payout a wallet sent, oldest first, with how it ended. */
function usePayouts(recipient: Address.Address, token: Address.Address) {
	const attempts = useMutationState({
		filters: {
			mutationKey: ['writeContract'],
			predicate: (mutation) =>
				payoutToken(mutation, recipient) === token.toLowerCase(),
		},
		select: ({ state }) => state,
	})
	// One still in the wallet, or refused there, has no transaction.
	const hashes = attempts.flatMap(({ status, data }) =>
		status === 'success' ? [data as Hex] : [],
	)
	const chainId = getTempoChain().id
	const client = usePublicClient({ chainId })
	// Each payout's mined receipt, a replacement's if the wallet sped it up or cancelled it, reverted or not (wagmi's
	// waiter throws on a revert). The row and the status line share these queries. One the pool dropped never mines:
	// its wait gives up after a minute, and it is looked up again only from the status line. Every payout stays
	// watched, as the one sent after it need not be the one that pays.
	const receipts = useQueries({
		queries: hashes.map((hash) => ({
			queryKey: ['payoutReceipt', chainId, hash],
			queryFn: client
				? () => client.waitForTransactionReceipt({ hash, timeout: 60_000 })
				: skipToken,
			staleTime: Number.POSITIVE_INFINITY,
			retry: false,
			retryOnMount: false,
			refetchOnWindowFocus: false,
			refetchOnReconnect: false,
		})),
	})
	const sent = receipts.map((receipt, i) => {
		const found = receipt.data
		const waiting = !found && (receipt.isPending || receipt.isFetching)
		return {
			hash: hashes[i] as Hex,
			found,
			waiting,
			lost: !found && !waiting,
			paid:
				found?.status === 'success' &&
				parseEventLogs({
					abi: Abis.feeManager,
					eventName: 'FeesDistributed',
					args: { validator: recipient, token },
					// Only the FeeManager's: another contract can emit an event of the same shape.
					logs: found.logs.filter((log) =>
						isAddressEqual(log.address, Addresses.feeManager),
					),
				}).length > 0,
			error: receipt.error,
			check: () => void receipt.refetch(),
		}
	})
	return {
		attempt: attempts.at(-1),
		sent,
		waiting: sent.some(({ waiting }) => waiting),
		// Any of them: a later one from another wallet or nonce key settles nothing for it.
		unconfirmed: sent.some(({ lost }) => lost),
		// The latest block one of them mined in.
		minedAt: sent.reduce<bigint | undefined>(
			(top, { found }) =>
				found && (top === undefined || found.blockNumber > top)
					? found.blockNumber
					: top,
			undefined,
		),
	}
}

/** Each payout a wallet sent, and how it ended. */
function PayoutStatus(props: {
	recipient: Address.Address
	token: Address.Address
	onMined: (block: bigint) => void
}): React.JSX.Element {
	const { recipient, token, onMined } = props
	const { sent, minedAt } = usePayouts(recipient, token)

	React.useEffect(() => {
		if (minedAt !== undefined) onMined(minedAt)
	}, [minedAt, onMined])

	return (
		<>
			{sent.map(({ hash, found, waiting, lost, paid, error, check }, i) => {
				// By transaction, which tells several payouts of one token apart.
				const id = HexFormatter.truncate(found?.transactionHash ?? hash)
				return (
					<React.Fragment key={hash}>
						{i > 0 && ', '}
						<Link
							to="/tx/$hash"
							params={{ hash: found?.transactionHash ?? hash }}
							title={error?.message}
							className="text-accent press-down"
						>
							{waiting
								? 'Sending…'
								: !found
									? 'Could not confirm'
									: found.status !== 'success'
										? 'Reverted'
										: paid
											? 'Paid out'
											: 'Not paid out'}
							{sent.length > 1 && ` ${id}`}
						</Link>
						{lost && (
							<>
								{' '}
								<button
									type="button"
									aria-label={`Check again ${id}`}
									onClick={check}
									className={action}
								>
									Check again
								</button>
							</>
						)}
					</React.Fragment>
				)
			})}
		</>
	)
}

/**
 * Sends the payout from fresh reads of what is held and of its simulation: someone may have paid it out since. With
 * an earlier payout `unconfirmed`, it asks first, as the reads cannot tell whether that one is still pending. Once
 * `signal` aborts, it sends nothing. `busy` holds its row to one click at a time until the wallet has answered: a
 * second click can land before the button redraws as disabled.
 */
export async function payOut<request>(
	held: { refetch: () => Promise<{ isSuccess: boolean; data?: bigint }> },
	simulation: {
		refetch: () => Promise<{ isSuccess: boolean; data?: { request: request } }>
	},
	send: (request: request) => unknown,
	{
		unconfirmed = false,
		signal,
		busy = { current: false },
	}: {
		unconfirmed?: boolean
		signal?: AbortSignal | undefined
		busy?: { current: boolean }
	} = {},
): Promise<void> {
	if (busy.current) return
	busy.current = true
	try {
		const [fees, call] = await Promise.all([
			held.refetch(),
			simulation.refetch(),
		])
		const ask =
			'An earlier payout may still go through, and then this one pays out nothing for its fee. Pay out again?'
		if (
			fees.isSuccess &&
			(fees.data ?? 0n) > 0n &&
			call.isSuccess &&
			call.data &&
			!signal?.aborted &&
			(!unconfirmed || window.confirm(ask))
		)
			await send(call.data.request)
	} finally {
		busy.current = false
	}
}

/** Whether a simulated payout failed because a fork holds the fees. */
function isLocked(error: unknown): boolean {
	return (
		error instanceof BaseError &&
		error.walk(
			(e) =>
				e instanceof ContractFunctionRevertedError &&
				e.data?.errorName === 'FeesLocked',
		) !== null
	)
}

/** `distributeFees(recipient, token)` from the connected wallet, sent once its simulation goes through. */
function Payout(props: {
	recipient: Address.Address
	token: Address.Address
	/** Whether the panel shows: a hidden tab still renders its rows, and reads nothing. */
	visible: boolean
	/** What the list shows held. */
	amount: string
	/** Whether the panel found payouts locked. */
	locked: boolean
	/** Reads the list and the panel's lock check again. */
	reload: () => void
}): React.JSX.Element {
	const { recipient, token, amount } = props
	const chain = getTempoChain()
	const connection = useConnection()
	const connected = connection.status === 'connected'
	const onChain = connection.chainId === chain.id
	const { attempt, waiting, unconfirmed, minedAt } = usePayouts(
		recipient,
		token,
	)
	// A new listed amount or a mined payout reads what is held again, and drops the last simulation.
	const scopeKey = [amount, minedAt].join()
	const simulation = useSimulateContract({
		// Also binds the write to this chain: a wallet on another one is refused, not sent there.
		chainId: chain.id,
		address: Addresses.feeManager,
		abi: Abis.feeManager,
		functionName: 'distributeFees',
		args: [recipient, token],
		scopeKey,
		// Run by a click alone: one per row on load would queue ahead of the clicked row's checks.
		query: { enabled: false },
	})
	// What is held now, from the chain: the list trails it, and a payout of nothing still goes through.
	const held = useReadContract({
		chainId: chain.id,
		address: Addresses.feeManager,
		abi: Abis.feeManager,
		functionName: 'collectedFees',
		args: [recipient, token],
		scopeKey,
		query: { enabled: props.visible },
	})
	const write = useWriteContract({
		// Never collected: once its row goes, nothing observes the write, which the status line and the tab still read.
		mutation: { meta: { payout: true }, gcTime: Number.POSITIVE_INFINITY },
	})
	// Aborted when the row goes, hides or changes recipient, token or wallet: a click still reading then sends nothing.
	const stop = React.useRef<AbortController>(null)
	// biome-ignore lint/correctness/useExhaustiveDependencies: each of these changing ends the click before it
	React.useEffect(() => {
		const controller = new AbortController()
		stop.current = controller
		return () => controller.abort()
	}, [recipient, token, props.visible, connection.address, connection.chainId])
	const busy = React.useRef(false)

	const locked = props.locked || isLocked(simulation.error)
	// Named with the token: every row has the same buttons.
	const named = HexFormatter.truncate(token)
	// What is held, the list and the lock, asked again by hand: the list may still show an amount paid out since.
	const again = (
		<button
			type="button"
			aria-label={`Check again ${named}`}
			disabled={held.isFetching || simulation.isFetching}
			title={(held.error as BaseError | null)?.shortMessage}
			onClick={() => {
				props.reload()
				void held.refetch()
				// A lock this row's own click met clears only when its simulation runs again.
				if (simulation.isError) void simulation.refetch()
			}}
			className={action}
		>
			Check again
		</button>
	)
	// In words, not a title: a linked row takes no hover, and a disabled button no focus. Why fees are locked is in
	// the note under the grid.
	const empty = held.isSuccess && held.data === 0n
	const why = empty
		? 'Nothing held now'
		: !connected
			? 'Connect a wallet'
			: !onChain
				? `Switch to ${chain.name}`
				: locked
					? 'Locked'
					: undefined
	if (why)
		return (
			<span className="text-tertiary">
				{why}
				{/* Fees are held again as blocks are made, and a fork opens payouts: neither shows until asked. */}
				{(empty || why === 'Locked') && <> {again}</>}
			</span>
		)
	if (held.isError) return again

	const pending = attempt?.status === 'pending'
	// A click's failed simulation, else the wallet's refusal: either way the next click starts over.
	const error = (simulation.error ?? attempt?.error) as
		| BaseError
		| null
		| undefined
	const label = pending
		? 'Confirm in wallet…'
		: unconfirmed
			? 'Pay out again'
			: error
				? 'Retry'
				: 'Pay out'
	const disabled =
		!held.isSuccess ||
		held.isFetching ||
		simulation.isFetching ||
		pending ||
		waiting
	return (
		<button
			type="button"
			aria-label={`${label} ${named}`}
			disabled={disabled}
			title={error?.shortMessage ?? 'Pay the held fees out to this recipient'}
			onClick={() =>
				void payOut(
					held,
					simulation,
					// A refusal stays in the write's state, which the button shows.
					(request) => write.mutateAsync(request).catch(() => undefined),
					{ unconfirmed, signal: stop.current?.signal, busy },
				)
			}
			className={action}
		>
			{label}
		</button>
	)
}
