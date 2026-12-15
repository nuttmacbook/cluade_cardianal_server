import { test } from "node:test";
import assert from "node:assert/strict";
import { VM, MemoryDB } from "./helpers.js";
import { createNativeHolders } from "../src/node/native-holders.js";

/*
 * GET /native/holders: who holds the native coin · in memory, read only
 *   - first use walks the DB · later uses follow new blocks through blockundo
 *   - zero balances and the burn address are left out · largest first · supply / top10 / burned
 *   - a replaced chain (rebuildFrom) or blocks without blockundo → walks the DB again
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
const view = (holders) => holders.list().map(({ address, balance }) => [address, balance]);

test("lists holders largest first · leaves out the burn address · follows new blocks", () => {
  const vm = chain();
  const holders = createNativeHolders(vm);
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
});

test("the same answer as a fresh walk after every block · after rebuildFrom · without blockundo", () => {
  const vm = chain();
  const holders = createNativeHolders(vm);
  holders.list();
  for (const [to, amount] of [[BOB, 5], [CAROL, 9], [BOB, 1]]) {
    send(vm, to, amount);
    assert.deepEqual(view(holders), view(createNativeHolders(vm)));
  }
  vm.rebuildFrom(1);   // chain replaced → walks again
  assert.deepEqual(view(holders), [[ALICE, 995n], [BOB, 5n]]);

  const plain = chain({ recordBlocks: true });   // no blockundo
  const other = createNativeHolders(plain);
  other.list();
  send(plain, BOB, 10);
  assert.deepEqual(view(other), [[ALICE, 990n], [BOB, 10n]]);
});
