/**
 * Benchmark of the native holders list (src/node/native-holders.js) on a real LMDB
 *   node dev/bench-native-holders.js [holders=1000000]
 * seeds N addresses with native balances into a temporary LMDB folder, then measures:
 *   the first build (in the background) + the longest event-loop pause · a page near the top / middle / end · following one block of 300 transfers
 * measured (1,000,000 holders): build ≈ 28 s · longest pause ≈ 70 ms · page 1 ≈ 1 ms · page 40,000 ≈ 75 ms · one block ≈ 12 ms
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { VirtualMachine } from "../src/core/virtualmachine.js";
import { DB } from "../src/storage/db.js";
import { createNativeHolders } from "../src/node/native-holders.js";

const N = Number(process.argv[2] ?? 1_000_000);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-holders-"));
const db = new DB(dir);
const addr = (i) => `0x${i.toString(16).padStart(40, "0")}`;
let t = Date.now();
for (let i = 0; i < N; i += 50_000) {
  const writes = [];
  for (let j = i; j < Math.min(N, i + 50_000); j++) {
    writes.push({ type: "put", dbKey: `${addr(j + 1)}:native:received`, value: `${(j % 9973) * 1000 + 1}n` });
    if (j % 3 === 0) writes.push({ type: "put", dbKey: `${addr(j + 1)}:native:sended`, value: "1n" });
    if (j % 10 === 0) writes.push({ type: "put", dbKey: `${addr(j + 1)}:nonce`, value: 3 });
  }
  db.writeKeys(writes);
}
console.log(`seeded ${N} addresses in ${Date.now() - t} ms`);
const vm = new VirtualMachine(db, { recordBlocks: true, recordHistory: true, recordTransactions: true });
const holders = createNativeHolders(vm);
let maxStep = 0, last = performance.now(), ticks = 0;
const probe = setInterval(() => { const now = performance.now(); maxStep = Math.max(maxStep, now - last - 1); last = now; ticks++; }, 1);
t = Date.now();
await holders.ready();
clearInterval(probe);
console.log(`build: ${Date.now() - t} ms · longest pause of the event loop ≈ ${maxStep.toFixed(1)} ms · rss ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`);
for (const page of [1, 2000, 40000]) { const s = performance.now(); const r = holders.page({ page, limit: 25 }); console.log(`page ${page}: ${(performance.now() - s).toFixed(1)} ms · total ${r.total} · first ${r.items[0]?.balance}`); }
// a block that moves coins between 300 addresses
const block = vm.createBlock({ timestamp: Date.now(), feeRecipient: addr(1) });
for (let i = 0; i < 300; i++) block.transfer({ from: addr(9973 * (i + 1)), to: addr(i + 5), amount: "1n" });
block.commit();
let s = performance.now(); holders.onBlock(); console.log(`follow one block (300 transfers): ${(performance.now() - s).toFixed(1)} ms`);
s = performance.now(); const p = holders.page({ page: 1 }); console.log(`page 1 after the block: ${(performance.now() - s).toFixed(1)} ms · total ${p.total}`);
db.close?.();
fs.rmSync(dir, { recursive: true, force: true });
