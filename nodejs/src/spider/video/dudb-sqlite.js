/**
 * 本地DB用的纯 JS SQLite 只读解析器
 *
 * 从 Lmentor 包的「📁 本地DB」实现移植，按本项目风格重写。
 * 不执行 SQL、不依赖 better-sqlite3 / sql.js，直接解析 SQLite 3 文件格式：
 *   - 从 sqlite_master（page 1）读表结构；
 *   - 解析 B-tree / record / overflow page；
 *   - 把每行还原成普通对象供站源层使用。
 *
 * 限制：只读；不支持加密数据库；WAL 中尚未 checkpoint 的内容可能读不到。
 */

import fs from 'node:fs';

const HEADER_SIZE = 100;
const SQLITE_MAGIC = 'SQLite format 3\0';
const BTREE_INTERIOR_INDEX = 2;
const BTREE_LEAF_INDEX = 10;
const BTREE_INTERIOR_TABLE = 5;
const BTREE_LEAF_TABLE = 13;

const CONSTRAINT_WORDS = new Set(['PRIMARY', 'UNIQUE', 'CHECK', 'FOREIGN', 'CONSTRAINT']);

class SqliteFormatError extends Error {
    constructor(message) {
        super(message);
        this.name = 'SqliteFormatError';
    }
}

function readVarint(buf, offset) {
    const first = buf[offset];
    if (first === undefined) throw new SqliteFormatError(`varint underflow at offset ${offset}`);
    if (!(first & 0x80)) return {value: first, length: 1};
    let value = first & 0x7f;
    for (let i = 1; i < 8; i += 1) {
        const byte = buf[offset + i];
        if (byte === undefined) throw new SqliteFormatError(`varint underflow at offset ${offset + i}`);
        value = value * 128 + (byte & 0x7f);
        if (!(byte & 0x80)) {
            if (value > Number.MAX_SAFE_INTEGER) throw new SqliteFormatError('varint exceeds MAX_SAFE_INTEGER');
            return {value, length: i + 1};
        }
    }
    const tail = buf[offset + 8];
    if (tail === undefined) throw new SqliteFormatError(`varint underflow at offset ${offset + 8}`);
    value = value * 256 + tail;
    if (value > Number.MAX_SAFE_INTEGER) throw new SqliteFormatError('varint exceeds MAX_SAFE_INTEGER');
    return {value, length: 9};
}

function serialLength(serial) {
    if (serial === 0) return 0;
    if (serial <= 4) return serial;
    if (serial === 5) return 6;
    if (serial === 6 || serial === 7) return 8;
    if (serial === 8 || serial === 9) return 0;
    if (serial === 10 || serial === 11) throw new SqliteFormatError(`reserved serial type ${serial}`);
    return serial % 2 === 0 ? (serial - 12) / 2 : (serial - 13) / 2;
}

/** 去掉 CREATE TABLE 里的注释，但保留引号 / 方括号里的原文 */
function stripSqlComments(sql) {
    let out = '';
    let quote = null;
    for (let i = 0; i < sql.length; i += 1) {
        const ch = sql[i];
        if (quote) {
            out += ch;
            if (quote === '[' && ch === ']') quote = null;
            else if (ch === quote) {
                if (sql[i + 1] === quote) out += sql[++i];
                else quote = null;
            }
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') {
            quote = ch;
            out += ch;
            continue;
        }
        if (ch === '[') {
            quote = '[';
            out += ch;
            continue;
        }
        if (ch === '-' && sql[i + 1] === '-') {
            while (i < sql.length && sql[i] !== '\n') i += 1;
            if (i < sql.length) out += sql[i];
            continue;
        }
        if (ch === '/' && sql[i + 1] === '*') {
            i += 2;
            while (i < sql.length - 1 && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
            i += 1;
            continue;
        }
        out += ch;
    }
    return out;
}

/** 从 CREATE TABLE (...) 中解出列名与是否 INTEGER PRIMARY KEY */
function parseColumns(rawSql) {
    const sql = stripSqlComments(String(rawSql || ''));
    const open = sql.indexOf('(');
    if (open < 0) return [];
    let depth = 1;
    let close = -1;
    let quote = null;
    for (let i = open + 1; i < sql.length; i += 1) {
        const ch = sql[i];
        if (quote) {
            if (quote === '[' && ch === ']') quote = null;
            else if (ch === quote) {
                if (sql[i + 1] === quote) i += 1;
                else quote = null;
            }
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
        if (ch === '[') { quote = '['; continue; }
        if (ch === '(') depth += 1;
        else if (ch === ')' && --depth === 0) { close = i; break; }
    }
    if (close < 0) return [];

    const body = sql.slice(open + 1, close);
    const parts = [];
    let buf = '';
    depth = 0;
    quote = null;
    for (let i = 0; i < body.length; i += 1) {
        const ch = body[i];
        if (quote) {
            buf += ch;
            if (quote === '[' && ch === ']') quote = null;
            else if (ch === quote) {
                if (body[i + 1] === quote) buf += body[++i];
                else quote = null;
            }
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') { quote = ch; buf += ch; continue; }
        if (ch === '[') { quote = '['; buf += ch; continue; }
        if (ch === '(') { depth += 1; buf += ch; continue; }
        if (ch === ')') { depth -= 1; buf += ch; continue; }
        if (ch === ',' && depth === 0) {
            if (buf.trim()) parts.push(buf.trim());
            buf = '';
            continue;
        }
        buf += ch;
    }
    if (buf.trim()) parts.push(buf.trim());

    const columns = [];
    for (const part of parts) {
        let i = 0;
        while (i < part.length && /\s/.test(part[i])) i += 1;
        if (i >= part.length) continue;
        let name;
        if (part[i] === '"' || part[i] === '`') {
            const end = part.indexOf(part[i], i + 1);
            if (end < 0) continue;
            name = part.slice(i + 1, end);
            i = end + 1;
        } else if (part[i] === '[') {
            const end = part.indexOf(']', i + 1);
            if (end < 0) continue;
            name = part.slice(i + 1, end);
            i = end + 1;
        } else {
            const m = part.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
            if (!m) continue;
            name = m[0];
            i += name.length;
        }
        if (CONSTRAINT_WORDS.has(name.toUpperCase())) continue;
        const rest = part.slice(i).trim();
        const type = (rest.match(/^[A-Za-z_][A-Za-z0-9_]*/) || [''])[0].toUpperCase();
        const isIntegerPrimaryKey = type === 'INTEGER' && /\bPRIMARY\s+KEY\b/i.test(rest);
        columns.push({name, type, isIntegerPrimaryKey});
    }
    return columns;
}

class SQLiteFile {
    constructor(buffer) {
        const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
        if (buf.length < HEADER_SIZE) throw new SqliteFormatError('file too short');
        if (buf.slice(0, 16).toString('utf8') !== SQLITE_MAGIC) throw new SqliteFormatError('not a SQLite 3 file');
        let pageSize = buf.readUInt16BE(16);
        if (pageSize === 1) pageSize = 65536;
        if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1))) {
            throw new SqliteFormatError(`invalid page size ${pageSize}`);
        }
        const reserved = buf[20];
        // header 里的 pageCount 可能虚高（DB 被截断/预分配未写满）。以实际文件长度为准，
        // 否则 B-tree 内页的 child 指针指向文件尾空洞时会读到空 buffer 并崩溃。
        const headerPageCount = buf.readUInt32BE(28);
        const actualPageCount = Math.floor(buf.length / pageSize);
        const pageCount = Math.min(headerPageCount || actualPageCount, actualPageCount);
        const textEncoding = buf.readUInt32BE(56);
        if (textEncoding < 1 || textEncoding > 3) throw new SqliteFormatError(`unknown text encoding ${textEncoding}`);
        this.buffer = buf;
        this.pageSize = pageSize;
        this.pageCount = pageCount;
        this.textEncoding = textEncoding;
        this.reservedPerPage = reserved;
        this.usablePageSize = pageSize - reserved;
    }

    static fromPath(file) {
        return new SQLiteFile(fs.readFileSync(file));
    }

    readPage(page) {
        if (page < 1 || page > this.pageCount) {
            throw new SqliteFormatError(`page ${page} out of range (1..${this.pageCount})`);
        }
        const offset = (page - 1) * this.pageSize;
        const slice = this.buffer.slice(offset, offset + this.pageSize);
        if (slice.length < HEADER_SIZE) {
            throw new SqliteFormatError(`page ${page} is truncated (${slice.length} bytes)`);
        }
        return slice;
    }

    decodeText(buf, offset, length) {
        if (this.textEncoding === 1) return buf.slice(offset, offset + length).toString('utf8');
        if (this.textEncoding === 2) return buf.slice(offset, offset + length).toString('utf16le');
        const out = Buffer.allocUnsafe(length);
        for (let i = 0; i + 1 < length; i += 2) {
            out[i] = buf[offset + i + 1];
            out[i + 1] = buf[offset + i];
        }
        return out.toString('utf16le');
    }

    decodeValue(buf, offset, serial) {
        if (serial === 0) return null;
        if (serial === 8) return 0;
        if (serial === 9) return 1;
        if (serial === 1) return buf.readInt8(offset);
        if (serial === 2) return buf.readInt16BE(offset);
        if (serial === 3) return (buf.readInt8(offset) << 16) | (buf[offset + 1] << 8) | buf[offset + 2];
        if (serial === 4) return buf.readInt32BE(offset);
        if (serial === 5) return buf.readInt16BE(offset) * 4294967296 + buf.readUInt32BE(offset + 2);
        if (serial === 6) {
            const v = buf.readBigInt64BE(offset);
            if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < BigInt(Number.MIN_SAFE_INTEGER)) {
                throw new SqliteFormatError('int64 exceeds MAX_SAFE_INTEGER');
            }
            return Number(v);
        }
        if (serial === 7) return buf.readDoubleBE(offset);
        if (serial >= 12) {
            const len = serialLength(serial);
            return serial % 2 === 0 ? buf.slice(offset, offset + len) : this.decodeText(buf, offset, len);
        }
        throw new SqliteFormatError(`unhandled serial type ${serial}`);
    }

    decodeRecord(payload) {
        const header = readVarint(payload, 0);
        const serials = [];
        let offset = header.length;
        while (offset < header.value) {
            const v = readVarint(payload, offset);
            serials.push(v.value);
            offset += v.length;
        }
        const values = [];
        for (const serial of serials) {
            const len = serialLength(serial);
            values.push(this.decodeValue(payload, offset, serial));
            offset += len;
        }
        return values;
    }

    readOverflowChain(firstPage, remaining) {
        const chunks = [];
        let page = firstPage;
        let left = remaining;
        const usable = this.usablePageSize - 4;
        while (page !== 0 && left > 0) {
            const buf = this.readPage(page);
            const next = buf.readUInt32BE(0);
            const take = Math.min(usable, left);
            chunks.push(buf.slice(4, 4 + take));
            left -= take;
            page = next;
        }
        if (left > 0) throw new SqliteFormatError(`overflow chain truncated, ${left} bytes missing`);
        return Buffer.concat(chunks);
    }

    readBTreePageHeader(page, isPageOne) {
        const base = isPageOne ? HEADER_SIZE : 0;
        const type = page[base];
        if (type !== BTREE_LEAF_TABLE && type !== BTREE_INTERIOR_TABLE
            && type !== BTREE_LEAF_INDEX && type !== BTREE_INTERIOR_INDEX) {
            const hex = Number.isFinite(type) ? `0x${type.toString(16)}` : String(type);
            throw new SqliteFormatError(`unknown B-tree page type ${hex} at offset ${base}`);
        }
        const cellCount = page.readUInt16BE(base + 3);
        let cellContentStart = page.readUInt16BE(base + 5);
        if (cellContentStart === 0) cellContentStart = 65536;
        const interior = type === BTREE_INTERIOR_TABLE || type === BTREE_INTERIOR_INDEX;
        const headerSize = interior ? 12 : 8;
        const rightPointer = interior ? page.readUInt32BE(base + 8) : 0;
        return {type, cellCount, cellContentStart, rightPointer, headerSize, cellPointerOffset: base + headerSize};
    }

    readTableLeafCell(page, cellOffset) {
        const usable = this.usablePageSize;
        const maxLocal = usable - 35;
        const minLocal = Math.floor((usable - 12) * 32 / 255) - 23;
        const payloadSizeVar = readVarint(page, cellOffset);
        const rowidVar = readVarint(page, cellOffset + payloadSizeVar.length);
        const payloadOffset = cellOffset + payloadSizeVar.length + rowidVar.length;
        const payloadSize = payloadSizeVar.value;
        if (payloadSize <= maxLocal) {
            return {rowid: rowidVar.value, payload: page.slice(payloadOffset, payloadOffset + payloadSize)};
        }
        let local = minLocal + (payloadSize - minLocal) % (usable - 4);
        if (local > maxLocal) local = minLocal;
        const head = page.slice(payloadOffset, payloadOffset + local);
        const overflowPage = page.readUInt32BE(payloadOffset + local);
        const tail = this.readOverflowChain(overflowPage, payloadSize - local);
        return {rowid: rowidVar.value, payload: Buffer.concat([head, tail])};
    }

    walkTable(rootPage, columnCount, onRow) {
        const stack = [rootPage];
        let stopped = false;
        while (stack.length && !stopped) {
            const pageNo = stack.pop();
            // 被截断的 DB 里，内页 child 指针可能指向文件尾之外的空洞页。
            // 跳过这些页，保留文件内仍完整的数据，避免整库读取崩溃。
            if (pageNo < 1 || pageNo > this.pageCount) continue;
            let page;
            try {
                page = this.readPage(pageNo);
                if (page.length < HEADER_SIZE) continue;
            } catch (_) {
                continue;
            }
            const header = this.readBTreePageHeader(page, pageNo === 1);
            if (header.type === BTREE_LEAF_TABLE) {
                for (let i = 0; i < header.cellCount; i += 1) {
                    const cellOffset = page.readUInt16BE(header.cellPointerOffset + i * 2);
                    const cell = this.readTableLeafCell(page, cellOffset);
                    const values = this.decodeRecord(cell.payload);
                    if (onRow({rowid: cell.rowid, values}, columnCount) === false) {
                        stopped = true;
                        break;
                    }
                }
                continue;
            }
            if (header.type === BTREE_INTERIOR_TABLE) {
                const children = [];
                for (let i = 0; i < header.cellCount; i += 1) {
                    const cellOffset = page.readUInt16BE(header.cellPointerOffset + i * 2);
                    children.push(page.readUInt32BE(cellOffset));
                }
                children.push(header.rightPointer);
                for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]);
                continue;
            }
            throw new SqliteFormatError(`walkTable hit non-table page type 0x${header.type} at page ${pageNo}`);
        }
    }
}

export class SQLiteReader {
    constructor(buffer) {
        this.file = new SQLiteFile(buffer);
        this.schemaCache = null;
    }

    static fromPath(file) {
        return new SQLiteReader(fs.readFileSync(file));
    }

    ensureSchema() {
        if (this.schemaCache) return this.schemaCache;
        const tables = new Map();
        this.file.walkTable(1, 5, ({values}) => {
            const [kind, name, , rootpage, sql] = values;
            if (kind === 'table' && name && rootpage) {
                tables.set(String(name), {
                    name: String(name),
                    rootpage: Number(rootpage),
                    sql: String(sql || ''),
                    columns: parseColumns(String(sql || '')),
                });
            }
        });
        this.schemaCache = {tables};
        return this.schemaCache;
    }

    listTables() {
        return [...this.ensureSchema().tables.keys()].filter(name => !name.startsWith('sqlite_'));
    }

    tableInfo(table) {
        return this.ensureSchema().tables.get(String(table)) || null;
    }

    tableColumns(table) {
        const info = this.tableInfo(table);
        return info ? info.columns.map(c => c.name) : [];
    }

    iterateRows(table, onRow) {
        const info = this.tableInfo(table);
        if (!info) throw new Error(`unknown table: ${table}`);
        this.file.walkTable(info.rootpage, info.columns.length, ({rowid, values}) => {
            const row = {rowid};
            for (let i = 0; i < info.columns.length; i += 1) {
                const col = info.columns[i];
                row[col.name] = col.isIntegerPrimaryKey ? rowid : (i < values.length ? values[i] : null);
            }
            return onRow(row);
        });
    }

    countRows(table, predicate = null) {
        let n = 0;
        this.iterateRows(table, row => {
            if (!predicate || predicate(row)) n += 1;
        });
        return n;
    }

    findRows(table, predicate, limit = Infinity) {
        const rows = [];
        this.iterateRows(table, row => {
            if (predicate(row)) {
                rows.push(row);
                if (rows.length >= limit) return false;
            }
        });
        return rows;
    }

    findOne(table, predicate) {
        return this.findRows(table, predicate, 1)[0] || null;
    }

    distinctValues(table, column) {
        const set = new Set();
        this.iterateRows(table, row => {
            if (row[column] != null) set.add(String(row[column]));
        });
        return [...set];
    }

    close() {
        this.file = null;
        this.schemaCache = null;
    }
}

export {SqliteFormatError, parseColumns};
