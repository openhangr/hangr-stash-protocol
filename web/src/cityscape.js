// Shared Hangr-style isometric cityscape & street-grid road routing (zero external deps).
// Used by both the live Field Pad app map and the standalone landing page scene.

export const MAP_W = 820;
export const MAP_H = 520;

// Isometric basis vectors matching the Hangr low-angle architectural projection:
//   u-axis (avenues, WSW -> ENE): gentle upward-right slope
//   v-axis (cross-streets, NNW -> SSE): steeper downward-right slope
const UX = 1.0;
const UY = -0.155;
const VX = 0.72;
const VY = 0.56;

// Road grid coordinates in (u, v) street-space
export const AVENUE_V = [88, 178, 282, 384];
export const CROSS_U = [110, 255, 425, 590, 735];

export function uvToScreen(u, v) {
  return {
    x: 40 + u * UX + (v - 200) * VX * 0.42,
    y: 255 + u * UY + (v - 200) * VY * 1.15,
  };
}

export function screenToUv(x, y) {
  const dx = x - 40;
  const dy = y - 255;
  const det = 1 * 0.644 - 0.3024 * -0.155;
  const u = (dx * 0.644 - 0.3024 * dy) / det;
  const v = 200 + (1 * dy - -0.155 * dx) / det;
  return { u, v };
}

export function nearestVal(arr, target) {
  let best = arr[0];
  let bestDist = Math.abs(target - best);
  for (const val of arr) {
    const d = Math.abs(target - val);
    if (d < bestDist) {
      best = val;
      bestDist = d;
    }
  }
  return best;
}

function seededRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function isoBlockSvg(u, v, du, dv, h, isBlue, isHorizon, gradPrefix) {
  const p1 = uvToScreen(u, v);
  const p2 = uvToScreen(u + du, v);
  const p3 = uvToScreen(u + du, v + dv);
  const p4 = uvToScreen(u, v + dv);

  const r1x = p1.x.toFixed(1), r1y = (p1.y - h).toFixed(1);
  const r2x = p2.x.toFixed(1), r2y = (p2.y - h).toFixed(1);
  const r3x = p3.x.toFixed(1), r3y = (p3.y - h).toFixed(1);
  const r4x = p4.x.toFixed(1), r4y = (p4.y - h).toFixed(1);

  const b1x = p1.x.toFixed(1), b1y = p1.y.toFixed(1);
  const b3x = p3.x.toFixed(1), b3y = p3.y.toFixed(1);
  const b4x = p4.x.toFixed(1), b4y = p4.y.toFixed(1);

  const topFill = isBlue ? `url(#${gradPrefix}BlueTop)` : isHorizon ? '#ded9ce' : `url(#${gradPrefix}Top)`;
  const leftFill = isBlue ? `url(#${gradPrefix}BlueLeft)` : isHorizon ? '#cbc5b8' : `url(#${gradPrefix}Left)`;
  const rightFill = isBlue ? `url(#${gradPrefix}BlueRight)` : isHorizon ? '#b8b1a3' : `url(#${gradPrefix}Right)`;
  const stroke = isBlue ? 'rgba(38,58,74,0.22)' : 'rgba(120,112,98,0.22)';

  return {
    sortY: p4.y,
    svg: `
      <g stroke="${stroke}" stroke-width="0.45" stroke-linejoin="round">
        <polygon points="${r1x},${r1y} ${r4x},${r4y} ${b4x},${b4y} ${b1x},${b1y}" fill="${leftFill}" />
        <polygon points="${r4x},${r4y} ${r3x},${r3y} ${b3x},${b3y} ${b4x},${b4y}" fill="${rightFill}" />
        <polygon points="${r1x},${r1y} ${r2x},${r2y} ${r3x},${r3y} ${r4x},${r4y}" fill="${topFill}" />
      </g>
    `,
  };
}

export function buildRoadsSvg() {
  const paths = [];
  for (let i = 0; i < AVENUE_V.length; i++) {
    const v = AVENUE_V[i];
    const a = uvToScreen(-40, v);
    const b = uvToScreen(820, v);
    const sw = i === 1 || i === 2 ? 12 : 9;
    paths.push(
      `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="#f7f5f0" stroke-width="${sw}" />`
    );
    paths.push(
      `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="rgba(165,157,142,0.28)" stroke-width="0.7" stroke-dasharray="6 8" />`
    );
  }
  for (let i = 0; i < CROSS_U.length; i++) {
    const u = CROSS_U[i];
    const a = uvToScreen(u, -20);
    const b = uvToScreen(u, 480);
    const sw = i === 1 || i === 2 ? 10 : 8;
    paths.push(
      `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="#f7f5f0" stroke-width="${sw}" />`
    );
  }
  return paths.join('');
}

export function buildCityBlocksSvg(gradPrefix = 'ab') {
  const rand = seededRand(42071);
  const blocks = [];

  // Far-horizon skyline silhouettes along the top edge
  const horizonTowers = [
    [130, 12, 22, 16, 36, false],
    [175, 8, 28, 18, 48, false],
    [232, 16, 24, 16, 32, false],
    [290, 6, 26, 20, 54, true],
    [348, 12, 32, 18, 42, false],
    [418, 4, 24, 18, 60, true],
    [472, 14, 30, 18, 38, false],
    [535, 10, 26, 16, 46, false],
    [605, 18, 28, 18, 34, true],
    [665, 12, 24, 16, 44, false],
  ];
  for (const [u, v, du, dv, h, isBlue] of horizonTowers) {
    blocks.push(isoBlockSvg(u, v, du, dv, h, isBlue, true, gradPrefix));
  }

  // Dense low-rise city blocks tucked cleanly inside each street-grid cell
  const vBands = [
    [34, 76],
    [102, 164],
    [192, 268],
    [296, 370],
    [398, 456],
  ];
  const uBands = [
    [14, 96],
    [124, 240],
    [270, 410],
    [440, 574],
    [604, 720],
  ];

  // Parallel market stall rows (Muthurwa / Gikomba style)
  const isMarketCell = (ui, vi) => (ui === 1 && vi === 2) || (ui === 2 && vi === 3);

  for (let vi = 0; vi < vBands.length; vi++) {
    const [vMin, vMax] = vBands[vi];
    for (let ui = 0; ui < uBands.length; ui++) {
      const [uMin, uMax] = uBands[ui];

      if (isMarketCell(ui, vi)) {
        const rows = 5;
        const stepU = (uMax - uMin) / rows;
        for (let r = 0; r < rows; r++) {
          const u = uMin + r * stepU + 3;
          const du = Math.max(10, stepU - 9);
          const dv = vMax - vMin - 8;
          const isBlue = ui === 2 && vi === 3 && r === 2;
          blocks.push(isoBlockSvg(u, vMin + 4, du, dv, isBlue ? 9 : 6, isBlue, false, gradPrefix));
        }
        continue;
      }

      const vRows = vMax - vMin > 64 ? 3 : 2;
      const rowH = (vMax - vMin) / vRows;
      for (let vr = 0; vr < vRows; vr++) {
        let curU = uMin + 2;
        const vStart = vMin + vr * rowH + 3;
        const dvMax = Math.max(11, rowH - 7);
        while (curU < uMax - 18) {
          const gap = 5 + rand() * 4;
          const remaining = uMax - curU;
          const du = Math.min(remaining - 2, 18 + rand() * 26);
          if (du < 14) break;
          if (rand() > 0.14) {
            const dv = Math.max(10, dvMax * (0.72 + rand() * 0.28));
            const isBlue = rand() < 0.11;
            const h = isBlue
              ? 12 + rand() * 11
              : vi === 0
                ? 11 + rand() * 14
                : 6 + rand() * 10;
            blocks.push(isoBlockSvg(curU, vStart, du, dv, h, isBlue, false, gradPrefix));
          }
          curU += du + gap;
        }
      }
    }
  }

  blocks.sort((a, b) => a.sortY - b.sortY);
  return blocks.map((b) => b.svg).join('');
}

/**
 * Builds a road-aligned SVG polyline connecting any sequence of screen points
 * along the isometric street grid (avenue first, then cross-street).
 */
export function buildStreetPolyline(screenPoints) {
  if (!screenPoints?.length) return { pts: [], pointsAttr: '' };
  const pts = [screenPoints[0]];
  for (let i = 1; i < screenPoints.length; i++) {
    const prevUv = screenToUv(screenPoints[i - 1].x, screenPoints[i - 1].y);
    const nextUv = screenToUv(screenPoints[i].x, screenPoints[i].y);
    const corner = uvToScreen(nextUv.u, prevUv.v);
    pts.push(corner, screenPoints[i]);
  }
  const pointsAttr = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  return { pts, pointsAttr };
}
