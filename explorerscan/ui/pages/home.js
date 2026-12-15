/* explorerscan/ui/pages/home.js [editable · look]
   Home page (#): overview stats · gas station (price tiers + gas status + base fee chart) · chain details · latest blocks
   Follows the chain by itself (core/start.js LIVE) · all data comes from existing endpoints: /genesis, /blocks/page, /pending, /programs, /evm */

// ---------- home ----------
let chainParams = null;   // GET /evm (name / symbol / RPC URL) · fixed while the page is open, read once
const GAS_HISTORY = 30;   // blocks in the base fee chart

async function home(draw = el) {
  chainParams ??= await api("/evm").catch(() => null);
  const [info, blocks, pending, programs, fees, holders] = await Promise.all([api("/genesis"), paged("/blocks/page", "blocks", 15), api("/pending"),
    api("/programs").catch(() => ({ approved: 0, pending: 0 })), feeHistory(GAS_HISTORY), api("/native/holders?limit=1").catch(() => null)]);
  const sh = document.getElementById("side-holders"); if (sh && holders) sh.textContent = holders.building ? "…" : num(holders.total);
  draw(panel(`Overview ${liveTag}`, `<div class="stats">
      <div class="stat"><b>${num(info.latest ?? 0)}</b><span>Latest block</span></div>
      <div class="stat"><b>${num(pending.size)}</b><span>Pending txs</span></div>
      <a class="stat" data-programs="approved" onclick="openPrograms('approved')"><b>${num(programs.approved)}</b><span>Approved programs</span></a>
      <a class="stat" data-programs="pending" onclick="openPrograms('pending')"><b>${num(programs.pending)}</b><span>Awaiting approval</span></a>
      <a class="stat" onclick="go('#holders')"><b>${!holders ? "—" : holders.building ? "…" : num(holders.total)}</b><span>Native holders</span></a>
      <div class="stat"><b>${coin(info.burned)}</b><span>Burned coins</span></div>
      <div class="stat"><b>${info.chainId}</b><span>Chain ID</span></div></div>`)
    + gasStation(info, fees, pending, blocks.items)
    + chainDetails(info, blocks.items)
    + panel("Latest blocks", table(["Block", "Age", "Txs", "Result", "Gas", "Fee recipient"], blocks.items.map((b) => txRow(b, [
        blockNo(b.number),
        `<span title="${when(b.timestamp)}">${age(b.timestamp)}</span>`,
        num(b.txCount),
        (b.txCount ? `<span class="tag ${b.failedCount ? "bad" : "ok"}">${b.successCount}/${b.txCount}</span>` : "")
          + (b.rejectedCount ? ` <span class="tag bad" title="Rejected: recorded only, never ran">Rejected ${num(b.rejectedCount)}</span>` : "")
          || '<span class="dim">Empty</span>',
        gas(b.gasUsed), addr(b.feeRecipient),
      ]))) + pager(blocks, "setPage('blocks',$)"))
    + (pending.size ? panel("Pending", table(["Hash", "Sender", "Type / Method", "Nonce"], pending.transactions.slice(0, 50).map((t) =>
        txRow(t, [plain(t.hash), addr(t.sender), typeMethod(t.action, t.method), t.nonce])))) : ""));
}

/** eth_feeHistory over /evm: base fee per block (+ the next one), block fullness, tips at the 10th / 50th / 90th percentile */
async function feeHistory(blocks) {
  const res = await api("/evm", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_feeHistory", params: [`0x${blocks.toString(16)}`, "latest", [10, 50, 90]] }) }).catch(() => null);
  return res?.result ?? null;
}

const liveTag = '<span class="live" title="Updates by itself with every new block"><i></i>Live</span>';
const gweiText = (wei) => { const g = Number(toBig(wei)) / 1e9; return !g ? "0" : g >= 100 ? g.toFixed(0) : g >= 1 ? g.toFixed(2) : g.toPrecision(2); };

/** average seconds between the blocks on screen (newest first) */
function blockTime(blocks) {
  if (!blocks?.length || blocks.length < 2) return null;
  return (blocks[0].timestamp - blocks.at(-1).timestamp) / (blocks.length - 1) / 1000;
}

/** gas station: Slow / Standard / Fast = next base fee + the tips recent blocks paid · gas status · base fee chart */
function gasStation(info, fees, pending, blocks) {
  const base = toBig(info.baseFee ?? info.minBaseFee), min = toBig(info.minBaseFee);
  const prices = info.gas ?? {};
  const transferGas = toBig(prices.tx ?? 0) + toBig(prices.call) + 2n * toBig(prices.read) + 2n * toBig(prices.write);
  // tip per tier = median of that percentile over blocks that had transactions (empty blocks say nothing about tips)
  const used = (fees?.reward ?? []).filter((_, i) => (fees.gasUsedRatio?.[i] ?? 0) > 0);
  const tipAt = (col) => { const list = used.map((r) => toBig(r[col])).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)); return list.length ? list[list.length >> 1] : 0n; };
  const slowTip = tipAt(0), stdTip = tipAt(1) > slowTip ? tipAt(1) : slowTip, fastTip = tipAt(2) > stdTip ? tipAt(2) : stdTip;
  const bt = blockTime(blocks) ?? 1;
  const secs = (n) => `≈ ${(n * bt).toFixed(n * bt < 10 ? 1 : 0)} s`;
  const tiers = [
    { k: "slow", name: "Slow", tip: slowTip, speed: `${secs(3)} <span class="dim">· a few blocks</span>` },
    { k: "std", name: "Standard", tip: stdTip, speed: `${secs(1)} <span class="dim">· next block</span>` },
    { k: "fast", name: "Fast", tip: fastTip, speed: `${secs(1)} <span class="dim">· first in line</span>` },
  ];
  const symbol = esc(chainParams?.nativeCurrency?.symbol ?? "BWSC");
  const tierHtml = tiers.map((t) => `<div class="gs-tier ${t.k}">
      <div class="gs-h">${t.name}</div>
      <div class="gs-p"><b>${gweiText(base + t.tip)}</b> gwei</div>
      <div class="gs-s">base ${gweiText(base)} + tip ${gweiText(t.tip)}</div>
      <div class="gs-c"><span>Coin transfer</span><b class="mono">≈ ${coin(transferGas * (base + t.tip))} ${symbol}</b></div>
      <div class="gs-c"><span>Speed</span><b>${t.speed}</b></div></div>`).join("");

  // gas status: how far the base fee is above the chain minimum
  const level = base <= min + min / 10n ? ["low", "Gas is low", "Base fee is at the chain minimum · good time to send"]
    : base <= min * 2n ? ["mid", "Gas is normal", "Base fee is above the minimum because recent blocks were busy"]
    : ["high", "Gas is high", "Blocks are full · the base fee rises up to 12.5% per block until demand drops"];
  const baseFees = (fees?.baseFeePerGas ?? []).map(toBig);
  const tenAgo = baseFees.length > 11 ? baseFees.at(-11) : null;
  const change = tenAgo ? Number(((base - tenAgo) * 1000n) / (tenAgo || 1n)) / 10 : null;
  const target = Number(info.gasTarget ?? 0), maxGas = Number(info.maxBlockGas ?? 0);
  const lastUsed = blocks?.[0]?.gasUsed ?? 0;
  const lastPct = target ? Math.round((lastUsed / target) * 100) : null;
  const card = (label, value, note) => `<div><span>${label}</span><b>${value}</b><em>${note}</em></div>`;
  return panel(`Gas station ${liveTag}`, `<div class="gs-tiers">${tierHtml}</div>
    <div class="gs-status">
      <div class="gs-state"><span class="gs-badge ${level[0]}"><i></i>${level[1]}</span><span class="dim">${level[2]}</span></div>
      <div class="gs-grid">
        ${card("Base fee (next block)", `${gweiText(base)} gwei`, `min ${gweiText(min)}${change === null ? "" : ` · ${change >= 0 ? "+" : ""}${change.toFixed(1)}% vs 10 blocks ago`}`)}
        ${card("Last block used", lastPct === null ? "—" : `${num(lastPct)}%`, target ? `of target ${num(target)} gas` : "no gas target")}
        ${card("Pending txs", num(pending.size ?? 0), "in the mempool now")}
        ${card("Burned per block", `${num(info.burnPercent ?? 0)}%`, "of the base fee · rest to the producer")}
      </div>
      ${baseFeeChart(fees, info)}
      <div class="gs-foot"><a onclick="go('#gas')">Gas settings and unit prices →</a></div>
    </div>`);
}

/** base fee line over the last blocks · bars = how full each block was against the gas target (orange above half, red over target) */
function baseFeeChart(fees, info) {
  const values = (fees?.baseFeePerGas ?? []).slice(0, -1).map((v) => Number(toBig(v)));   // last entry = the next block
  if (values.length < 2) return "";
  const ratios = fees.gasUsedRatio ?? [];
  const toTarget = Number(info.maxBlockGas ?? 0) && Number(info.gasTarget ?? 0) ? Number(info.maxBlockGas) / Number(info.gasTarget) : 1;
  const W = 300, H = 56, lo = Math.min(...values), hi = Math.max(...values), span = hi - lo || hi * 0.1 || 1;
  const y = (v) => (H - 8 - ((v - lo) / span) * (H - 20)).toFixed(1);
  const line = values.map((v, i) => `${((i * W) / (values.length - 1)).toFixed(1)},${y(v)}`).join(" ");
  const step = W / values.length;
  const bars = ratios.map((r, i) => {
    const full = r * toTarget, h = Math.min(full, 1) * H * 0.55;
    return `<rect x="${(i * step + 1).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${Math.max(step - 2, 1).toFixed(1)}" height="${h.toFixed(1)}" class="${full > 1 ? "hi" : full > 0.5 ? "mid" : ""}"/>`;
  }).join("");
  const first = Number(toBig(fees.oldestBlock ?? "0x0")), last = first + values.length - 1;
  return `<div class="gs-chart"><div class="gs-ct"><span>Base fee · last ${num(values.length)} blocks <span class="dim">(${gweiText(lo)}–${gweiText(hi)} gwei)</span></span><span class="dim">bars = block fullness vs target</span></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${bars}<polyline points="${line}"/></svg>
    <div class="gs-ax"><span>#${num(first)}</span><span>#${num(last)}</span></div></div>`;
}

/** what the chain is: network, ids, coin, RPC, block time, producers, gas limits, burn, forks, genesis, this node */
function chainDetails(info, blocks) {
  const p = chainParams ?? {};
  const rpc = p.rpcUrls?.[0] ?? `${EXPLORER.api || location.origin}/evm`;
  const bt = blockTime(blocks);
  const latest = blocks?.[0];
  const producers = info.producers ?? null;
  const forks = (info.forks ?? []).filter((f) => f.active);
  const row = (k, v) => `<div class="cd-row"><span>${k}</span><div>${v}</div></div>`;
  return panel("Chain details", `<div class="cd-grid">
      ${row("Network", `<b>${esc(p.chainName ?? "—")}</b>${EXPLORER.networkLabel ? ` <span class="tag ok">${esc(EXPLORER.networkLabel)}</span>` : ""}`)}
      ${row("Chain ID", `<span class="mono">${esc(info.chainId)}</span> <span class="dim mono">0x${Number(info.chainId).toString(16)}</span>`)}
      ${row("Native coin", `<b>${esc(p.nativeCurrency?.symbol ?? "—")}</b> <span class="dim">· ${num(p.nativeCurrency?.decimals ?? info.decimals ?? 18)} decimals</span>`)}
      ${row("RPC (EVM)", `<span class="mono">${esc(rpc)}</span>${copy(attr(rpc))}`)}
      ${row("Block time", bt === null ? '<span class="dim">—</span>' : `<b>${bt.toFixed(1)} s</b> <span class="dim">avg of the last ${num(blocks.length)} blocks</span>`)}
      ${row("Latest block", latest ? `${blockNo(latest.number)} <span class="dim">· ${ago(latest.timestamp)}</span>` : '<span class="dim">—</span>')}
      ${row("Block producer", latest?.feeRecipient ? `${addr(latest.feeRecipient)} <span class="dim">· ${producers ? `${num(producers.length)} allowed` : "any (dev)"}</span>` : '<span class="dim">—</span>')}
      ${row("Block gas", `<span class="mono">${num(info.gasTarget ?? 0)}</span> target <span class="dim">· max ${num(info.maxBlockGas ?? 0)}</span>`)}
      ${row("Total burned", `<b>${coin(info.burned)}</b> ${esc(p.nativeCurrency?.symbol ?? "")} <span class="dim">· ${num(info.burnPercent ?? 0)}% of each base fee</span>`)}
      ${row("Upgrades (forks)", forks.length ? forks.map((f) => `<span class="tag" title="${attr(f.description ?? "")}">${esc(f.name)}</span> <span class="dim">from block ${num(f.block)}</span>`).join(" ") : '<span class="dim">none</span>')}
      ${row("Genesis hash", info.hash ? `<span class="mono" title="${attr(info.hash)}">${esc(cut(info.hash))}</span>${copy(attr(info.hash))}` : '<span class="dim">—</span>')}
      ${row("This node", `<span class="tag">${esc(info.role ?? "—")}</span>`)}
    </div>
    <div class="cd-act"><button class="btn solid" onclick="addNetwork().catch((e) => alert(e.message))">Add network to wallet</button>
      <button class="btn" onclick="copyChainInfo()">Copy chain info (JSON)</button></div>`);
}

/** wallet_addEthereumChain parameters (chainId, name, coin, RPC, explorer) → clipboard */
function copyChainInfo() {
  if (chainParams) copyText(JSON.stringify(chainParams, null, 2));
}
