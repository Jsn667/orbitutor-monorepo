/**
 * A minimal streaming ZIP writer for the account export (WS11). No
 * dependency: Node's zlib gives deflate and CRC-32.
 *
 * Entries arrive one at a time from an async iterable, each fully in memory
 * (a table's JSON or one blob), so the sizes and CRC are known before the
 * local header is written: no data descriptors. Only the entry being written
 * and the central directory records are held, never the whole archive.
 * ZIP64 records are written when the archive passes 4 GiB or 65 535 entries;
 * a single entry must stay under 4 GiB (uploads are capped at 25 MB).
 * Names are UTF-8 (general purpose flag bit 11).
 */
import { crc32, deflateRawSync } from "node:zlib";

export interface ZipEntry {
	/** `/`-separated relative path inside the archive. */
	name: string;
	data: Uint8Array;
	/** Deflate (default) or store. Store suits already-compressed bytes. */
	compress?: boolean;
}

const MAX_32 = 0xffffffff;
const MAX_16 = 0xffff;
const UTF8_FLAG = 0x0800;

function dosDateTime(date: Date): { time: number; date: number } {
	const year = Math.max(1980, date.getUTCFullYear());
	return {
		time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2),
		date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
	};
}

function assertEntryName(name: string): void {
	const parts = name.split("/");
	if (!name || name.startsWith("/") || name.includes("\\") || /[\u0000-\u001f]/.test(name) || parts.some((p) => p === "" || p === "." || p === "..")) {
		throw new Error("Invalid zip entry name");
	}
}

interface CentralRecord {
	name: Buffer;
	method: number;
	crc: number;
	compressedSize: number;
	size: number;
	offset: number;
}

function centralRecord(r: CentralRecord, stamp: { time: number; date: number }): Buffer {
	const needsZip64 = r.offset >= MAX_32;
	const extra = needsZip64 ? Buffer.alloc(12) : Buffer.alloc(0);
	if (needsZip64) {
		extra.writeUInt16LE(0x0001, 0);
		extra.writeUInt16LE(8, 2);
		extra.writeBigUInt64LE(BigInt(r.offset), 4);
	}
	const header = Buffer.alloc(46);
	header.writeUInt32LE(0x02014b50, 0);
	header.writeUInt16LE(needsZip64 ? 45 : 20, 4); // version made by (MS-DOS / spec version)
	header.writeUInt16LE(needsZip64 ? 45 : 20, 6); // version needed
	header.writeUInt16LE(UTF8_FLAG, 8);
	header.writeUInt16LE(r.method, 10);
	header.writeUInt16LE(stamp.time, 12);
	header.writeUInt16LE(stamp.date, 14);
	header.writeUInt32LE(r.crc, 16);
	header.writeUInt32LE(r.compressedSize, 20);
	header.writeUInt32LE(r.size, 24);
	header.writeUInt16LE(r.name.length, 28);
	header.writeUInt16LE(extra.length, 30);
	header.writeUInt16LE(0, 32); // comment length
	header.writeUInt16LE(0, 34); // disk number
	header.writeUInt16LE(0, 36); // internal attributes
	header.writeUInt32LE(0, 38); // external attributes
	header.writeUInt32LE(needsZip64 ? MAX_32 : r.offset, 42);
	return Buffer.concat([header, r.name, extra]);
}

function endRecords(count: number, cdOffset: number, cdSize: number): Buffer {
	const parts: Buffer[] = [];
	const zip64 = count >= MAX_16 || cdOffset >= MAX_32 || cdSize >= MAX_32;
	if (zip64) {
		const record = Buffer.alloc(56);
		record.writeUInt32LE(0x06064b50, 0);
		record.writeBigUInt64LE(44n, 4);
		record.writeUInt16LE(45, 12);
		record.writeUInt16LE(45, 14);
		record.writeUInt32LE(0, 16);
		record.writeUInt32LE(0, 20);
		record.writeBigUInt64LE(BigInt(count), 24);
		record.writeBigUInt64LE(BigInt(count), 32);
		record.writeBigUInt64LE(BigInt(cdSize), 40);
		record.writeBigUInt64LE(BigInt(cdOffset), 48);
		const locator = Buffer.alloc(20);
		locator.writeUInt32LE(0x07064b50, 0);
		locator.writeUInt32LE(0, 4);
		locator.writeBigUInt64LE(BigInt(cdOffset + cdSize), 8);
		locator.writeUInt32LE(1, 16);
		parts.push(record, locator);
	}
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(0, 4);
	end.writeUInt16LE(0, 6);
	end.writeUInt16LE(zip64 ? MAX_16 : count, 8);
	end.writeUInt16LE(zip64 ? MAX_16 : count, 10);
	end.writeUInt32LE(zip64 ? MAX_32 : cdSize, 12);
	end.writeUInt32LE(zip64 ? MAX_32 : cdOffset, 16);
	end.writeUInt16LE(0, 20);
	parts.push(end);
	return Buffer.concat(parts);
}

/** The archive's bytes, chunk by chunk, as `entries` yields. */
export async function* zipChunks(entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>, modified: Date = new Date()): AsyncGenerator<Uint8Array> {
	const stamp = dosDateTime(modified);
	const records: CentralRecord[] = [];
	const names = new Set<string>();
	let offset = 0;
	for await (const entry of entries) {
		assertEntryName(entry.name);
		if (names.has(entry.name)) throw new Error("Duplicate zip entry name");
		names.add(entry.name);
		const name = Buffer.from(entry.name, "utf8");
		if (name.length > MAX_16) throw new Error("Zip entry name too long");
		const data = entry.data;
		if (data.byteLength >= MAX_32) throw new Error("Zip entry too large");
		const deflate = entry.compress !== false;
		const body = deflate ? deflateRawSync(data) : data;
		if (body.byteLength >= MAX_32) throw new Error("Zip entry too large");
		const record: CentralRecord = { name, method: deflate ? 8 : 0, crc: crc32(data) >>> 0, compressedSize: body.byteLength, size: data.byteLength, offset };
		const header = Buffer.alloc(30);
		header.writeUInt32LE(0x04034b50, 0);
		header.writeUInt16LE(20, 4);
		header.writeUInt16LE(UTF8_FLAG, 6);
		header.writeUInt16LE(record.method, 8);
		header.writeUInt16LE(stamp.time, 10);
		header.writeUInt16LE(stamp.date, 12);
		header.writeUInt32LE(record.crc, 14);
		header.writeUInt32LE(record.compressedSize, 18);
		header.writeUInt32LE(record.size, 22);
		header.writeUInt16LE(name.length, 26);
		header.writeUInt16LE(0, 28);
		yield Buffer.concat([header, name]);
		yield body;
		offset += header.length + name.length + body.byteLength;
		records.push(record);
	}
	const cdOffset = offset;
	let cdSize = 0;
	for (const record of records) {
		const chunk = centralRecord(record, stamp);
		cdSize += chunk.length;
		yield chunk;
	}
	yield endRecords(records.length, cdOffset, cdSize);
}

/** A web ReadableStream over `zipChunks` (pulls lazily; cancel stops it). */
export function zipStream(entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>, modified?: Date): ReadableStream<Uint8Array> {
	const chunks = zipChunks(entries, modified);
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const next = await chunks.next();
				if (next.done) controller.close();
				else controller.enqueue(next.value);
			} catch (error) {
				controller.error(error);
			}
		},
		async cancel() {
			await chunks.return(undefined);
		},
	});
}
