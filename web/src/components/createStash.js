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
    return `
      <button type="button" class="preset-chip ${active}" data-create-preset="${p.id}">
        <div class="preset-title">${escapeHtml(p.name)}</div>
        <div class="preset-sub">${escapeHtml(p.subtitle)}</div>
      </button>
    `;
  }).join('');

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Create New Stash Agreement</h2>
          <div class="muted" style="font-size:12px;">
            Permissionless on-chain deployment · zero-admin settlement · immutable beneficiaries & geo-fence
          </div>
        </div>
        <button type="button" class="btn btn-sm btn-ghost" id="btn-close-create">Back to Inspector</button>
      </div>

      <div class="metric-label" style="margin-bottom:8px;">1. Choose Corridor Preset</div>
      <div class="preset-grid">${presetCards}</div>

      <form id="create-stash-form" class="form-stack">
        <div class="metric-label" style="margin-top:14px;">2. Commercial Parameters</div>
        <div class="form-grid-3">
          <label class="field">
            <span>Scope</span>
            <select name="scope">
              <option value="CrossWard" ${form.scope === 'CrossWard' ? 'selected' : ''}>CrossWard</option>
              <option value="CrossRegion" ${form.scope === 'CrossRegion' ? 'selected' : ''}>CrossRegion</option>
              <option value="CrossCountry" ${form.scope === 'CrossCountry' ? 'selected' : ''}>CrossCountry</option>
            </select>
          </label>
          <label class="field">
            <span>Rider Base Fee (${CONFIG.tokenSymbol})</span>
            <input type="text" name="rider_base_fee_tusdc" value="${escapeHtml(form.rider_base_fee_tusdc)}" required />
          </label>
          <label class="field">
            <span>Max Buyers</span>
            <input type="number" name="max_buyers" min="1" max="20" value="${escapeHtml(form.max_buyers)}" required />
          </label>
          <label class="field">
            <span>Distributor Share (bps · 2500 = 25%)</span>
            <input type="number" name="distributor_bps" min="0" max="10000" value="${escapeHtml(form.distributor_bps)}" required />
          </label>
          <label class="field">
            <span>Outer Ring Multiplier (bps · 15000 = 1.5x)</span>
            <input type="number" name="outer_fee_bps" min="10000" max="50000" value="${escapeHtml(form.outer_fee_bps)}" required />
          </label>
        </div>

        <div class="metric-label" style="margin-top:14px;">3. Deadlines (seconds from submit time)</div>
        <div class="form-grid-3">
          <label class="field">
            <span>Pooling Deadline (+sec)</span>
            <input type="number" name="pooling_offset_sec" min="30" value="${escapeHtml(form.pooling_offset_sec)}" required />
          </label>
          <label class="field">
            <span>Delivery Deadline (+sec)</span>
            <input type="number" name="delivery_offset_sec" min="60" value="${escapeHtml(form.delivery_offset_sec)}" required />
          </label>
          <label class="field">
            <span>Grace Hard Cutoff (+sec)</span>
            <input type="number" name="grace_offset_sec" min="60" value="${escapeHtml(form.grace_offset_sec)}" required />
          </label>
        </div>

        <div class="metric-label" style="margin-top:14px;">4. Destination Geo-Fence (to_zone)</div>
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
            <span>Core Radius (m)</span>
            <input type="number" name="to_core_m" min="100" value="${escapeHtml(form.to_core_m)}" required />
          </label>
          <label class="field">
            <span>Outer Radius (m)</span>
            <input type="number" name="to_outer_m" min="100" value="${escapeHtml(form.to_outer_m)}" required />
          </label>
        </div>

        <div class="metric-label" style="margin-top:14px;">
          5. Beneficiary Addresses
          ${hasSandbox ? `<button type="button" class="btn btn-sm btn-ghost" id="btn-autofill-sandbox" style="margin-left:8px;">Fill from Sandbox</button>` : ''}
        </div>
        <div class="form-grid-1">
          <label class="field">
            <span>Supplier Address (receives total_goods on origin handover)</span>
            <input type="text" name="supplier" class="mono" placeholder="G..." value="${escapeHtml(form.supplier)}" required />
          </label>
          <label class="field">
            <span>Rider Address (receives delivery share per buyer leg)</span>
            <input type="text" name="rider" class="mono" placeholder="G..." value="${escapeHtml(form.rider)}" required />
          </label>
          <label class="field">
            <span>Distributor Address (receives distributor_bps share per buyer leg)</span>
            <input type="text" name="distributor" class="mono" placeholder="G..." value="${escapeHtml(form.distributor)}" required />
          </label>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:16px;flex-wrap:wrap;">
          <span class="muted" style="font-size:12px;">
            ${hasSigner ? 'Submits live <code>create_stash</code> transaction to Stellar Testnet.' : 'Set up Sandbox actors or connect Freighter in the top bar first.'}
          </span>
          <button type="submit" class="btn btn-primary" ${isBusy || !hasSigner ? 'disabled' : ''}>
            ${isBusy ? 'Creating Stash on Testnet…' : 'Create Stash On-Chain'}
          </button>
        </div>
      </form>
    </div>
  `;
}

export function readCreateFormValues(formEl, existingForm) {
  const fd = new FormData(formEl);
  return {
    ...existingForm,
    scope: String(fd.get('scope') || 'CrossWard'),
    rider_base_fee_tusdc: String(fd.get('rider_base_fee_tusdc') || '60').trim(),
    max_buyers: Number(fd.get('max_buyers') || 3),
    distributor_bps: Number(fd.get('distributor_bps') || 2500),
    outer_fee_bps: Number(fd.get('outer_fee_bps') || 15000),
    pooling_offset_sec: Number(fd.get('pooling_offset_sec') || 900),
    delivery_offset_sec: Number(fd.get('delivery_offset_sec') || 2700),
    grace_offset_sec: Number(fd.get('grace_offset_sec') || 3600),
    to_lat: String(fd.get('to_lat') || '').trim(),
    to_lon: String(fd.get('to_lon') || '').trim(),
    to_core_m: Number(fd.get('to_core_m') || 3000),
    to_outer_m: Number(fd.get('to_outer_m') || 5000),
    supplier: String(fd.get('supplier') || '').trim(),
    rider: String(fd.get('rider') || '').trim(),
    distributor: String(fd.get('distributor') || '').trim(),
  };
}
