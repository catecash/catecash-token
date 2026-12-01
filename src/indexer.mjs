import { readFile, writeFile, rename } from 'node:fs/promises';
import { recordFromOutput, p2pkhSigner, encodeRecord } from './carrier.mjs';
import { replay } from './chain-reducer.mjs';

export class Rpc {
  constructor(url, authFile) {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
      throw Error('RPC URL must be HTTP(S) without embedded credentials');
    this.url = url; this.authFile = authFile;
  }
  async call(method, params = []) {
    const auth = this.authFile ? (await readFile(this.authFile, 'utf8')).trim() : null;
    const response = await fetch(this.url, { method: 'POST', headers: {
      'content-type': 'application/json', ...(auth ? { authorization: `Basic ${Buffer.from(auth).toString('base64')}` } : {})
    }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error(`RPC HTTP ${response.status}`);
    const body = await response.json();
    if (body.error) throw Error(`RPC ${method}: ${JSON.stringify(body.error)}`);
    return body.result;
  }
}
export function extract(block) {
  const records = [];
  for (const [txIndex, tx] of (block.tx ?? []).entries()) {
    const candidates = (tx.vout ?? []).map((out, outputIndex) => ({
      record: out.valueZat === 0 ? recordFromOutput(out.scriptPubKey?.hex) : null, outputIndex
    })).filter(x => x.record);
    if (candidates.length !== 1) continue;
    const sender = p2pkhSigner(tx.vin?.[0]);
    if (!sender) continue;
    const { record, outputIndex } = candidates[0];
    records.push({ txid: tx.txid, txIndex, outputIndex,
      sender, hex: encodeRecord(record).toString('hex') });
  }
  return records;
}
export async function sync(rpc, path, genesis, startHeight = 1) {
  if (!/^[0-9a-f]{64}$/.test(genesis)) throw Error('invalid genesis');
  if (!Number.isSafeInteger(startHeight) || startHeight < 1) throw Error('invalid start height');
  if (await rpc.call('getblockhash', [0]) !== genesis) throw Error('wrong Catecash chain');
  let db;
  try { db = JSON.parse(await readFile(path, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    db = { genesis, startHeight, blocks: [] };
  }
  if (db.genesis !== genesis || db.startHeight !== startHeight || !Array.isArray(db.blocks))
    throw Error('index database chain or start height mismatch');
  const tip = await rpc.call('getblockcount');
  while (db.blocks.length) {
    const last = db.blocks.at(-1);
    if (last.height <= tip && await rpc.call('getblockhash', [last.height]) === last.hash) break;
    db.blocks.pop();
  }
  for (let height = startHeight + db.blocks.length; height <= tip; height++) {
    const hash = await rpc.call('getblockhash', [height]);
    const block = await rpc.call('getblock', [hash, 3]);
    if (block.hash !== hash || block.height !== height) throw Error('RPC returned wrong block');
    const expectedParent = db.blocks.at(-1)?.hash ?? (height === 1 ? genesis : null);
    if (expectedParent && block.previousblockhash !== expectedParent) throw Error('chain moved during scan; retry');
    db.blocks.push({ height, hash, records: extract(block) });
    // Atomic checkpoint after each block; a crash never leaves a partial JSON file.
    await writeFile(`${path}.tmp`, JSON.stringify(db));
    await rename(`${path}.tmp`, path);
  }
  const state = replay(db.blocks);
  const result = { genesis, scannedHeight: db.blocks.at(-1)?.height ?? startHeight - 1,
    scannedHash: db.blocks.at(-1)?.hash ?? genesis,
    tip, state };
  await writeFile(`${path}.state.tmp`, JSON.stringify(result));
  await rename(`${path}.state.tmp`, `${path}.state`);
  return result;
}
