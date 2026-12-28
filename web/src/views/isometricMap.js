import { formatTusdc } from '../soroban.js';
import {
  CORRIDOR_PRESETS,
  classifyGeoPoint,
  getSamplePinsForZone,
  inferRouteName,
} from '../presets.js';
import { getEphemeralWallet } from '../wallet.js';
import {
  cleanLabel,
  escapeHtml,
  formatDistanceKm,
  getActiveSigner,
  getKnownLabel,
  state,
} from '../state.js';

// Map SVG projection constants (matches Hangr Field Pad 820x520 stage)
export const MAP_W = 820;
export const MAP_H = 520;
const MAP_ORIGIN_X = 92;
const MAP_ORIGIN_Y = 278;
export const MAP_CX = 490;
export const MAP_CY = 262;
export const MAP_MAX_RX = 212;
export const MAP_MAX_RY = 148;

// Smaller, finer Hangr-style isometric city buildings [x, y, w, d, h, blue?]
const ISO_BUILDINGS = [
  // Origin / Supplier district (left)
  [52, 206, 26, 16, 22, false],
  [84, 194, 30, 18, 30, false],
  [122, 214, 24, 15, 18, false],
  [60, 316, 28, 17, 24, false],
  [104, 336, 32, 18, 20, true],
  [148, 312, 26, 15, 28, false],
  [164, 170, 28, 16, 24, false],
  [198, 228, 24, 14, 18, false],
  [192, 366, 30, 18, 22, false],
  // Mid-corridor blocks
  [244, 140, 28, 16, 36, true],
  [276, 184, 32, 18, 22, false],
  [252, 324, 26, 16, 26, false],
  [298, 362, 34, 19, 20, false],
  [318, 118, 24, 14, 28, false],
  // Destination district (around hub)
  [368, 162, 30, 17, 32, false],
  [412, 128, 26, 15, 42, true],
  [456, 154, 34, 18, 24, false],
  [514, 126, 28, 16, 30, false],
  [564, 158, 30, 17, 22, false],
  [618, 134, 26, 16, 38, true],
  [664, 176, 30, 17, 24, false],
  [386, 284, 28, 16, 26, false],
  [434, 332, 32, 18, 22, false],
  [496, 318, 26, 15, 34, false],
  [548, 356, 30, 17, 20, false],
  [602, 294, 28, 16, 44, true],
  [648, 336, 32, 18, 24, false],
  [696, 264, 26, 15, 28, false],
  [358, 404, 28, 16, 18, false],
  [468, 412, 30, 17, 22, false],
  [586, 418, 28, 16, 20, false],
];

function renderIsoBuildingsSvg() {
  return ISO_BUILDINGS.map(([x, y, w, d, h, isBlue]) => {
    const dx = Math.round(d * 0.65);
    const dy = Math.round(d * 0.55);
    const skewY = Math.round(w * 0.16);
    const x1 = x;
    const y1 = y;
    const x2 = x + w;
    const y2 = y - skewY;
    const x3 = x + w + dx;
    const y3 = y - skewY + dy;
    const x4 = x + dx;
    const y4 = y + dy;
    const topFill = isBlue ? 'url(#abBlueTop)' : 'url(#abTop)';
    const leftFill = isBlue ? 'url(#abBlueLeft)' : 'url(#abLeft)';
    const rightFill = isBlue ? 'url(#abBlueRight)' : 'url(#abRight)';
    return `
      <polygon points="${x1},${y1} ${x2},${y2} ${x3},${y3} ${x4},${y4}" fill="${topFill}" />
      <polygon points="${x1},${y1} ${x4},${y4} ${x4},${y4 + h} ${x1},${y1 + h}" fill="${leftFill}" />
      <polygon points="${x4},${y4} ${x3},${y3} ${x3},${y3 + h} ${x4},${y4 + h}" fill="${rightFill}" />
    `;
  }).join('');
}

export function renderMapColumn() {
  const stash = state.stash;
  const fromZone = stash?.from_zone || CORRIDOR_PRESETS[0].from_zone;
  const zone = stash?.to_zone || CORRIDOR_PRESETS[0].to_zone;
  const corridorDistM = classifyGeoPoint(fromZone, zone.lat_e6, zone.lon_e6).distanceM;
  const corridorDistLabel = formatDistanceKm(corridorDistM);
  const maxMeters = Math.max(zone.outer_radius_m * 1.38, 1000);
  const scaleX = MAP_MAX_RX / maxMeters;
  const scaleY = MAP_MAX_RY / maxMeters;

  const coreRx = Math.max(24, zone.core_radius_m * scaleX);
  const coreRy = Math.max(16, zone.core_radius_m * scaleY);
  const outerRx = Math.max(coreRx + 16, zone.outer_radius_m * scaleX);
  const outerRy = Math.max(coreRy + 12, zone.outer_radius_m * scaleY);
  const outerMult = (zone.outer_fee_bps / 10_000).toFixed(1);

  const pickedInfo = classifyGeoPoint(zone, state.geo.lat_e6, state.geo.lon_e6);
  const pickX = Math.max(46, Math.min(MAP_W - 46, MAP_CX + pickedInfo.dxM * scaleX));
  const pickY = Math.max(46, Math.min(MAP_H - 46, MAP_CY - pickedInfo.dyM * scaleY));

  const routeName = stash ? inferRouteName(stash) : 'Loading corridor…';
  let readoutHtml = `<strong>${escapeHtml(routeName)}</strong> · ${corridorDistLabel}`;
  if (stash?.status === 'Pooling') {
    const ringText =
      pickedInfo.ring === 'Core'
        ? 'Core 1.0×'
        : pickedInfo.ring === 'Outer'
          ? `Outer ${outerMult}×`
          : 'OutsideGeoFence';
    const quoteText = state.geo.quoteLoading
      ? 'quoting…'
      : state.geo.quoteError
        ? 'Outside geo-fence'
        : state.geo.quoteStroops !== null
          ? `$${formatTusdc(state.geo.quoteStroops)} deposit (slot #${stash.buyers.length + 1})`
          : 'click map to quote';
    readoutHtml = `<strong>${escapeHtml(routeName)}</strong> (${corridorDistLabel}) · Pin ${(pickedInfo.distanceM / 1000).toFixed(2)}km (${ringText}) → <strong>${escapeHtml(quoteText)}</strong>`;
  } else if (stash) {
    readoutHtml = `<strong>Stash #${stash.id} · ${escapeHtml(routeName)}</strong> (${corridorDistLabel}) · ${stash.buyers.length}/${stash.max_buyers} buyers`;
  }

  // Plot real on-chain buyers as Hangr isometric stash cubes
  const activePk = getActiveSigner()?.publicKey || null;
  const myEphPk = stash && activePk ? getEphemeralWallet(stash.id, activePk)?.publicKey : null;
  const isMapOversight = Boolean(
    stash && activePk && (activePk === stash.supplier || activePk === stash.distributor || activePk === stash.rider)
  );
  const buyersSvg = (stash?.buyers || [])
    .map((b, idx) => {
      const info = classifyGeoPoint(zone, b.lat_e6, b.lon_e6);
      const bx = Math.max(54, Math.min(MAP_W - 54, MAP_CX + info.dxM * scaleX));
      const by = Math.max(54, Math.min(MAP_H - 54, MAP_CY - info.dyM * scaleY));
      const topFill = b.in_outer_ring ? '#d97706' : '#0d9f6e';
      const isMe = Boolean(activePk && (activePk === b.buyer || (myEphPk && myEphPk === b.buyer)));
      const label = isMe
        ? `You · $${formatTusdc(b.goods_amount, 0)}`
        : isMapOversight
          ? `${cleanLabel(getKnownLabel(b.buyer), `Buyer ${idx + 1}`)} · $${formatTusdc(b.goods_amount, 0)}`
          : `Neighbor ${idx + 1}`;
      return `
        <g class="fp-buyer-pin" transform="translate(${bx.toFixed(1)}, ${by.toFixed(1)})">
          <polygon points="0,-12 12,-6 0,0 -12,-6" fill="${topFill}" stroke="#1e2421" stroke-width="1.05" />
          <polygon points="-12,-6 0,0 0,11 -12,5" fill="#ffffff" stroke="#1e2421" stroke-width="1.05" />
          <polygon points="12,-6 0,0 0,11 12,5" fill="#e2dfd7" stroke="#1e2421" stroke-width="1.05" />
          <g transform="translate(15, -14)">
            <rect width="126" height="20" rx="3" fill="rgba(255,255,255,0.93)" stroke="${topFill}" stroke-width="${isMe ? '1.6' : '1'}" />
            <text x="7" y="13.5" class="fp-pill-text">${escapeHtml(label)}</text>
          </g>
        </g>
      `;
    })
    .join('');

  // Corridor path connecting Supplier Origin -> Destination Hub -> on-chain buyers
  const pathPoints = [`${MAP_ORIGIN_X},${MAP_ORIGIN_Y}`];
  const trunkMidX = Math.round((MAP_ORIGIN_X + (MAP_CX - outerRx)) / 2) + 22;
  const trunkMidY = Math.round((MAP_ORIGIN_Y + MAP_CY) / 2) - 4;
  (stash?.buyers || []).forEach((b) => {
    const info = classifyGeoPoint(zone, b.lat_e6, b.lon_e6);
    const bx = Math.max(54, Math.min(MAP_W - 54, MAP_CX + info.dxM * scaleX));
    const by = Math.max(54, Math.min(MAP_H - 54, MAP_CY - info.dyM * scaleY));
    pathPoints.push(`${bx.toFixed(1)},${by.toFixed(1)}`);
  });
  if (stash?.status === 'Pooling' && pickedInfo.ring !== 'Outside') {
    pathPoints.push(`${pickX.toFixed(1)},${pickY.toFixed(1)}`);
  }

  const pickColor =
    pickedInfo.ring === 'Core'
      ? '#3b82b6'
      : pickedInfo.ring === 'Outer'
        ? '#b45309'
        : '#b91c1c';

  const quickPinsHtml =
    stash?.status === 'Pooling'
      ? `
        <div class="fp-map-quickpins">
          ${getSamplePinsForZone(zone)
            .map(
              (pin) => `
              <button type="button" class="fp-qpin-btn" data-geo-preset-lat="${pin.lat_e6}" data-geo-preset-lon="${pin.lon_e6}">
                ${escapeHtml(pin.label)}
              </button>
            `
            )
            .join('')}
        </div>
      `
      : '';

  return `
    <div class="map-column">
      <div class="fp-topbar">
        <div class="fp-mode-toggle" role="group" aria-label="Map view mode">
          <button type="button" class="fp-mode-btn ${state.mapMode === 'S' ? 'is-active' : ''}" data-map-mode="S" title="Stash Corridor View">S</button>
          <button type="button" class="fp-mode-btn ${state.mapMode === 'M' ? 'is-active' : ''}" data-map-mode="M" title="On-Chain Geo-Fence Metrics">M</button>
        </div>

        <div class="fp-corridor-readout">
          <span class="hdr-live-dot"></span>
          <span>${readoutHtml}</span>
        </div>

        <button type="button" class="fp-watch-btn" id="btn-toggle-panel" aria-expanded="${!state.panelHidden}">
          <span aria-hidden="true">☆</span>
          <span>${state.panelHidden ? 'Show pad' : 'Watch'}</span>
        </button>
      </div>

      <div class="fp-map-shell">
        <svg
          id="field-pad-map-svg"
          class="fp-map-svg"
          viewBox="0 0 ${MAP_W} ${MAP_H}"
          preserveAspectRatio="xMidYMid slice"
          data-max-meters="${maxMeters}"
          role="img"
          aria-label="Interactive Hangr Field Pad corridor map"
        >
          <defs>
            <radialGradient id="appVignette" cx="50%" cy="50%" r="54%">
              <stop offset="68%" stop-color="#f4f2ed" stop-opacity="0" />
              <stop offset="92%" stop-color="#f4f2ed" stop-opacity="0.82" />
              <stop offset="100%" stop-color="#f4f2ed" stop-opacity="1" />
            </radialGradient>
            <linearGradient id="abTop" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#e9e4da" />
              <stop offset="100%" stop-color="#dcd6ca" />
            </linearGradient>
            <linearGradient id="abLeft" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#cfc8ba" />
              <stop offset="100%" stop-color="#bfb7a7" />
            </linearGradient>
            <linearGradient id="abRight" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#b5ad9d" />
              <stop offset="100%" stop-color="#a29a8a" />
            </linearGradient>
            <linearGradient id="abBlueTop" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#698ca3" />
              <stop offset="100%" stop-color="#567991" />
            </linearGradient>
            <linearGradient id="abBlueLeft" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#4e7088" />
              <stop offset="100%" stop-color="#3f5d73" />
            </linearGradient>
            <linearGradient id="abBlueRight" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#3c586d" />
              <stop offset="100%" stop-color="#2e4658" />
            </linearGradient>
          </defs>

          <rect width="${MAP_W}" height="${MAP_H}" fill="#ece8df" />

          <!-- Finer Isometric Street Grid -->
          <g stroke="#f7f5f0" stroke-linecap="round">
            <path d="M 30 165 L 790 60" stroke-width="8" />
            <path d="M 24 252 L 796 146" stroke-width="7" />
            <path d="M 24 342 L 796 232" stroke-width="10" />
            <path d="M 70 456 L 780 342" stroke-width="7" />
            <path d="M 130 35 L 245 495" stroke-width="7" />
            <path d="M 280 30 L 405 500" stroke-width="8" />
            <path d="M 445 30 L 575 500" stroke-width="9" />
            <path d="M 615 35 L 735 490" stroke-width="7" />
          </g>

          <!-- Smaller Hangr Isometric City Buildings -->
          <g>
            ${renderIsoBuildingsSvg()}
          </g>

          <!-- Street labels -->
          <g class="fp-street-labels">
            <text x="150" y="152" transform="rotate(-8 150 152)">Pickup Corridor</text>
            <text x="415" y="124" transform="rotate(-8 415 124)">Destination Hub</text>
            <text x="315" y="346" transform="rotate(-9 315 346)">Drop-off Zone</text>
            <text x="590" y="284" transform="rotate(-9 590 284)">Outer Ring</text>
          </g>

          <!-- Live Geo-Fence Rings -->
          <g>
            <ellipse
              cx="${MAP_CX}"
              cy="${MAP_CY}"
              rx="${outerRx.toFixed(1)}"
              ry="${outerRy.toFixed(1)}"
              fill="rgba(180, 83, 9, 0.045)"
              stroke="rgba(180, 83, 9, 0.44)"
              stroke-width="1.25"
              stroke-dasharray="5 5"
            />
            <ellipse
              cx="${MAP_CX}"
              cy="${MAP_CY}"
              rx="${coreRx.toFixed(1)}"
              ry="${coreRy.toFixed(1)}"
              fill="rgba(13, 159, 110, 0.09)"
              stroke="#0d9f6e"
              stroke-width="1.5"
            />
            <circle cx="${MAP_CX}" cy="${MAP_CY}" r="3.2" fill="#0d9f6e" opacity="0.7" />
            <text x="${MAP_CX}" y="${(MAP_CY - coreRy - 6).toFixed(1)}" text-anchor="middle" class="fp-ring-label fp-ring-core">
              CORE 1.0× (≤ ${(zone.core_radius_m / 1000).toFixed(1)} KM)
            </text>
            <text x="${MAP_CX}" y="${(MAP_CY - outerRy - 6).toFixed(1)}" text-anchor="middle" class="fp-ring-label fp-ring-outer">
              OUTER ${outerMult}× (≤ ${(zone.outer_radius_m / 1000).toFixed(1)} KM)
            </text>
          </g>

          <!-- Supplier -> Destination Hub distance trunk -->
          <g>
            <line
              x1="${MAP_ORIGIN_X}"
              y1="${MAP_ORIGIN_Y}"
              x2="${MAP_CX}"
              y2="${MAP_CY}"
              stroke="#1e2421"
              stroke-width="1.35"
              stroke-dasharray="4 4"
              opacity="0.45"
            />
            <g transform="translate(${trunkMidX - 42}, ${trunkMidY - 12})">
              <rect width="84" height="20" rx="10" fill="rgba(255,255,255,0.95)" stroke="rgba(30,36,33,0.22)" />
              <text x="42" y="13.5" text-anchor="middle" class="fp-pill-text">↔ ${escapeHtml(corridorDistLabel)}</text>
            </g>
          </g>

          <!-- Corridor delivery path -->
          ${
            pathPoints.length > 1
              ? `<polyline points="${pathPoints.join(' ')}" fill="none" stroke="#0d9f6e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity="0.85" />`
              : ''
          }

          <!-- Supplier Origin marker -->
          <g>
            <circle cx="${MAP_ORIGIN_X}" cy="${MAP_ORIGIN_Y}" r="6.5" fill="#1e2421" stroke="#f4f2ed" stroke-width="2" />
            <g transform="translate(${MAP_ORIGIN_X - 44}, ${MAP_ORIGIN_Y + 14})">
              <rect width="106" height="20" rx="3" fill="rgba(255,255,255,0.94)" stroke="rgba(30,36,33,0.22)" />
              <text x="8" y="13.5" class="fp-pill-text">Supplier · Pickup</text>
            </g>
          </g>

          <!-- Real on-chain Buyer Stash cubes -->
          ${buyersSvg}

          <!-- Interactive picked pin (when Pooling) -->
          ${
            stash?.status === 'Pooling'
              ? `
                <g pointer-events="none">
                  <circle cx="${pickX.toFixed(1)}" cy="${pickY.toFixed(1)}" r="14" fill="${pickColor}" opacity="0.16" />
                  <circle cx="${pickX.toFixed(1)}" cy="${pickY.toFixed(1)}" r="6.5" fill="#f4f2ed" stroke="${pickColor}" stroke-width="2.8" />
                </g>
              `
              : ''
          }

          <!-- Metrics overlay when M mode is active -->
          ${
            state.mapMode === 'M' && stash
              ? `
                <g>
                  <rect x="20" y="18" width="338" height="68" rx="3" fill="rgba(244,242,237,0.94)" stroke="rgba(30,36,33,0.22)" />
                  <text x="32" y="37" class="fp-metric-title">ON-CHAIN GEO-FENCE · STASH #${stash.id}</text>
                  <text x="32" y="55" class="fp-metric-body">Hub (${(zone.lat_e6 / 1e6).toFixed(4)}, ${(zone.lon_e6 / 1e6).toFixed(4)}) · Base $${formatTusdc(stash.rider_base_fee)}</text>
                  <text x="32" y="72" class="fp-metric-body">Escrow balance: $${state.contractBalance !== null ? formatTusdc(state.contractBalance) : '—'} TUSDC</text>
                </g>
              `
              : ''
          }

          <rect width="${MAP_W}" height="${MAP_H}" fill="url(#appVignette)" pointer-events="none" />
        </svg>
        ${quickPinsHtml}
      </div>
    </div>
  `;
}
