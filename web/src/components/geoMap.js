import { CONFIG } from '../config.js';
import {
  classifyGeoPoint,
  getSamplePinsForZone,
  offsetMetersToCoords,
} from '../presets.js';
import { formatTusdc } from '../soroban.js';

const SVG_SIZE = 320;
const CENTER = SVG_SIZE / 2;
const MAX_PLOT_RADIUS_PX = 136;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function ringPillClass(ring) {
  if (ring === 'Core') return 'pill-pooling';
  if (ring === 'Outer') return 'pill-locked';
  return 'pill-cancelled';
}

/**
 * Renders the interactive concentric geo-fence SVG card for a stash.
 *
 * `geoState` = {
 *   lat_e6: number,
 *   lon_e6: number,
 *   quoteLoading: boolean,
 *   quoteStroops: bigint | null,
 *   quoteError: string | null,
 * }
 */
export function renderGeoMapCard(stash, geoState) {
  const zone = stash.to_zone;
  const maxMeters = Math.max(zone.outer_radius_m * 1.45, 500);
  const pxPerMeter = MAX_PLOT_RADIUS_PX / maxMeters;

  const corePx = Math.max(6, zone.core_radius_m * pxPerMeter);
  const outerPx = Math.max(corePx + 4, zone.outer_radius_m * pxPerMeter);
  const outerMult = (zone.outer_fee_bps / 10_000).toFixed(2);

  // Picked point classification
  const pickedLat = geoState?.lat_e6 ?? zone.lat_e6;
  const pickedLon = geoState?.lon_e6 ?? zone.lon_e6;
  const pickedInfo = classifyGeoPoint(zone, pickedLat, pickedLon);
  const pickedX = Math.max(10, Math.min(SVG_SIZE - 10, CENTER + pickedInfo.dxM * pxPerMeter));
  const pickedY = Math.max(10, Math.min(SVG_SIZE - 10, CENTER - pickedInfo.dyM * pxPerMeter));

  // Existing buyer pins
  const buyerPinsSvg = stash.buyers
    .map((b, idx) => {
      const info = classifyGeoPoint(zone, b.lat_e6, b.lon_e6);
      const x = Math.max(10, Math.min(SVG_SIZE - 10, CENTER + info.dxM * pxPerMeter));
      const y = Math.max(10, Math.min(SVG_SIZE - 10, CENTER - info.dyM * pxPerMeter));
      const fill = b.in_outer_ring ? '#f59e0b' : '#38bdf8';
      return `
        <g class="geo-pin">
          <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="7" fill="${fill}" stroke="#0b0e14" stroke-width="2" />
          <text x="${x.toFixed(1)}" y="${(y + 3.5).toFixed(1)}" text-anchor="middle" font-size="9" font-weight="700" fill="#061018">${idx + 1}</text>
        </g>
      `;
    })
    .join('');

  const pickedStroke =
    pickedInfo.ring === 'Core'
      ? '#22c55e'
      : pickedInfo.ring === 'Outer'
        ? '#f59e0b'
        : '#ef4444';

  const samplePins = getSamplePinsForZone(zone);
  const sampleButtonsHtml = samplePins
    .map(
      (pin) => `
      <button
        type="button"
        class="btn btn-sm"
        data-geo-preset-lat="${pin.lat_e6}"
        data-geo-preset-lon="${pin.lon_e6}"
      >
        ${escapeHtml(pin.label)}
      </button>
    `
    )
    .join('');

  // Live quote display
  let quoteHtml = '';
  if (stash.status !== 'Pooling') {
    quoteHtml = `<span class="muted">Stash is <strong>${escapeHtml(stash.status)}</strong> — live deposit quotes are active during <strong>Pooling</strong>.</span>`;
  } else if (geoState?.quoteLoading) {
    quoteHtml = `<span class="muted">Querying on-chain <code>quote_delivery_deposit</code>…</span>`;
  } else if (geoState?.quoteError) {
    quoteHtml = `<span style="color:#fca5a5;">${escapeHtml(geoState.quoteError)}</span>`;
  } else if (geoState?.quoteStroops !== null && geoState?.quoteStroops !== undefined) {
    quoteHtml = `
      <span class="mono" style="font-size:15px;font-weight:700;color:var(--green);">
        ${formatTusdc(geoState.quoteStroops)} ${CONFIG.tokenSymbol}
      </span>
      <span class="muted" style="font-size:11.5px;">(on-chain quote for slot #${stash.buyers.length + 1})</span>
    `;
  } else {
    quoteHtml = `<span class="muted">Click anywhere on the ring map to fetch an on-chain quote.</span>`;
  }

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Concentric Geo-Fence Visualizer</h3>
          <div class="muted" style="font-size:12px;">
            Click inside the map to test Core (1.0x), Outer (${outerMult}x), or Outside-Fence rejection live against Soroban.
          </div>
        </div>
        <span class="pill ${ringPillClass(pickedInfo.ring)}">
          ${pickedInfo.ring === 'Core' ? 'Core Ring · 1.0x' : pickedInfo.ring === 'Outer' ? `Outer Ring · ${outerMult}x` : 'Outside Geo-Fence'}
        </span>
      </div>

      <div class="geo-layout">
        <div class="geo-svg-wrap">
          <svg
            id="geo-fence-svg"
            viewBox="0 0 ${SVG_SIZE} ${SVG_SIZE}"
            width="${SVG_SIZE}"
            height="${SVG_SIZE}"
            class="geo-svg"
            data-max-meters="${maxMeters}"
            role="img"
            aria-label="Destination concentric geo-fence map"
          >
            <!-- Background grid -->
            <rect x="0" y="0" width="${SVG_SIZE}" height="${SVG_SIZE}" rx="10" fill="#0d121b" />
            <line x1="${CENTER}" y1="10" x2="${CENTER}" y2="${SVG_SIZE - 10}" stroke="#1f293b" stroke-dasharray="3 3" />
            <line x1="10" y1="${CENTER}" x2="${SVG_SIZE - 10}" y2="${CENTER}" stroke="#1f293b" stroke-dasharray="3 3" />

            <!-- Outside zone label -->
            <text x="12" y="20" fill="#64748b" font-size="10" font-weight="600">OUTSIDE FENCE (REJECT)</text>

            <!-- Outer ring -->
            <circle
              cx="${CENTER}"
              cy="${CENTER}"
              r="${outerPx.toFixed(1)}"
              fill="rgba(245, 158, 11, 0.10)"
              stroke="#f59e0b"
              stroke-width="1.5"
              stroke-dasharray="5 3"
            />

            <!-- Core ring -->
            <circle
              cx="${CENTER}"
              cy="${CENTER}"
              r="${corePx.toFixed(1)}"
              fill="rgba(56, 189, 248, 0.14)"
              stroke="#38bdf8"
              stroke-width="1.75"
            />

            <!-- Hub center dot -->
            <circle cx="${CENTER}" cy="${CENTER}" r="3.5" fill="#e6ecf5" />

            <!-- Ring radius labels -->
            <text x="${CENTER + 4}" y="${(CENTER - corePx + 12).toFixed(1)}" fill="#38bdf8" font-size="10" font-weight="600">
              Core ${(zone.core_radius_m / 1000).toFixed(1)} km
            </text>
            <text x="${CENTER + 4}" y="${(CENTER - outerPx + 12).toFixed(1)}" fill="#f59e0b" font-size="10" font-weight="600">
              Outer ${(zone.outer_radius_m / 1000).toFixed(1)} km
            </text>

            <!-- Existing buyer drop-off pins -->
            ${buyerPinsSvg}

            <!-- Interactive picked crosshair -->
            <g class="geo-picked">
              <circle cx="${pickedX.toFixed(1)}" cy="${pickedY.toFixed(1)}" r="10" fill="none" stroke="${pickedStroke}" stroke-width="2" />
              <circle cx="${pickedX.toFixed(1)}" cy="${pickedY.toFixed(1)}" r="3" fill="${pickedStroke}" />
            </g>

            <!-- Compass -->
            <text x="${CENTER}" y="14" text-anchor="middle" fill="#64748b" font-size="9">N</text>
            <text x="${SVG_SIZE - 10}" y="${CENTER + 3}" text-anchor="middle" fill="#64748b" font-size="9">E</text>
          </svg>
        </div>

        <div class="geo-details">
          <div class="geo-quote-box">
            <div class="metric-label">Live On-Chain Delivery Deposit Quote</div>
            <div style="margin-top:6px;">${quoteHtml}</div>
          </div>

          <div class="kv-grid" style="grid-template-columns:1fr;margin-top:10px;">
            <div class="kv-item">
              <span class="kv-key">Selected Coords</span>
              <span class="mono">${(pickedLat / 1e6).toFixed(5)}, ${(pickedLon / 1e6).toFixed(5)}</span>
            </div>
            <div class="kv-item">
              <span class="kv-key">Distance from Hub</span>
              <span class="mono">${(pickedInfo.distanceM / 1000).toFixed(2)} km (${Math.round(pickedInfo.distanceM)} m)</span>
            </div>
            <div class="kv-item">
              <span class="kv-key">Destination Hub</span>
              <span class="mono">${(zone.lat_e6 / 1e6).toFixed(4)}, ${(zone.lon_e6 / 1e6).toFixed(4)}</span>
            </div>
            <div class="kv-item">
              <span class="kv-key">Origin Hub</span>
              <span class="mono">${(stash.from_zone.lat_e6 / 1e6).toFixed(4)}, ${(stash.from_zone.lon_e6 / 1e6).toFixed(4)}</span>
            </div>
          </div>

          <div style="margin-top:12px;">
            <div class="metric-label" style="margin-bottom:6px;">Quick Test Pins</div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              ${sampleButtonsHtml}
            </div>
          </div>

          <div class="geo-legend">
            <span><i class="dot" style="background:#38bdf8;"></i> Core Buyer</span>
            <span><i class="dot" style="background:#f59e0b;"></i> Outer Buyer</span>
            <span><i class="dot" style="background:${pickedStroke};"></i> Selected Pin</span>
          </div>
        </div>
      </div>
    </div>
  `;
}

/**
 * Binds click-on-SVG and preset pin buttons, calling `onPick(lat_e6, lon_e6)`.
 */
export function bindGeoMapEvents(stash, onPick) {
  const svg = document.getElementById('geo-fence-svg');
  if (svg) {
    svg.addEventListener('click', (e) => {
      const rect = svg.getBoundingClientRect();
      const scaleX = SVG_SIZE / rect.width;
      const scaleY = SVG_SIZE / rect.height;
      const svgX = (e.clientX - rect.left) * scaleX;
      const svgY = (e.clientY - rect.top) * scaleY;

      const maxMeters = Number(svg.getAttribute('data-max-meters')) || 5000;
      const metersPerPx = maxMeters / MAX_PLOT_RADIUS_PX;
      const dxM = (svgX - CENTER) * metersPerPx;
      const dyM = (CENTER - svgY) * metersPerPx;

      const { lat_e6, lon_e6 } = offsetMetersToCoords(stash.to_zone, dxM, dyM);
      onPick(lat_e6, lon_e6);
    });
  }

  document.querySelectorAll('[data-geo-preset-lat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const lat = Number(btn.getAttribute('data-geo-preset-lat'));
      const lon = Number(btn.getAttribute('data-geo-preset-lon'));
      onPick(lat, lon);
    });
  });
}
