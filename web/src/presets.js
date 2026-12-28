/**
 * Corridor presets and pure-integer geo-fence math matching contracts/stash/src/geo.rs.
 */

export const CORRIDOR_PRESETS = [
  {
    id: 'cross_ward_nairobi',
    name: 'CrossWard · Gikomba → Kilimani',
    subtitle: 'Nairobi intra-city estate delivery (3 km core / 5 km outer · 1.5x)',
    scope: 'CrossWard',
    from_label: 'Gikomba Market, Nairobi',
    to_label: 'Kilimani Hub, Nairobi',
    from_zone: {
      lat_e6: -1_286_389,
      lon_e6: 36_839_444,
      core_radius_m: 1_500,
      outer_radius_m: 3_000,
      outer_fee_bps: 15_000,
    },
    to_zone: {
      lat_e6: -1_292_066,
      lon_e6: 36_787_222,
      core_radius_m: 3_000,
      outer_radius_m: 5_000,
      outer_fee_bps: 15_000,
    },
    rider_base_fee_tusdc: '60',
    distributor_bps: 2_500,
    max_buyers: 3,
    pooling_offset_sec: 900,   // +15 min
    delivery_offset_sec: 2700, // +45 min
    grace_offset_sec: 3600,    // +60 min
  },
  {
    id: 'cross_region_nakuru',
    name: 'CrossRegion · Nairobi → Nakuru',
    subtitle: 'Inter-county wholesale corridor (10 km core / 20 km outer · 1.5x)',
    scope: 'CrossRegion',
    from_label: 'Nairobi Industrial Area',
    to_label: 'Nakuru CBD Hub',
    from_zone: {
      lat_e6: -1_304_000,
      lon_e6: 36_847_000,
      core_radius_m: 5_000,
      outer_radius_m: 10_000,
      outer_fee_bps: 15_000,
    },
    to_zone: {
      lat_e6: -283_333,
      lon_e6: 36_066_667,
      core_radius_m: 10_000,
      outer_radius_m: 20_000,
      outer_fee_bps: 15_000,
    },
    rider_base_fee_tusdc: '180',
    distributor_bps: 2_000,
    max_buyers: 4,
    pooling_offset_sec: 1800,  // +30 min
    delivery_offset_sec: 5400, // +90 min
    grace_offset_sec: 7200,    // +120 min
  },
  {
    id: 'cross_country_kampala',
    name: 'CrossCountry · Nairobi → Kampala',
    subtitle: 'East Africa cross-border corridor (15 km core / 35 km outer · 1.5x)',
    scope: 'CrossCountry',
    from_label: 'Nairobi Freight Yard',
    to_label: 'Kampala Central Hub',
    from_zone: {
      lat_e6: -1_292_066,
      lon_e6: 36_821_945,
      core_radius_m: 10_000,
      outer_radius_m: 20_000,
      outer_fee_bps: 15_000,
    },
    to_zone: {
      lat_e6: 347_596,
      lon_e6: 32_582_520,
      core_radius_m: 15_000,
      outer_radius_m: 35_000,
      outer_fee_bps: 15_000,
    },
    rider_base_fee_tusdc: '450',
    distributor_bps: 2_500,
    max_buyers: 5,
    pooling_offset_sec: 3600,   // +60 min
    delivery_offset_sec: 10800, // +180 min
    grace_offset_sec: 14400,    // +240 min
  },
  {
    id: 'fast_demo_short',
    name: 'Fast Demo · Short Deadlines (60s / 120s / 180s)',
    subtitle: 'Gikomba → Kilimani with rapid timers for live lock, grace & refund testing',
    scope: 'CrossWard',
    from_label: 'Gikomba Market, Nairobi',
    to_label: 'Kilimani Hub, Nairobi',
    from_zone: {
      lat_e6: -1_286_389,
      lon_e6: 36_839_444,
      core_radius_m: 1_500,
      outer_radius_m: 3_000,
      outer_fee_bps: 15_000,
    },
    to_zone: {
      lat_e6: -1_292_066,
      lon_e6: 36_787_222,
      core_radius_m: 3_000,
      outer_radius_m: 5_000,
      outer_fee_bps: 15_000,
    },
    rider_base_fee_tusdc: '60',
    distributor_bps: 2_500,
    max_buyers: 3,
    pooling_offset_sec: 60,
    delivery_offset_sec: 120,
    grace_offset_sec: 180,
  },
];

// Mirrors COS_E6_TABLE in contracts/stash/src/geo.rs
const COS_E6_TABLE = [
  1_000_000, 984_808, 939_693, 866_025, 766_044,
  642_788, 500_000, 342_020, 173_648, 0,
];

function cosE6(latE6) {
  const absLat = Math.abs(Math.round(latE6));
  const idx = Math.floor(absLat / 10_000_000);
  if (idx >= 9) return 0;
  const rem = absLat % 10_000_000;
  const c0 = COS_E6_TABLE[idx];
  const c1 = COS_E6_TABLE[idx + 1];
  return c0 - Math.floor(((c0 - c1) * rem) / 10_000_000);
}

/**
 * Exact client-side mirror of contracts/stash/src/geo.rs::classify_point.
 * Returns { ring: 'Core' | 'Outer' | 'Outside', distanceM, dxM, dyM }.
 */
export function classifyGeoPoint(zone, latE6, lonE6) {
  const dlatE6 = Math.round(latE6) - Math.round(zone.lat_e6);
  let dlonE6 = Math.round(lonE6) - Math.round(zone.lon_e6);
  if (dlonE6 > 180_000_000) dlonE6 -= 360_000_000;
  if (dlonE6 < -180_000_000) dlonE6 += 360_000_000;

  const cosVal = cosE6(zone.lat_e6);
  const dyMm = Math.trunc((dlatE6 * 111_132) / 1_000);
  const dxMm = Math.trunc((Math.trunc((dlonE6 * 111_320) / 1_000) * cosVal) / 1_000_000);

  const absDyMm = Math.abs(dyMm);
  const absDxMm = Math.abs(dxMm);
  const distSqMm = BigInt(absDyMm) * BigInt(absDyMm) + BigInt(absDxMm) * BigInt(absDxMm);

  const coreMm = BigInt(zone.core_radius_m) * 1_000n;
  const outerMm = BigInt(zone.outer_radius_m) * 1_000n;

  let ring = 'Outside';
  if (distSqMm <= coreMm * coreMm) {
    ring = 'Core';
  } else if (distSqMm <= outerMm * outerMm) {
    ring = 'Outer';
  }

  return {
    ring,
    distanceM: Math.sqrt(dxMm * dxMm + dyMm * dyMm) / 1_000,
    dxM: dxMm / 1_000,
    dyM: dyMm / 1_000,
  };
}

/**
 * Converts a local meter offset (dxM East, dyM North) from zone center into (lat_e6, lon_e6).
 */
export function offsetMetersToCoords(zone, dxM, dyM) {
  const cosRatio = Math.max(0.05, cosE6(zone.lat_e6) / 1_000_000);
  const dlatE6 = Math.round((dyM / 111.132) * 1_000);
  const dlonE6 = Math.round((dxM / (111.320 * cosRatio)) * 1_000);
  return {
    lat_e6: Math.round(zone.lat_e6) + dlatE6,
    lon_e6: Math.round(zone.lon_e6) + dlonE6,
  };
}

/**
 * Generates 3 deterministic test pins (Core, Outer, Outside) scaled to any zone's radii.
 */
export function getSamplePinsForZone(zone) {
  const coreDist = Math.round(zone.core_radius_m * 0.45);
  const outerDist = Math.round((zone.core_radius_m + zone.outer_radius_m) * 0.5);
  const outsideDist = Math.round(zone.outer_radius_m * 1.28);

  return [
    {
      id: 'core',
      label: 'Standard Zone (1.0x)',
      ...offsetMetersToCoords(zone, coreDist * 0.7, coreDist * 0.7),
    },
    {
      id: 'outer',
      label: `Extended Zone (${(zone.outer_fee_bps / 10_000).toFixed(1)}x)`,
      ...offsetMetersToCoords(zone, -outerDist * 0.85, outerDist * 0.52),
    },
    {
      id: 'outside',
      label: 'Outside Area',
      ...offsetMetersToCoords(zone, outsideDist * 0.8, -outsideDist * 0.6),
    },
  ];
}

/**
 * Infers a human-friendly route name (e.g. "Gikomba → Kilimani") from a stash's coordinates.
 */
export function inferRouteName(stash) {
  if (!stash) return 'Group Order';
  const match = CORRIDOR_PRESETS.find((p) => {
    const dToLat = Math.abs(p.to_zone.lat_e6 - stash.to_zone.lat_e6);
    const dToLon = Math.abs(p.to_zone.lon_e6 - stash.to_zone.lon_e6);
    const dFromLat = Math.abs(p.from_zone.lat_e6 - stash.from_zone.lat_e6);
    const dFromLon = Math.abs(p.from_zone.lon_e6 - stash.from_zone.lon_e6);
    return dToLat < 50_000 && dToLon < 50_000 && dFromLat < 50_000 && dFromLon < 50_000;
  });
  if (match) {
    const parts = match.name.split('·');
    if (parts.length > 1) {
      return parts[1].trim().replace(/\s*\(.*\)$/, '');
    }
    return match.name;
  }
  const scopeNames = {
    CrossWard: 'Local Run',
    CrossRegion: 'Regional Run',
    CrossCountry: 'Cross-Border Run',
  };
  return `${scopeNames[stash.scope] || 'Group Run'} #${stash.id}`;
}

export function friendlyScopeLabel(scope) {
  if (scope === 'CrossWard') return 'Local delivery';
  if (scope === 'CrossRegion') return 'Regional delivery';
  if (scope === 'CrossCountry') return 'Cross-border delivery';
  return scope || 'Group delivery';
}
