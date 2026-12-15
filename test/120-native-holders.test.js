import { test } from "node:test";
import assert from "node:assert/strict";
import { VM, MemoryDB } from "./helpers.js";
import { createNativeHolders } from "../src/node/native-holders.js";
import { isStateKey, isIndexKey } from "../src/core/virtualmachine.js";

/*
 * GET /native/holders: who holds the native coin · a sorted list kept in the DB outside blocks
 *   - built once in small steps (the node keeps running) · then follows new blocks through blockundo
 *   - zero balances and the burn address are left out · largest first · supply / top10 / burned
 *   - a replaced chain (rebuildFrom) or blocks without blockundo → builds again
 *   - the list's keys are an index: not state (not in the state root / snapshots) · block hashes do not change
 */
const T = Date.parse("2026-01-01T00:00:00Z");
const ALICE = "0x00000000000000000000000000000000000000a1";
const BOB = "0x00000000000000000000000000000000000000b0";
const CAROL = "0x00000000000000000000000000000000000000c0";
const BURN = `0x${"0".repeat(40)}`;

function chain(options = { recordBlocks: true, recordHistory: true, recordTransactions: true }) {
  const vm = new VM.VirtualMachine(new MemoryDB(), options);
  vm.db.load({ [`${ALICE}:native:received`]: "1000n", [`${BURN}:native:received`]: "7n", "zzz:other": 1 });
  return vm;
}
function send(vm, to, amount) {
  const block = vm.createBlock({ timestamp: T + ((vm.latestBlockNumber() ?? 0) + 1) * 1000 });
  assert.equal(block.transfer({ from: ALICE, to, amount: `${amount}n` }).status, "success");
  block.commit();
}
const view = (holders) => holders.page({ limit: 100 }).items.map(({ address, balance }) => [address, BigInt(balance.slice(0, -1))]);
const ready = async (vm) => { const holders = createNativeHolders(vm, { schedule: (fn) => fn(), batch: 2 }); await holders.ready(); return holders; };

test("lists holders largest first · leaves out the burn address · follows new blocks", async () => {
  const vm = chain();
  const holders = await ready(vm);
  assert.deepEqual(view(holders), [[ALICE, 1000n]]);
  send(vm, BOB, 100);
  send(vm, CAROL, 300);
  assert.deepEqual(view(holders), [[ALICE, 600n], [CAROL, 300n], [BOB, 100n]]);
  const page = holders.page({ page: 1, limit: 2 });
  assert.deepEqual(page.items, [{ address: ALICE, balance: "600n" }, { address: CAROL, balance: "300n" }]);
  assert.deepEqual([page.total, page.pages, page.supply, page.top10, page.burned], [3, 2, "1000n", "1000n", "7n"]);
  assert.deepEqual(holders.page({ page: 9, limit: 2 }).items, [{ address: BOB, balance: "100n" }]);   // past the last page → the last page
  send(vm, CAROL, 600);   // alice sends everything → no longer a holder
  assert.deepEqual(view(holders), [[CAROL, 900n], [BOB, 100n]]);
  assert.equal(holders.page().supply, "1000n");
});

test("the same answer as a fresh build after every block · after rebuildFrom · without blockundo", async () => {
  const vm = chain();
  const holders = await ready(vm);
  const hashes = [];
  for (const [to, amount] of [[BOB, 5], [CAROL, 9], [BOB, 1]]) {
    send(vm, to, amount);
    hashes.push(vm.getBlock(vm.latestBlockNumber()).hash);
    const now = view(holders);
    const keys = vm.db.listKeys("nholders:");
    vm.db.writeKeys(keys.map((dbKey) => ({ type: "del", dbKey })));
    assert.deepEqual(view(await ready(vm)), now);
  }
  // the list's keys are an index, never state · the same blocks without the list have the same hashes
  assert.ok(vm.db.listKeys("nholders:").every((dbKey) => isIndexKey(dbKey) && !isStateKey(dbKey)));
  const bare = chain();
  for (const [to, amount] of [[BOB, 5], [CAROL, 9], [BOB, 1]]) send(bare, to, amount);
  assert.deepEqual([1, 2, 3].map((n) => bare.getBlock(n).hash), hashes);

  vm.rebuildFrom(1);   // chain replaced (rebuildFrom also deletes the list) → builds again
  await holders.ready();
  assert.deepEqual(view(holders), [[ALICE, 995n], [BOB, 5n]]);

  const plain = chain({ recordBlocks: true });   // no blockundo
  const other = await ready(plain);
  send(plain, BOB, 10);
  await other.ready();
  assert.deepEqual(view(other), [[ALICE, 990n], [BOB, 10n]]);
});

test("while the list is being built: answers building (the node keeps going) · pages read from the DB in order", async () => {
  const vm = chain();
  for (let i = 1; i <= 30; i += 1) vm.db.load({ [`0x${String(i).padStart(40, "0")}:native:received`]: `${i}n` });
  const queue = [];
  const holders = createNativeHolders(vm, { schedule: (fn) => queue.push(fn), batch: 4, stepsPerTick: 1 });
  holders.start();
  assert.equal(holders.page().building, true);
  send(vm, BOB, 50);   // a block sealed in the middle of the build
  while (queue.length) queue.shift()();
  const first = holders.page({ page: 1, limit: 3 });
  assert.equal(first.building, undefined);
  assert.deepEqual([first.total, first.pages], [32, 11]);
  assert.deepEqual(first.items.map((h) => h.balance), ["950n", "50n", "30n"]);
  assert.deepEqual(holders.page({ page: 11, limit: 3 }).items.map((h) => h.balance), ["2n", "1n"]);
  assert.equal(first.supply, `${950 + 50 + (30 * 31) / 2}n`);
});
