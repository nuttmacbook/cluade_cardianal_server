import { test } from "node:test";
import assert from "node:assert/strict";
import { VM, MemoryDB } from "./helpers.js";

/* receipt.transfers: every native coin move in the order it happened (value attached to the tx / calls + transferNative)
   used by the explorer's Token movements · not part of any hash */

const T = 1_700_000_000_000;
const user = (name) => ({ sender: name, origin: name });

// router forwards the attached value to the vault, the vault pays some back with transferNative, emitting events between moves
const VAULT = `
function program() {
  function take(params) {
    emit("Before", { n: 1n })
    transferNative(params.context.origin, 30n)
    emit("After", { n: 2n })
    return true
  }
  function fail(params) {
    transferNative(params.context.origin, 10n)
    throw new Error("no")
  }
  return { take, fail }
}`;
const ROUTER = `
function program() {
  function go(params) {
    emit("Start", {})
    runProgram("vault", "take", {}, { value: 70n })
    try { runProgram("vault", "fail", {}) } catch (e) {}   // its transfer is rolled back → not in the list
    return true
  }
  return { go }
}`;

function setup() {
  const vm = new VM.VirtualMachine(new MemoryDB());
  vm.commit([{ type: "put", dbKey: "alice:native:received", value: "1000n" }]);
  for (const [id, code] of [["vault", VAULT], ["router", ROUTER]]) {
    const d = vm.deploy({ programUuid: id, code, context: user("alice") });
    assert.equal(d.status, "success", JSON.stringify(d.error));
    vm.commit(d.writes);
    vm.commit(vm.init({ programUuid: id }).writes);
  }
  vm.commit([{ type: "put", dbKey: "vault:native:received", value: "500n" }]);
  return vm;
}

test("receipt.transfers: native moves in order, placed between events, rolled-back branches left out", () => {
  const vm = setup();
  const request = { programUuid: "router", functionName: "go", context: user("alice"), value: 100 };
  const result = vm.call(request, { timestamp: T });
  assert.equal(result.status, "success", JSON.stringify(result.error));
  const receipt = vm.buildReceipt(request, result, { action: "call" });

  assert.deepEqual(receipt.events.map((e) => e.name), ["Start", "Before", "After"]);
  assert.deepEqual(receipt.transfers, [
    { index: 0, from: "alice", to: "router", amount: "100n", afterEvents: 0, call: -1 },   // value on the tx itself
    { index: 1, from: "router", to: "vault", amount: "70n", afterEvents: 1, call: 0 },     // value attached by router.go (after Start)
    { index: 2, from: "vault", to: "alice", amount: "30n", afterEvents: 2, call: 1 },      // vault.take's transferNative (after Before)
  ]);
});

test("receipt.transfers: a failed tx moves nothing · a plain transfer is one move", () => {
  const vm = setup();
  const bad = { programUuid: "vault", functionName: "fail", context: user("alice") };
  assert.deepEqual(vm.buildReceipt(bad, vm.call(bad, { timestamp: T }), { action: "call" }).transfers, []);
  const send = { from: "alice", to: "bob", amount: 5 };
  assert.deepEqual(vm.buildReceipt(send, vm.transfer(send, { timestamp: T }), { action: "transfer" }).transfers,
    [{ index: 0, from: "alice", to: "bob", amount: "5n", afterEvents: 0, call: -1 }]);
});
