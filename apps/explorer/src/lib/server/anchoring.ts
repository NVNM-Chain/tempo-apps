import { createServerFn } from '@tanstack/react-start'
import { formatAbiItem } from 'abitype'
import { encodeAbiParameters, getAbiItem, keccak256, toHex } from 'viem'
import * as z from 'zod/mini'
import { anchoringAbi } from '#lib/abis'
import {
	ANCHORING_ADDRESS,
	ANCHORING_PER_PAGE,
	type AnchoringEvent,
	type AnchoringRecord,
	type AnchoringRegistry,
} from '#lib/domain/anchoring'
import { indexer, type Row, readDistinct } from '#lib/server/dex-indexer'
import { zPositiveInt } from '#lib/zod'
import { getBatchedClient } from '#wagmi.config'

// Registries and records are read from the node rather than an index: the ones seeded at
// genesis emitted no events.

const contract = { address: ANCHORING_ADDRESS, abi: anchoringAbi } as const

/** The events that name a registry. */
const registryEvents = anchoringAbi.filter(
	(item): item is Extract<typeof item, { type: 'event' }> =>
		item.type === 'event' &&
		item.inputs.some((input) => input.name === 'registryId'),
)

/** The contract's first page, at its default size. */
const FIRST_PAGE = {
	key: '0x',
	offset: 0n,
	limit: 0n,
	countTotal: false,
	reverse: false,
} as const

type Client = ReturnType<typeof getBatchedClient>

/** A storage word, for the two counts no view returns: the migration's layout. */
async function word(client: Client, slot: `0x${string}`) {
	const value = await client.getStorageAt({ address: ANCHORING_ADDRESS, slot })
	return BigInt(value ?? 0)
}

/** `_registryCount`, above `_formerAdmin` in slot 3. Ids run `1..count`. */
async function registryCount(client: Client) {
	return Number((await word(client, toHex(3, { size: 32 }))) >> 160n)
}

/** `_recordCount[registryId]`, the mapping at slot 5. Ids run `1..count`. */
async function recordCount(client: Client, registryId: number) {
	const slot = keccak256(
		encodeAbiParameters(
			[{ type: 'uint256' }, { type: 'uint256' }],
			[BigInt(registryId), 5n],
		),
	)
	return Number(await word(client, slot))
}

/**
 * `view`'s answer, to take once the count asked for with it is checked: a view reverts for an id
 * past the count, and a chain may have no contract to answer.
 */
const later = <T>(view: Promise<T>) =>
	view.then(
		(value) => () => value,
		(error: unknown) => (): T => {
			throw error
		},
	)

/** The ids on 1-based page `page` of `1..total` listed newest first; none past the end. */
export function newestFirst(total: number, page: number, perPage: number) {
	const last = total - (page - 1) * perPage
	if (last < 1) return []
	const first = Math.max(1, last - perPage + 1)
	return Array.from({ length: last - first + 1 }, (_, i) => last - i)
}

function registryOf(
	registry: Omit<AnchoringRegistry, 'id'> & { id: bigint },
): AnchoringRegistry {
	return { ...registry, id: Number(registry.id) }
}

function recordOf(
	record: Omit<AnchoringRecord, 'recordId' | 'index' | 'registryId'> & {
		recordId: bigint
		index: bigint
		registryId: bigint
	},
): AnchoringRecord {
	return {
		...record,
		recordId: Number(record.recordId),
		index: Number(record.index),
		registryId: Number(record.registryId),
	}
}

/** Registries newest first, and how many there are. */
export const fetchAnchoringRegistries = createServerFn({ method: 'POST' })
	.inputValidator(z.object({ page: zPositiveInt() }))
	.handler(async ({ data }) => {
		const client = getBatchedClient()
		const [total, listed] = await Promise.all([
			registryCount(client),
			later(
				client.readContract({
					...contract,
					functionName: 'registries',
					args: [
						0n,
						{
							...FIRST_PAGE,
							offset: BigInt((data.page - 1) * ANCHORING_PER_PAGE),
							limit: BigInt(ANCHORING_PER_PAGE),
							reverse: true,
						},
					],
				}),
			),
		])
		if (total === 0) return { registries: [], total }
		return { registries: listed()[0].map(registryOf), total }
	})

/** The most the name index returns at once. */
const NAME_INDEX_LIMIT = 200

/**
 * Registries whose name contains `q`, by id, from `offset`, and whether more follow; none
 * unless the node runs `--anchoring.name-index`.
 */
async function nameIndex(
	client: Client,
	q: string,
	offset: number,
	limit: number,
): Promise<{ registries: AnchoringRegistry[]; more: boolean }> {
	try {
		const answer = (await client.request({
			method: 'anchoring_searchRegistriesByName',
			params: [{ name: q, mode: 'contains', offset, limit }],
		} as never)) as { registries: AnchoringRegistry[]; nextKey: string | null }
		return { registries: answer.registries, more: Boolean(answer.nextKey) }
	} catch {
		return { registries: [], more: false }
	}
}

/** The registries named `q` and the latest version of each record with checksum `q`. */
async function exactMatches(client: Client, q: string) {
	const [count, named, anchored] = await Promise.all([
		registryCount(client),
		later(
			client.readContract({
				...contract,
				functionName: 'registriesByName',
				args: [q, 1, FIRST_PAGE],
			}),
		),
		later(
			client.readContract({
				...contract,
				functionName: 'records',
				args: [0n, q, 0n, 0n, FIRST_PAGE],
			}),
		),
	])
	if (count === 0) return { named: [], records: [] }
	return {
		named: named()[0].map(registryOf),
		records: anchored()[0].map(recordOf),
	}
}

/** The name typed first, then the names beginning with it, then the rest, each by id. */
function rankByName(registries: AnchoringRegistry[], q: string) {
	const lower = q.toLowerCase()
	const tier = ({ name }: AnchoringRegistry) => {
		const lowered = name.toLowerCase()
		return lowered === lower ? 0 : lowered.startsWith(lower) ? 1 : 2
	}
	return registries.toSorted((a, b) => tier(a) - tier(b) || a.id - b.id)
}

/**
 * The best `limit` registries whose name is or contains `q`, and as many of the latest
 * versions of records with checksum `q`: suggestions, not every match.
 */
export const searchAnchoring = createServerFn({ method: 'POST' })
	.inputValidator(z.object({ q: z.string(), limit: zPositiveInt() }))
	.handler(({ data }) => findAnchoring(data.q, data.limit))

export async function findAnchoring(
	q: string,
	limit: number,
): Promise<{ registries: AnchoringRegistry[]; records: AnchoringRecord[] }> {
	const client = getBatchedClient()
	// The index answers by id, so the name typed can sit behind names that contain it.
	const asked = Math.min(NAME_INDEX_LIMIT, limit * 8)
	const [{ named, records }, partial] = await Promise.all([
		exactMatches(client, q),
		nameIndex(client, q, 0, asked),
	])
	const byId = new Map([...named, ...partial.registries].map((r) => [r.id, r]))
	return {
		registries: rankByName([...byId.values()], q).slice(0, limit),
		records: records.slice(0, limit),
	}
}

/**
 * Page `page` of the registries whose name is or contains `q`, those named `q` first on
 * page 1, and the latest version of each record with checksum `q`. The index pages by id
 * and counts nothing, so a page says only whether another follows.
 */
export const searchAnchoringPage = createServerFn({ method: 'POST' })
	.inputValidator(z.object({ q: z.string(), page: zPositiveInt() }))
	.handler(async ({ data: { q, page } }) => {
		const client = getBatchedClient()
		const [{ named, records }, matches] = await Promise.all([
			exactMatches(client, q),
			nameIndex(client, q, (page - 1) * ANCHORING_PER_PAGE, ANCHORING_PER_PAGE),
		])
		const exact = new Set(named.map((r) => r.id))
		const rest = matches.registries.filter((r) => !exact.has(r.id))
		return {
			registries: rankByName([...(page === 1 ? named : []), ...rest], q),
			records,
			more: matches.more,
		}
	})

/**
 * A registry's latest events, newest first, and the events the indexer did not answer for.
 * NVNM's tidx keeps them in `anchoring_events`, ordered by registry; a tidx without that table
 * decodes each event in its own query, and one past its time limit fails alone. Those scans
 * wait for `exists`: for an id no registry has they would run back to the first block.
 */
async function fetchRegistryEvents(
	chainId: number,
	registryId: number,
	limit: number,
	exists: Promise<boolean>,
) {
	const page = (
		from: string,
		columns: string,
		filter = '',
		signature?: string,
	) =>
		readDistinct(
			limit,
			(after) =>
				indexer(
					chainId,
					`SELECT tx_hash, block_num, log_idx, ${columns}
					FROM ${from} WHERE registryId = ${registryId} ${filter}
					${after ? `AND (block_num, log_idx) < (${after.block_num}, ${after.log_idx})` : ''}
					ORDER BY block_num DESC, log_idx DESC LIMIT ${limit}`,
					signature,
				),
			'tx_hash',
			'log_idx',
		)
	// Record ids run from 1, and the table stores 0 for the events without one.
	const eventOf = (row: Row, event = String(row.event)): AnchoringEvent => ({
		event,
		recordId: Number(row.recordId) || undefined,
		caller: String(row.caller),
		transactionHash: String(row.tx_hash),
		blockNumber: Number(row.block_num),
		logIndex: Number(row.log_idx),
	})
	try {
		const rows = await page('anchoring_events', 'caller, event, recordId')
		return { events: rows.map((row) => eventOf(row)), unlisted: [] }
	} catch (error) {
		// Only a tidx without the table decodes the events itself: on any other failure it has
		// not answered, and five scans would load it further.
		if (!String(error).includes("'anchoring_events' is not allowed")) {
			console.error('Failed to read registry events:', error)
			return { events: [], unlisted: registryEvents.map((event) => event.name) }
		}
	}
	if (!(await exists)) return { events: [], unlisted: [] }
	const read = async (event: (typeof registryEvents)[number], since = 0) => {
		const withRecord = event.inputs.some((input) => input.name === 'recordId')
		const rows = await page(
			event.name,
			withRecord ? 'caller, recordId' : 'caller',
			`AND address = '${ANCHORING_ADDRESS}' AND block_num >= ${since}`,
			formatAbiItem(event).replace(/^event /, ''),
		)
		return rows.map((row) => eventOf(row, event.name))
	}
	// `registryId` is not a topic, so a query scans back from the head until it fills a page;
	// the registry's AddRegistry block stops it. Registries seeded at genesis have none.
	const created = read(getAbiItem({ abi: anchoringAbi, name: 'AddRegistry' }))
	const since = created.then(
		(events) => events.at(-1)?.blockNumber ?? 0,
		() => 0,
	)
	const found = await Promise.allSettled(
		registryEvents.map((event) =>
			event.name === 'AddRegistry'
				? created
				: since.then((block) => read(event, block)),
		),
	)
	const events: AnchoringEvent[] = []
	const unlisted: string[] = []
	found.forEach((result, i) => {
		const { name } = registryEvents[i]
		if (result.status === 'fulfilled') events.push(...result.value)
		else {
			unlisted.push(name)
			console.error(`Failed to read ${name} events:`, result.reason)
		}
	})
	return {
		events: events
			.sort((a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex)
			.slice(0, limit),
		unlisted,
	}
}

/**
 * A registry, the latest version of each of its records newest first, how many records it
 * has, and its latest events: one past a page, to tell there are more.
 */
export const fetchAnchoringRegistry = createServerFn({ method: 'POST' })
	.inputValidator(
		z.object({ registryId: zPositiveInt(), page: zPositiveInt() }),
	)
	.handler(async ({ data }) => {
		const client = getBatchedClient()
		/** `limit` records from `offset`, newest first. */
		const recordsFrom = (offset: number, limit: number) =>
			client
				.readContract({
					...contract,
					functionName: 'records',
					args: [
						BigInt(data.registryId),
						'',
						0n,
						0n,
						{ ...FIRST_PAGE, offset: BigInt(offset), limit: BigInt(limit) },
					],
				})
				.then(([rows]) => rows.map(recordOf).reverse())
		const counts = Promise.all([
			registryCount(client),
			recordCount(client, data.registryId),
		])
		const listed = fetchRegistryEvents(
			client.chain.id,
			data.registryId,
			ANCHORING_PER_PAGE + 1,
			counts.then(
				([count]) => data.registryId <= count,
				() => false,
			),
		)
		const [[count, total], found, whole] = await Promise.all([
			counts,
			later(
				client.readContract({
					...contract,
					functionName: 'registries',
					args: [BigInt(data.registryId), FIRST_PAGE],
				}),
			),
			// Most registries fit one page, which needs no count to ask for.
			later(recordsFrom(0, ANCHORING_PER_PAGE)),
		])
		if (data.registryId < 1 || data.registryId > count) return null
		const ids = newestFirst(total, data.page, ANCHORING_PER_PAGE)
		const oldest = ids.at(-1)
		const [records, { events, unlisted }] = await Promise.all([
			oldest === undefined
				? []
				: total <= ANCHORING_PER_PAGE
					? whole()
					: recordsFrom(oldest - 1, ids.length),
			listed,
		])
		const [[registry]] = found()
		if (!registry) throw new Error(`registry ${data.registryId} not returned`)
		return { registry: registryOf(registry), records, total, events, unlisted }
	})

/** A record's latest version, and its versions newest first. The latest's `index` is how many there are. */
export const fetchAnchoringRecord = createServerFn({ method: 'POST' })
	.inputValidator(
		z.object({
			registryId: zPositiveInt(),
			recordId: zPositiveInt(),
			page: zPositiveInt(),
		}),
	)
	.handler(async ({ data }) => {
		const client = getBatchedClient()
		const version = (index: number) =>
			client
				.readContract({
					...contract,
					functionName: 'records',
					args: [
						BigInt(data.registryId),
						'',
						BigInt(data.recordId),
						BigInt(index),
						FIRST_PAGE,
					],
				})
				.then(([rows]) => rows.map(recordOf))
		// Index 0 asks for the latest.
		const [total, found] = await Promise.all([
			recordCount(client, data.registryId),
			later(version(0)),
		])
		if (data.recordId < 1 || data.recordId > total) return null
		const [latest] = found()
		if (!latest)
			throw new Error(`record ${data.registryId}/${data.recordId} not returned`)
		const ids = newestFirst(latest.index, data.page, ANCHORING_PER_PAGE)
		// The latest is in hand, and it is most records' only version.
		const versions = await Promise.all(
			ids.map((index) => (index === latest.index ? [latest] : version(index))),
		)
		return { latest, versions: versions.flat() }
	})
