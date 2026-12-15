/**
 * Native coin holders for the explorer: who holds the chain's coin and how much (GET /native/holders)
 *
 * The balances live in <address>:native:received / :sended / :consumed. Those keys start with the address, so no prefix
 * lists every holder. The node keeps its own list in the DB, sorted by balance, so a page is one range read at any size:
 *   nholders:meta                      { number, hash, count, supply }   the last block applied + totals
 *   nholders:hold:<address>            balance ("123n")                  what the list holds for that address now
 *   nholders:rank:<inverse>:<address>  balance ("123n")                  inverse = (10^78 − 1 − balance), 78 digits → ascending keys = largest first
 *
 * Built once (first start on a chain), in small steps so the node keeps producing blocks and answering while it runs:
 *   walks the DB one key head at a time (jumps over each head's other keys) and reads only <head>:native:* · gives the event loop back every ~10 ms
 *   measured with 1,000,000 holders on LMDB: build ≈ 30 s in the background · a page ≈ 1 ms (page 40,000 ≈ 70 ms) · one block of 300 transfers ≈ 12 ms
 * Then follows every new block: reads only the addresses whose native keys the block touched (blockundo)
 * The block it last applied has another hash (rollback / snapshot / rebuildFrom) or a block has no blockundo → builds again
 *
 * Kept outside blocks: these keys are an index (isIndexKey) → not state, not hashed, not in snapshots · rebuildFrom deletes them
 *
 *   const holders = createNativeHolders(vm); holders.start();   // builds if needed (in the background), then follows
 *   holders.onBlock()                                          // after each block (also done on every read)
 *   holders.page({ page: 1, limit: 25 })                       // → { items, total, page, limit, pages, supply, top10, burned, building? }
 */
import { BURN_ADDRESS, NATIVE_HOLDERS_HEAD, nativeKey, decodeDbKey } from "../core/virtualmachine.js";

const SEP = ":";
const END = "￿";
const NATIVE = "native";
const META = `${NATIVE_HOLDERS_HEAD}${SEP}meta`;
const HOLD = `${NATIVE_HOLDERS_HEAD}${SEP}hold${SEP}`;
const RANK = `${NATIVE_HOLDERS_HEAD}${SEP}rank${SEP}`;
const WIDTH = 78;                      // digits of 10^78 − 1 (> 2^256)
const TOP = 10n ** BigInt(WIDTH) - 1n;
const big = (value) => { try { return BigInt(String(value ?? 0).replace(/n$/, "")); } catch { return 0n; } };
const text = (value) => `${value}n`;
const rankKey = (address, balance) => `${RANK}${(TOP - balance).toString().padStart(WIDTH, "0")}${SEP}${address}`;

export function createNativeHolders(vm, { batch = 500, stepsPerTick = Infinity, budgetMs = 10, schedule = (fn) => setImmediate(fn) } = {}) {
  let building = null;   // { scanned, done: Promise } while a build runs

  const head = () => {
    const number = vm.latestBlockNumber() ?? 0;
    return { number, hash: number ? vm.getBlock(number)?.hash ?? null : null };
  };
  const meta = () => vm.read(META) ?? null;
  const write = (writes) => { if (writes.length) vm.db.writeKeys(writes); };

  /** writes that move address to its current balance (none if unchanged) · totals = { count, supply } updated in place */
  function update(address, totals, writes, known = new Map()) {
    if (address === BURN_ADDRESS) return;
    const before = known.has(address) ? known.get(address) : big(vm.read(`${HOLD}${address}`));
    const after = vm.nativeBalanceOf(address).balance;
    if (before === after) return;
    known.set(address, after);
    if (before > 0n) { writes.push({ type: "del", dbKey: rankKey(address, before) }); totals.count -= 1; totals.supply -= before; }
    if (after > 0n) {
      writes.push({ type: "put", dbKey: `${HOLD}${address}`, value: text(after) }, { type: "put", dbKey: rankKey(address, after), value: text(after) });
      totals.count += 1; totals.supply += after;
    } else if (before > 0n) writes.push({ type: "del", dbKey: `${HOLD}${address}` });
  }

  /** delete the old list then walk the DB, a few batches per tick · resolves when the list is ready */
  function build() {
    if (building) return building.done;
    const state = { scanned: 0 };
    const from = head();
    building = state;   // set before the first step: a synchronous schedule (tests) may finish the whole build inside it
    state.done = new Promise((resolve, reject) => {
      let clearing = true;
      let start = "";
      const totals = { count: 0, supply: 0n };
      const step = () => {
        try {
          const until = performance.now() + budgetMs;   // give the event loop back every ~budgetMs (blocks / RPC keep going)
          for (let i = 0; i < stepsPerTick && performance.now() < until; i += 1) {
            if (clearing) {
              const old = vm.listKeys(`${NATIVE_HOLDERS_HEAD}${SEP}`, { limit: batch });
              write(old.map((dbKey) => ({ type: "del", dbKey })));
              if (old.length < batch) clearing = false;
              continue;
            }
            const keys = vm.listKeys("", { start, limit: batch });
            if (!keys.length) {
              write([{ type: "put", dbKey: META, value: { number: from.number, hash: from.hash, count: totals.count, supply: text(totals.supply) } }]);
              building = null;
              follow();   // blocks sealed while building
              return resolve();
            }
            const writes = [];
            let last = null;
            for (const dbKey of keys) {
              const first = dbKey.split(SEP, 1)[0];
              if (first === last) continue;
              last = first;
              if (first === NATIVE_HOLDERS_HEAD) continue;
              state.scanned += 1;
              const balance = first === BURN_ADDRESS ? 0n : vm.nativeBalanceOf(first).balance;
              if (balance > 0n) {
                writes.push({ type: "put", dbKey: `${HOLD}${first}`, value: text(balance) }, { type: "put", dbKey: rankKey(first, balance), value: text(balance) });
                totals.count += 1; totals.supply += balance;
              }
            }
            write(writes);
            start = `${last}${SEP}${END}`;   // jump over the rest of the last head's keys (program storage, history, blocks …)
          }
          schedule(step);
        } catch (error) { building = null; reject(error); }
      };
      schedule(step);
    });
    return state.done;
  }

  /** apply the blocks after the one in meta · false = the list cannot follow (no list yet, replaced chain, no blockundo) */
  function follow() {
    if (building) return true;
    const saved = meta();
    if (!saved) return false;
    const now = head();
    if (now.number === saved.number && now.hash === saved.hash) return true;
    if (now.number < saved.number || (saved.number && vm.getBlock(saved.number)?.hash !== saved.hash)) return false;
    const touched = new Set();
    for (let number = saved.number + 1; number <= now.number; number += 1) {
      const keys = vm.getBlockUndo(number);
      if (!Array.isArray(keys)) return false;
      for (const dbKey of keys) {
        const decoded = decodeDbKey(dbKey);
        if (decoded.kind === NATIVE) touched.add(decoded.address);
      }
    }
    const totals = { count: saved.count, supply: big(saved.supply) };
    const writes = [];
    const known = new Map();
    for (const address of touched) update(address, totals, writes, known);
    writes.push({ type: "put", dbKey: META, value: { number: now.number, hash: now.hash, count: totals.count, supply: text(totals.supply) } });
    write(writes);
    return true;
  }

  /** follow, or start a build when the list cannot follow */
  function sync() {
    if (!follow()) build().catch((error) => console.error("native holders: build failed:", error.message));
  }

  const ranked = (options) => vm.listEntries(RANK, options).map(({ dbKey, value }) => ({ address: dbKey.slice(dbKey.lastIndexOf(SEP) + 1), balance: String(value) }));

  return {
    start: sync,
    onBlock: sync,
    /** resolves once the list is ready (tests / scripts) */
    ready: () => { sync(); return building?.done ?? Promise.resolve(); },
    /** one page, largest first · read straight from the sorted keys (offset inside the DB) */
    page({ page = 1, limit = 25 } = {}) {
      sync();
      const burned = text(big(vm.read(nativeKey(BURN_ADDRESS, "received"))));
      const size = Math.min(100, Math.max(1, Number(limit) || 25));
      if (building) return { building: true, scanned: building.scanned, items: [], total: 0, page: 1, limit: size, pages: 1, supply: "0n", top10: "0n", burned };
      const { count, supply } = meta();
      const pages = Math.max(1, Math.ceil(count / size));
      const current = Math.min(pages, Math.max(1, Number(page) || 1));
      const top10 = ranked({ limit: 10 }).reduce((sum, item) => sum + big(item.balance), 0n);
      return { items: ranked({ offset: (current - 1) * size, limit: size }), total: count, page: current, limit: size, pages, supply, top10: text(top10), burned };
    },
  };
}
