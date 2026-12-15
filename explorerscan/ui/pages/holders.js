/* explorerscan/ui/pages/holders.js [editable · look]
   Native holders (#holders): who holds the native coin and how much · balance = received − sended − consumed · burn address shown apart */
async function holdersPage(draw = el) {
  chainParams ??= await api("/evm").catch(() => null);
  const symbol = esc(chainParams?.nativeCurrency?.symbol ?? "BWSC");
  const res = await paged("/native/holders", "nh", 25);
  if (res.building) {   // first start on a chain: the node is still building the list in the background → look again in a few seconds
    setTimeout(() => { if (location.hash === "#holders") render(true); }, 3000);
    return draw(panel(`Native holders · ${symbol}`, `<div class="empty">Building the holder list… ${num(res.scanned)} addresses checked so far. This page refreshes by itself.</div>`));
  }
  const supply = toBig(res.supply);
  const sh = document.getElementById("side-holders"); if (sh) sh.textContent = num(res.total);
  const short = (v) => { const [w, f = ""] = coin(v).split("."); return f && w.replace(/,/g, "") !== "0" ? `${w}.${f.slice(0, 2)}` : coin(v); };   // stat tiles: 2 decimals once ≥ 1
  const pct = (v) => (supply > 0n ? Number((toBig(v) * 1_000_000n) / supply) / 10_000 : 0);
  const rows = res.items.map((h, i) => {
    const share = pct(h.balance);
    return `<tr><td class="dim">${num((res.page - 1) * res.limit + i + 1)}</td><td>${addr(h.address)}</td>
      <td class="mono" style="text-align:right">${coin(h.balance)} <span class="dim">${symbol}</span></td>
      <td class="mono"><span class="share" style="width:${Math.max(2, Math.min(120, share * 1.2))}px"></span>${share.toFixed(4)}%</td></tr>`;
  });
  draw(panel(`Native holders · ${symbol}`, `<div class="stats">
      <div class="stat"><b>${num(res.total)}</b><span>Holders</span></div>
      <div class="stat"><b title="${coin(res.supply)}">${short(res.supply)}</b><span>Held by holders (${symbol})</span></div>
      <div class="stat"><b>${pct(res.top10).toFixed(2)}%</b><span>Top 10 hold</span></div>
      <div class="stat"><b>${coin(res.burned)}</b><span>Burned (${symbol})</span></div></div>`)
    + panel("Holders", table(["Rank", "Address", "Balance", "Share"], rows) + pager(res, "setPage('nh',$)")));
}
