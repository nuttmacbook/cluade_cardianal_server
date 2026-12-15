/**
 * Native coin holders for the explorer: who holds the chain's coin and how much (GET /native/holders)
 *
 * The balances live in <address>:native:received / :sended / :consumed. Those keys start with the address,
 * so there is no prefix that lists every holder. This keeps its own list in memory instead:
 *   - first use: walks the DB once, jumping from one key head to the next (reads only <head>:native:*)
 *   - every later use: reads only the addresses whose native keys the new blocks touched (blockundo)
 *   - a rollback / rebuilt chain (the block it last saw has a different hash) or a block without blockundo → walks the DB again
 * Read only: nothing is written to the DB, so blocks / hashes / consensus are untouched.
 *
 *   const holders = createNativeHolders(vm);
 *   holders.page({ page: 1, limit: 25 })   → { items: [{ address, balance }], total, page, limit, pages, supply, top10, burned }
 */
import { BURN_ADDRESS, nativeKey, decodeDbKey } from "../core/virtualmachine.js";

const SEP = ":";
const END = "￿";
const NATIVE = "native";

export function createNativeHolders(vm) {
  let balances = null;   // address → balance (BigInt > 0n) · null = not built yet
  let seen = null;       // { number, hash } of the last block applied
  let sorted = null;     // cached list, largest first · null = changed since last sort

  const balanceOf = (address) => vm.nativeBalanceOf(address).balance;
  const set = (address, balance) => {
    if (address === BURN_ADDRESS) return;
    if (balance > 0n) balances.set(address, balance);
    else balances.delete(address);
  };
  const head = () => {
    const number = vm.latestBlockNumber();
    return { number: number ?? 0, hash: number ? vm.getBlock(number)?.hash ?? null : null };
  };

  /** walk the DB: one lookup per key head (+ its native keys) instead of reading every key */
  function rebuild() {
    balances = new Map();
    sorted = null;
    seen = head();
    let start = "";
    for (;;) {
      const [key] = vm.listKeys("", { start, limit: 1 });
      if (key === undefined) break;
      const first = key.split(SEP, 1)[0];
      const native = `${first}${SEP}${NATIVE}${SEP}`;
      if (key < native && vm.listKeys(native, { limit: 1 }).length) set(first, balanceOf(first));
      else if (key.startsWith(native)) set(first, balanceOf(first));
      start = `${first}${SEP}${END}`;   // next head
    }
  }

  /** bring the list up to the latest block · false = could not follow (caller rebuilds) */
  function follow() {
    const now = head();
    if (now.number === seen.number && now.hash === seen.hash) return true;
    if (now.number < seen.number) return false;
    if (seen.number && vm.getBlock(seen.number)?.hash !== seen.hash) return false;   // the block we saw was replaced
    const touched = new Set();
    for (let number = seen.number + 1; number <= now.number; number += 1) {
      const keys = vm.getBlockUndo(number);
      if (!Array.isArray(keys)) return false;   // no blockundo (history off / pruned) → walk again
      for (const dbKey of keys) {
        const decoded = decodeDbKey(dbKey);
        if (decoded.kind === NATIVE) touched.add(decoded.address);
      }
    }
    for (const address of touched) set(address, balanceOf(address));
    if (touched.size) sorted = null;
    seen = now;
    return true;
  }

  function list() {
    if (!balances || !follow()) rebuild();
    sorted ??= [...balances].map(([address, balance]) => ({ address, balance }))
      .sort((a, b) => (b.balance > a.balance ? 1 : b.balance < a.balance ? -1 : a.address.localeCompare(b.address)));
    return sorted;
  }

  return {
    list,
    /** one page, largest first · supply = sum of all holders' balances · top10 = what the 10 largest hold · burned = sent to the burn address */
    page({ page = 1, limit = 25 } = {}) {
      const all = list();
      const size = Math.min(100, Math.max(1, Number(limit) || 25));
      const pages = Math.max(1, Math.ceil(all.length / size));
      const current = Math.min(pages, Math.max(1, Number(page) || 1));
      const sum = (items) => items.reduce((total, item) => total + item.balance, 0n);
      const burned = vm.read(nativeKey(BURN_ADDRESS, "received")) ?? "0n";
      return {
        items: all.slice((current - 1) * size, current * size).map(({ address, balance }) => ({ address, balance: `${balance}n` })),
        total: all.length, page: current, limit: size, pages,
        supply: `${sum(all)}n`, top10: `${sum(all.slice(0, 10))}n`, burned: String(burned).endsWith("n") ? String(burned) : `${burned}n`,
      };
    },
  };
}
