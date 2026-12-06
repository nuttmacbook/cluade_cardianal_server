/* explorerscan/core/start.js [system · no need to edit]
   Startup: render the first page, listen for hash changes, poll chain status every EXPLORER.pollMs and refresh live pages in place · always loaded last */

addEventListener("keydown", (e) => { if (e.key === "Escape") sideClose(); });
sidePrograms();

addEventListener("hashchange", () => render());
render();
// pages that follow the chain by themselves: redrawn in place when a new block arrives (at most every `every` ms)
//   tx / block / deploy pages don't change once open · on an address only the list tabs follow (Interact / Storage / forms stay as typed)
const LIVE = {
  "": { every: 0, page: home, when: () => pageOf("blocks") === 1 },   // overview: only while it shows the newest blocks
  programs: { every: 3000, page: programs },
  gas: { every: 3000, page: gasPage },
  system: { every: 10_000, page: systemPage },
  address: { every: 5000, page: (draw) => address(location.hash.split("/")[1], draw),
    when: () => ["in", "out", "event", "holders", "tokens", "nfts", "rejected"].includes(document.querySelector("button.tab.on[data-tab]")?.dataset.tab ?? "in") },
};
const live = { latest: null, busy: false, last: 0 };
async function liveRefresh() {
  const kind = location.hash.slice(1).split("/")[0];
  const rule = LIVE[kind];
  if (!rule || live.busy || Date.now() - live.last < rule.every || (rule.when && !rule.when()) || !pageIsQuiet()) return;
  live.busy = true;
  live.last = Date.now();
  const seq = renderSeq, hash = location.hash;
  try {
    await rule.page((html) => { if (seq === renderSeq && hash === location.hash && pageIsQuiet()) patchView(html); });
  } catch { /* next block tries again */ } finally { live.busy = false; }
}

setInterval(async () => {
  const info = await api("/genesis").catch(() => null);
  if (!info) return;
  document.getElementById("tick").textContent = `block ${info.latest ?? 0} · ${info.pending} pending`;
  document.getElementById("side-latest").textContent = `#${info.latest ?? 0}`;
  if (++sideInfo.polls % 10 === 0) sidePrograms();
  document.getElementById("wbtn").textContent = wallet ? cut(wallet) : "Connect wallet";
  if (info.latest !== live.latest) { live.latest = info.latest; liveRefresh(); }   // something new on the chain → follow it
}, EXPLORER.pollMs);   // blocks every 1 s: poll every 2 s by default (each open tab hits /genesis + the open page when it changed)
