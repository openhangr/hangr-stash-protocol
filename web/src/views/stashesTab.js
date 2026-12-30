import { formatTusdc } from '../soroban.js';
import { CORRIDOR_PRESETS } from '../presets.js';
import { escapeHtml, friendlyStatus, state } from '../state.js';

export function renderStashesTab() {
  const rows = [];
  for (let i = state.stashCount; i >= 1; i--) {
    const sum = state.stashSummaries[i];
    const selected = i === state.selectedStashId ? 'is-selected' : '';
    rows.push(`
      <li class="fp-row ${selected}" data-select-stash="${i}">
        <div class="fp-row-top">
          <span>STASH #${i} · ${escapeHtml(sum ? friendlyStatus(sum.status).toUpperCase() : 'ON-CHAIN')}</span>
          <span>${sum ? `${sum.buyersCount}/${sum.maxBuyers} buyers` : ''}</span>
        </div>
        <div class="fp-row-main">
          <strong>${escapeHtml(sum ? sum.routeName : `Group Run #${i}`)}</strong>
          <span style="color:var(--fp-muted);">→</span>
        </div>
        ${
          sum
            ? `<div class="fp-row-sub num">Goods $${formatTusdc(sum.totalGoods)} · Base freight $${formatTusdc(sum.riderBaseFee)}</div>`
            : ''
        }
      </li>
    `);
  }

  const mp = state.multiplayer || {};
  const joinByCodeBar = mp.serverConnected
    ? `
      <form id="stashes-join-code-form" class="room-join-row" style="padding:10px 14px;border-bottom:1px solid var(--fp-rule);background:rgba(13,159,110,0.04);">
        <input
          id="stashes-join-code-input"
          type="text"
          maxlength="8"
          class="mono"
          value="${escapeHtml(mp.joinCodeInput || '')}"
          placeholder="Enter Stash code (e.g. HGR4)"
          autocomplete="off"
          ${mp.busy ? 'disabled' : ''}
          required
        />
        <button type="submit" class="hc-btn hc-btn-primary" ${mp.busy ? 'disabled' : ''}>
          ${mp.busy ? 'Joining…' : 'Join by Code'}
        </button>
      </form>
    `
    : '';

  return `
    <div class="fp-scroll">
      <div class="fp-section-bar">
        <span>${state.stashCount} on-chain stashes</span>
        <button type="button" class="hc-btn" id="btn-open-create-list">+ New Stash</button>
      </div>
      ${joinByCodeBar}
      <ul class="fp-list">
        ${rows.join('') || '<li class="fp-row"><div class="fp-row-sub">No stashes yet.</div></li>'}
      </ul>
    </div>
  `;
}

export function renderCreateTab(activeSigner) {
  const form = state.createForm;
  const busy = Boolean(state.busyLabel);
  const distPct = Math.round((Number(form.distributor_bps) || 0) / 100);
  const outerMult = ((Number(form.outer_fee_bps) || 15000) / 10000).toFixed(2);

  const presetsHtml = CORRIDOR_PRESETS.map((p) => {
    const active = form.presetId === p.id ? 'is-active' : '';
    const title = p.name.includes('·') ? p.name.split('·').slice(1).join('·').trim() : p.name;
    return `
      <button type="button" class="fp-preset-btn ${active}" data-create-preset="${p.id}">
        <div class="fp-preset-title">${escapeHtml(title)}</div>
        <div class="fp-preset-sub">${escapeHtml(p.subtitle)}</div>
      </button>
    `;
  }).join('');

  return `
    <div class="fp-scroll">
      <div class="fp-section-bar">
        <span>New Corridor Stash</span>
        <button type="button" class="hc-btn" id="btn-cancel-create">Back</button>
      </div>
      <form id="create-stash-form" class="fp-create-wrap">
        <div class="fp-preset-list">${presetsHtml}</div>

        <div class="fp-form-grid">
          <label class="fp-field">
            <span>Scope</span>
            <select name="scope">
              <option value="CrossWard" ${form.scope === 'CrossWard' ? 'selected' : ''}>CrossWard</option>
              <option value="CrossRegion" ${form.scope === 'CrossRegion' ? 'selected' : ''}>CrossRegion</option>
              <option value="CrossCountry" ${form.scope === 'CrossCountry' ? 'selected' : ''}>CrossCountry</option>
            </select>
          </label>
          <label class="fp-field">
            <span>Base Freight ($)</span>
            <input type="text" name="rider_base_fee_tusdc" value="${escapeHtml(form.rider_base_fee_tusdc)}" required />
          </label>
          <label class="fp-field">
            <span>Max Buyers</span>
            <input type="number" name="max_buyers" min="1" max="500" value="${escapeHtml(form.max_buyers)}" required />
          </label>
          <label class="fp-field">
            <span>Outer Multiplier</span>
            <input type="number" step="0.05" name="outer_mult" min="1" max="5" value="${outerMult}" required />
          </label>
        </div>

        <details class="fp-details">
          <summary>Deadlines, coordinates &amp; accounts</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <div class="fp-form-grid">
              <label class="fp-field">
                <span>Distributor (%)</span>
                <input type="number" name="distributor_pct" min="0" max="100" value="${distPct}" required />
              </label>
              <label class="fp-field">
                <span>Join window (s)</span>
                <input type="number" name="pooling_offset_sec" min="30" value="${escapeHtml(form.pooling_offset_sec)}" required />
              </label>
              <label class="fp-field">
                <span>Delivery (s)</span>
                <input type="number" name="delivery_offset_sec" min="60" value="${escapeHtml(form.delivery_offset_sec)}" required />
              </label>
              <label class="fp-field">
                <span>Grace cutoff (s)</span>
                <input type="number" name="grace_offset_sec" min="60" value="${escapeHtml(form.grace_offset_sec)}" required />
              </label>
              <label class="fp-field">
                <span>Dest Lat</span>
                <input type="text" name="to_lat" value="${escapeHtml(form.to_lat)}" required />
              </label>
              <label class="fp-field">
                <span>Dest Lon</span>
                <input type="text" name="to_lon" value="${escapeHtml(form.to_lon)}" required />
              </label>
              <label class="fp-field">
                <span>Core (m)</span>
                <input type="number" name="to_core_m" min="100" value="${escapeHtml(form.to_core_m)}" required />
              </label>
              <label class="fp-field">
                <span>Outer (m)</span>
                <input type="number" name="to_outer_m" min="100" value="${escapeHtml(form.to_outer_m)}" required />
              </label>
            </div>
            <label class="fp-field">
              <span>Supplier</span>
              <input type="text" name="supplier" class="mono" value="${escapeHtml(form.supplier)}" required />
            </label>
            <label class="fp-field">
              <span>Rider</span>
              <input type="text" name="rider" class="mono" value="${escapeHtml(form.rider)}" required />
            </label>
            <label class="fp-field">
              <span>Distributor</span>
              <input type="text" name="distributor" class="mono" value="${escapeHtml(form.distributor)}" required />
            </label>
          </div>
        </details>

        <button type="submit" class="hc-btn hc-btn-primary" style="width:100%;padding:8px;" ${busy || !activeSigner ? 'disabled' : ''}>
          ${busy ? escapeHtml(state.busyLabel) : activeSigner ? 'Create Stash on Testnet' : 'Setup Demo Accounts First'}
        </button>
      </form>
    </div>
  `;
}
