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

import {
  AVENUE_V,
  CROSS_U,
  MAP_H,
  MAP_W,
  buildCityBlocksSvg,
  buildRoadsSvg,
  nearestVal,
  screenToUv,
  uvToScreen,
} from '../cityscape.js';

export { MAP_W, MAP_H };
export const MAP_CX = 492;
export const MAP_CY = 266;
export const MAP_MAX_RX = 212;
export const MAP_MAX_RY = 148;

// Supplier pickup sits at the western market avenue intersection
const ORIGIN_UV = { u: 110, v: 282 };
const MAP_ORIGIN = uvToScreen(ORIGIN_UV.u, ORIGIN_UV.v);
const MAP_ORIGIN_X = Math.round(MAP_ORIGIN.x);
const MAP_ORIGIN_Y = Math.round(MAP_ORIGIN.y);

const CACHED_CITY_SVG = buildCityBlocksSvg('ab');
const CACHED_ROADS_SVG = buildRoadsSvg();

/**
 * Builds a road-aligned SVG polyline from Supplier Origin -> Destination Hub
 * following the isometric avenue & cross-street intersections.
 */
function buildTrunkRoadRoute() {
  const hubUv = screenToUv(MAP_CX, MAP_CY);
  const midCrossU = nearestVal(CROSS_U, 255);
  const destAveV = nearestVal(AVENUE_V, hubUv.v);
  const destCrossU = nearestVal(CROSS_U, hubUv.u);

  const waypointsUv = [
    ORIGIN_UV,
    { u: midCrossU, v: ORIGIN_UV.v }, // head east along pickup avenue
    { u: midCrossU, v: destAveV },    // turn north onto main cross-street
    { u: destCrossU, v: destAveV },   // continue east along Landhies/hub avenue
    hubUv,                            // arrive at destination hub
  ];

  const pts = waypointsUv.map((w) => uvToScreen(w.u, w.v));
  const pointsAttr = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  // Place the road-distance badge on the main mid-corridor avenue segment
  const badgePt = {
    x: (pts[2].x + pts[3].x) / 2,
    y: (pts[2].y + pts[3].y) / 2,
  };

  return { pts, pointsAttr, badgePt };
}

/**
 * Builds a 2-segment street-aligned branch from Destination Hub to a buyer drop-off pin
 * (travels along the hub avenue first, then turns down the buyer's cross-street).
 */
function buildLocalRoadBranch(targetX, targetY) {
  const hubUv = screenToUv(MAP_CX, MAP_CY);
  const targetUv = screenToUv(targetX, targetY);
  const corner = uvToScreen(targetUv.u, hubUv.v);
  return `${MAP_CX.toFixed(1)},${MAP_CY.toFixed(1)} ${corner.x.toFixed(1)},${corner.y.toFixed(1)} ${targetX.toFixed(1)},${targetY.toFixed(1)}`;
}

export function renderMapColumn() {
  const stash = state.stash;
  const fromZone = stash?.from_zone || CORRIDOR_PRESETS[0].from_zone;
  const zone = stash?.to_zone || CORRIDOR_PRESETS[0].to_zone;
  const straightDistM = classifyGeoPoint(fromZone, zone.lat_e6, zone.lon_e6).distanceM;
  // Road-network distance estimate (~1.22× urban street grid tortuosity over straight-line)
  const roadDistM = Math.round(straightDistM * 1.22);
  const roadDistLabel = formatDistanceKm(roadDistM);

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
  let readoutHtml = `<strong>${escapeHtml(routeName)}</strong> · ~${roadDistLabel} by road`;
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
    readoutHtml = `<strong>${escapeHtml(routeName)}</strong> (~${roadDistLabel} road) · Pin ${(pickedInfo.distanceM / 1000).toFixed(2)}km (${ringText}) → <strong>${escapeHtml(quoteText)}</strong>`;
  } else if (stash) {
    readoutHtml = `<strong>Stash #${stash.id} · ${escapeHtml(routeName)}</strong> (~${roadDistLabel} road) · ${stash.buyers.length}/${stash.max_buyers} buyers`;
  }

  // Plot real on-chain buyers as Hangr isometric stash cubes + road-aligned branches
  const activePk = getActiveSigner()?.publicKey || null;
  const myEphPk = stash && activePk ? getEphemeralWallet(stash.id, activePk)?.publicKey : null;
  const isMapOversight = Boolean(
    stash && activePk && (activePk === stash.supplier || activePk === stash.distributor || activePk === stash.rider)
  );
  const buyerRoadBranches = [];
  const buyersSvg = (stash?.buyers || [])
    .map((b, idx) => {
      const info = classifyGeoPoint(zone, b.lat_e6, b.lon_e6);
      const bx = Math.max(54, Math.min(MAP_W - 54, MAP_CX + info.dxM * scaleX));
      const by = Math.max(54, Math.min(MAP_H - 54, MAP_CY - info.dyM * scaleY));
      buyerRoadBranches.push(buildLocalRoadBranch(bx, by));
      const topFill = b.in_outer_ring ? '#d97706' : '#0d9f6e';
      const isMe = Boolean(activePk && (activePk === b.buyer || (myEphPk && myEphPk === b.buyer)));
      const label = isMe
        ? `You · $${formatTusdc(b.goods_amount, 0)}`
        : isMapOversight
          ? `${cleanLabel(getKnownLabel(b.buyer), `Buyer ${idx + 1}`)} · $${formatTusdc(b.goods_amount, 0)}`
          : `Neighbor ${idx + 1}`;
      return `
        <g class="fp-buyer-pin" transform="translate(${bx.toFixed(1)}, ${by.toFixed(1)})">
          <polygon points="0,-11 11,-5.5 0,0 -11,-5.5" fill="${topFill}" stroke="#1e2421" stroke-width="1" />
          <polygon points="-11,-5.5 0,0 0,10 -11,4.5" fill="#ffffff" stroke="#1e2421" stroke-width="1" />
          <polygon points="11,-5.5 0,0 0,10 11,4.5" fill="#e2dfd7" stroke="#1e2421" stroke-width="1" />
          <g transform="translate(14, -13)">
            <rect width="124" height="19" rx="3" fill="rgba(255,255,255,0.93)" stroke="${topFill}" stroke-width="${isMe ? '1.5' : '0.9'}" />
            <text x="7" y="13" class="fp-pill-text">${escapeHtml(label)}</text>
          </g>
        </g>
      `;
    })
    .join('');

  // Road-based trunk route from Supplier Origin -> Destination Hub
  const trunkRoute = buildTrunkRoadRoute();
  const activePickBranch =
    stash?.status === 'Pooling' && pickedInfo.ring !== 'Outside'
      ? buildLocalRoadBranch(pickX, pickY)
      : null;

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
              <stop offset="65%" stop-color="#f4f2ed" stop-opacity="0" />
              <stop offset="90%" stop-color="#f4f2ed" stop-opacity="0.82" />
              <stop offset="100%" stop-color="#f4f2ed" stop-opacity="1" />
            </radialGradient>
            <linearGradient id="abTop" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#eae5db" />
              <stop offset="100%" stop-color="#dfd9cd" />
            </linearGradient>
            <linearGradient id="abLeft" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#d2cbbd" />
              <stop offset="100%" stop-color="#c3bba9" />
            </linearGradient>
            <linearGradient id="abRight" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#b9b1a1" />
              <stop offset="100%" stop-color="#a89f8f" />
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

          <rect width="${MAP_W}" height="${MAP_H}" fill="#ede9e0" />

          <!-- Hangr Isometric Street Grid -->
          <g stroke-linecap="round">
            ${CACHED_ROADS_SVG}
          </g>

          <!-- Dense Low-Rise Architectural City Blocks (Hangr style) -->
          <g>
            ${CACHED_CITY_SVG}
          </g>

          <!-- Street labels aligned to avenues -->
          <g class="fp-street-labels" paint-order="stroke" stroke="#f4f2ed" stroke-width="3" stroke-linejoin="round">
            <text x="115" y="182" transform="rotate(-9 115 182)">Haile Selassie Ave</text>
            <text x="385" y="135" transform="rotate(-9 385 135)">Landhies Road</text>
            <text x="208" y="395" transform="rotate(-9 208 395)">Factory Street</text>
            <text x="530" y="92" transform="rotate(-9 530 92)">Ring Road</text>
          </g>

          <!-- Live Geo-Fence Rings -->
          <g>
            <ellipse
              cx="${MAP_CX}"
              cy="${MAP_CY}"
              rx="${outerRx.toFixed(1)}"
              ry="${outerRy.toFixed(1)}"
              fill="rgba(180, 83, 9, 0.04)"
              stroke="rgba(180, 83, 9, 0.44)"
              stroke-width="1.2"
              stroke-dasharray="5 5"
            />
            <ellipse
              cx="${MAP_CX}"
              cy="${MAP_CY}"
              rx="${coreRx.toFixed(1)}"
              ry="${coreRy.toFixed(1)}"
              fill="rgba(13, 159, 110, 0.08)"
              stroke="#0d9f6e"
              stroke-width="1.4"
            />
            <circle cx="${MAP_CX}" cy="${MAP_CY}" r="4.5" fill="#f4f2ed" stroke="#3b82b6" stroke-width="2.2" />
            <text x="${MAP_CX}" y="${(MAP_CY - coreRy - 6).toFixed(1)}" text-anchor="middle" class="fp-ring-label fp-ring-core">
              CORE 1.0× (≤ ${(zone.core_radius_m / 1000).toFixed(1)} KM)
            </text>
            <text x="${MAP_CX}" y="${(MAP_CY - outerRy - 6).toFixed(1)}" text-anchor="middle" class="fp-ring-label fp-ring-outer">
              OUTER ${outerMult}× (≤ ${(zone.outer_radius_m / 1000).toFixed(1)} KM)
            </text>
          </g>

          <!-- Road-based corridor distance route (Supplier -> Hub along street grid) -->
          <g>
            <polyline
              points="${trunkRoute.pointsAttr}"
              fill="none"
              stroke="#ffffff"
              stroke-width="5.5"
              stroke-linecap="round"
              stroke-linejoin="round"
              opacity="0.88"
            />
            <polyline
              points="${trunkRoute.pointsAttr}"
              fill="none"
              stroke="#0d9f6e"
              stroke-width="2.6"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
            ${trunkRoute.pts
              .slice(1, -1)
              .map(
                (p) =>
                  `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.6" fill="#ffffff" stroke="#0d9f6e" stroke-width="1.5" />`
              )
              .join('')}
            <g transform="translate(${(trunkRoute.badgePt.x - 52).toFixed(1)}, ${(trunkRoute.badgePt.y - 24).toFixed(1)})">
              <rect width="104" height="20" rx="10" fill="rgba(255,255,255,0.96)" stroke="#0d9f6e" stroke-width="1.1" />
              <text x="52" y="13.5" text-anchor="middle" class="fp-pill-text">Road ~${escapeHtml(roadDistLabel)}</text>
            </g>
          </g>

          <!-- Local street-aligned branches to on-chain buyer drop-offs -->
          ${buyerRoadBranches
            .map(
              (pts) => `
                <polyline points="${pts}" fill="none" stroke="#ffffff" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" opacity="0.75" />
                <polyline points="${pts}" fill="none" stroke="#0d9f6e" stroke-width="1.7" stroke-dasharray="4 3" stroke-linecap="round" stroke-linejoin="round" opacity="0.88" />
              `
            )
            .join('')}

          <!-- Active pin preview road branch when Pooling -->
          ${
            activePickBranch
              ? `<polyline points="${activePickBranch}" fill="none" stroke="${pickColor}" stroke-width="1.5" stroke-dasharray="3 3" stroke-linecap="round" stroke-linejoin="round" opacity="0.75" />`
              : ''
          }

          <!-- Supplier Origin marker -->
          <g>
            <circle cx="${MAP_ORIGIN_X}" cy="${MAP_ORIGIN_Y}" r="6" fill="#1e2421" stroke="#f4f2ed" stroke-width="2" />
            <g transform="translate(${MAP_ORIGIN_X - 44}, ${MAP_ORIGIN_Y + 13})">
              <rect width="104" height="19" rx="3" fill="rgba(255,255,255,0.94)" stroke="rgba(30,36,33,0.22)" />
              <text x="8" y="13" class="fp-pill-text">Supplier · Pickup</text>
            </g>
          </g>

          <!-- Real on-chain Buyer Stash cubes -->
          ${buyersSvg}

          <!-- Interactive picked pin (when Pooling) -->
          ${
            stash?.status === 'Pooling'
              ? `
                <g pointer-events="none">
                  <circle cx="${pickX.toFixed(1)}" cy="${pickY.toFixed(1)}" r="13" fill="${pickColor}" opacity="0.16" />
                  <circle cx="${pickX.toFixed(1)}" cy="${pickY.toFixed(1)}" r="6" fill="#f4f2ed" stroke="${pickColor}" stroke-width="2.6" />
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
