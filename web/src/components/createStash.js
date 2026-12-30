import { CONFIG } from '../config.js';
import { CORRIDOR_PRESETS } from '../presets.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildDefaultCreateForm(presetId = CORRIDOR_PRESETS[0].id, sandbox = null) {
  const p = CORRIDOR_PRESETS.find((x) => x.id === presetId) || CORRIDOR_PRESETS[0];
  return {
    presetId: p.id,
    scope: p.scope,
    token: CONFIG.tokenContractId,
    rider_base_fee_tusdc: p.rider_base_fee_tusdc,
    distributor_bps: p.distributor_bps,
    max_buyers: p.max_buyers,
    pooling_offset_sec: p.pooling_offset_sec,
    delivery_offset_sec: p.delivery_offset_sec,
    grace_offset_sec: p.grace_offset_sec,
    from_lat: (p.from_zone.lat_e6 / 1e6).toFixed(6),
    from_lon: (p.from_zone.lon_e6 / 1e6).toFixed(6),
    from_core_m: p.from_zone.core_radius_m,
    from_outer_m: p.from_zone.outer_radius_m,
    to_lat: (p.to_zone.lat_e6 / 1e6).toFixed(6),
    to_lon: (p.to_zone.lon_e6 / 1e6).toFixed(6),
    to_core_m: p.to_zone.core_radius_m,
    to_outer_m: p.to_zone.outer_radius_m,
    outer_fee_bps: p.to_zone.outer_fee_bps,
    supplier: sandbox?.actors?.supplier?.publicKey || '',
    rider: sandbox?.actors?.rider?.publicKey || '',
    distributor: sandbox?.actors?.distributor?.publicKey || '',
  };
}

export function renderCreateStashCard(form, options = {}) {
  const { isBusy = false, hasSigner = false, hasSandbox = false } = options;

  const presetCards = CORRIDOR_PRESETS.map((p) => {
    const active = form.presetId === p.id ? 'active' : '';
    const cleanTitle = p.name.includes('·') ? p.name.split('·').slice(1).join('·').trim() : p.name;
    return `
      <button type="button" class="preset-chip ${active}" data-create-preset="${p.id}">
        <div class="preset-title">${escapeHtml(cleanTitle)}</div>
        <div class="preset-sub">${escapeHtml(p.subtitle)}</div>
      </button>
    `;
  }).join('');

  const distPct = Math.round((Number(form.distributor_bps) || 0) / 100);
  const outerMult = ((Number(form.outer_fee_bps) || 15000) / 10000).toFixed(2);

  return `
    <div class="create-sheet">
      <div class="chat-card-header" style="margin-bottom:14px;">
        <div>
          <h2 class="chat-card-title" style="font-size:17px;">Start a Group Run</h2>
          <div class="muted" style="font-size:12.5px;margin-top:2px;">
            Pick a route and delivery fee so neighbors can join and split the cost.
          </div>
        </div>
        <button type="button" class="btn btn-sm" id="btn-close-create">Cancel</button>
      </div>

      <div class="muted" style="font-size:12px;font-weight:600;margin-bottom:8px;">Route preset</div>
      <div class="preset-grid">${presetCards}</div>

      <form id="create-stash-form" class="form-stack" style="margin-top:16px;">
        <div class="form-grid-3">
          <label class="field">
            <span>Delivery Type</span>
            <select name="scope">
              <option value="CrossWard" ${form.scope === 'CrossWard' ? 'selected' : ''}>Local (Cross-Ward)</option>
              <option value="CrossRegion" ${form.scope === 'CrossRegion' ? 'selected' : ''}>Regional (Inter-County)</option>
              <option value="CrossCountry" ${form.scope === 'CrossCountry' ? 'selected' : ''}>Cross-Border</option>
            </select>
          </label>
          <label class="field">
            <span>Base Delivery Fee ($)</span>
            <input type="text" name="rider_base_fee_tusdc" value="${escapeHtml(form.rider_base_fee_tusdc)}" required />
          </label>
          <label class="field">
            <span>Max Neighbors</span>
            <input type="number" name="max_buyers" min="1" max="20" value="${escapeHtml(form.max_buyers)}" required />
          </label>
        </div>

        <div class="form-grid-2">
          <label class="field">
            <span>Settlement Asset</span>
            <select name="token">
              <option value="${CONFIG.tokenContractId}" ${(form.token || CONFIG.tokenContractId) === CONFIG.tokenContractId ? 'selected' : ''}>TUSDC (Testnet Faucet · 6 dec)</option>
              <option value="${CONFIG.usdcSacContractId}" ${form.token === CONFIG.usdcSacContractId ? 'selected' : ''}>USDC (Circle Testnet SAC · 7 dec)</option>
            </select>
          </label>
          <label class="field">
            <span>Distributor Share (%)</span>
            <input type="number" name="distributor_pct" min="0" max="100" value="${distPct}" required />
          </label>
        </div>

        <div class="form-grid-2">
          <label class="field">
            <span>Extended Zone Multiplier (e.g. 1.5x)</span>
            <input type="number" step="0.05" name="outer_mult" min="1" max="5" value="${outerMult}" required />
          </label>
          <div class="field" style="justify-content:flex-end;">
            <span class="muted" style="font-size:11.5px;line-height:1.35;">
              Circle SAC uses Stellar&apos;s native USDC asset contract; TUSDC has 1-click Testnet minting.
            </span>
          </div>
        </div>

        <details style="margin-top:4px;border:1px solid var(--border);border-radius:10px;padding:10px 12px;background:var(--surface-subtle);">
          <summary style="cursor:pointer;font-size:12.5px;font-weight:600;color:var(--text-secondary);">
            Deadlines, drop-off zone &amp; participant accounts
          </summary>

          <div class="form-stack" style="margin-top:12px;">
            <div class="form-grid-3">
              <label class="field">
                <span>Join window (sec)</span>
                <input type="number" name="pooling_offset_sec" min="30" value="${escapeHtml(form.pooling_offset_sec)}" required />
              </label>
              <label class="field">
                <span>Delivery window (sec)</span>
                <input type="number" name="delivery_offset_sec" min="60" value="${escapeHtml(form.delivery_offset_sec)}" required />
              </label>
              <label class="field">
                <span>Grace cutoff (sec)</span>
                <input type="number" name="grace_offset_sec" min="60" value="${escapeHtml(form.grace_offset_sec)}" required />
              </label>
            </div>

            <div class="form-grid-4">
              <label class="field">
                <span>Dest Lat</span>
                <input type="text" name="to_lat" value="${escapeHtml(form.to_lat)}" required />
              </label>
              <label class="field">
                <span>Dest Lon</span>
                <input type="text" name="to_lon" value="${escapeHtml(form.to_lon)}" required />
              </label>
              <label class="field">
                <span>Standard (m)</span>
                <input type="number" name="to_core_m" min="100" value="${escapeHtml(form.to_core_m)}" required />
              </label>
              <label class="field">
                <span>Extended (m)</span>
                <input type="number" name="to_outer_m" min="100" value="${escapeHtml(form.to_outer_m)}" required />
              </label>
            </div>

            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:4px;">
              <span class="muted" style="font-size:12px;font-weight:600;">Payout Accounts</span>
              ${hasSandbox ? `<button type="button" class="btn btn-sm" id="btn-autofill-sandbox">Use Demo Accounts</button>` : ''}
            </div>

            <div class="form-grid-1">
              <label class="field">
                <span>Supplier account</span>
                <input type="text" name="supplier" class="mono" placeholder="G..." value="${escapeHtml(form.supplier)}" required />
              </label>
              <label class="field">
                <span>Rider account</span>
                <input type="text" name="rider" class="mono" placeholder="G..." value="${escapeHtml(form.rider)}" required />
              </label>
              <label class="field">
                <span>Distributor account</span>
                <input type="text" name="distributor" class="mono" placeholder="G..." value="${escapeHtml(form.distributor)}" required />
              </label>
            </div>
          </div>
        </details>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:8px;flex-wrap:wrap;">
          <span class="muted" style="font-size:12px;">
            ${hasSigner ? 'Opens a new group chat thread backed by Stellar escrow.' : 'Set up demo accounts or connect Varial (Freighter) in the account menu first.'}
          </span>
          <button type="submit" class="btn btn-primary" ${isBusy || !hasSigner ? 'disabled' : ''}>
            ${isBusy ? 'Starting Group Run…' : 'Start Group Run'}
          </button>
        </div>
      </form>
    </div>
  `;
}

export function readCreateFormValues(formEl, existingForm) {
  const fd = new FormData(formEl);
  const distPct = Number(fd.get('distributor_pct'));
  const outerMult = Number(fd.get('outer_mult'));

  return {
    ...existingForm,
    scope: String(fd.get('scope') || 'CrossWard'),
    token: String(fd.get('token') || existingForm.token || CONFIG.tokenContractId).trim(),
    rider_base_fee_tusdc: String(fd.get('rider_base_fee_tusdc') || '60').trim(),
    max_buyers: Number(fd.get('max_buyers') || 3),
    distributor_bps: Number.isFinite(distPct) ? Math.round(distPct * 100) : existingForm.distributor_bps,
    outer_fee_bps: Number.isFinite(outerMult) ? Math.round(outerMult * 10000) : existingForm.outer_fee_bps,
    pooling_offset_sec: Number(fd.get('pooling_offset_sec') || existingForm.pooling_offset_sec),
    delivery_offset_sec: Number(fd.get('delivery_offset_sec') || existingForm.delivery_offset_sec),
    grace_offset_sec: Number(fd.get('grace_offset_sec') || existingForm.grace_offset_sec),
    to_lat: String(fd.get('to_lat') || existingForm.to_lat).trim(),
    to_lon: String(fd.get('to_lon') || existingForm.to_lon).trim(),
    to_core_m: Number(fd.get('to_core_m') || existingForm.to_core_m),
    to_outer_m: Number(fd.get('to_outer_m') || existingForm.to_outer_m),
    supplier: String(fd.get('supplier') || existingForm.supplier).trim(),
    rider: String(fd.get('rider') || existingForm.rider).trim(),
    distributor: String(fd.get('distributor') || existingForm.distributor).trim(),
  };
}
