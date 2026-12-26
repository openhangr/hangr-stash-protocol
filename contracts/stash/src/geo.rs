use crate::errors::StashError;
use crate::types::GeoZone;

/// 10-degree cosine lookup table scaled by 1_000_000 (0 deg ..= 90 deg).
const COS_E6_TABLE: [i128; 10] = [
    1_000_000, // 0 deg
    984_808,   // 10 deg
    939_693,   // 20 deg
    866_025,   // 30 deg
    766_044,   // 40 deg
    642_788,   // 50 deg
    500_000,   // 60 deg
    342_020,   // 70 deg
    173_648,   // 80 deg
    0,         // 90 deg
];

/// Classification of a buyer's drop-off coordinate relative to a GeoZone.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Ring {
    Core,
    Outer,
}

/// Validates a GeoZone's coordinates, radii, and outer-ring fee multiplier.
pub fn validate_zone(zone: &GeoZone) -> Result<(), StashError> {
    if zone.lat_e6 < -90_000_000 || zone.lat_e6 > 90_000_000 {
        return Err(StashError::InvalidGeoZone);
    }
    if zone.lon_e6 < -180_000_000 || zone.lon_e6 > 180_000_000 {
        return Err(StashError::InvalidGeoZone);
    }
    if zone.core_radius_m == 0 || zone.outer_radius_m < zone.core_radius_m {
        return Err(StashError::InvalidGeoZone);
    }
    if zone.outer_fee_bps < 10_000 {
        return Err(StashError::InvalidGeoZone);
    }
    Ok(())
}

/// Pure-integer piecewise-linear approximation of cos(lat) * 1_000_000.
fn cos_e6(lat_e6: i64) -> i128 {
    let abs_lat = (lat_e6 as i128).abs();
    let idx = (abs_lat / 10_000_000) as usize;
    if idx >= 9 {
        return 0;
    }
    let rem = abs_lat % 10_000_000;
    let c0 = COS_E6_TABLE[idx];
    let c1 = COS_E6_TABLE[idx + 1];
    c0 - ((c0 - c1) * rem) / 10_000_000
}

/// Classifies `(lat_e6, lon_e6)` against `zone` using pure-integer squared
/// millimeter distance (no floating point).
pub fn classify_point(zone: &GeoZone, lat_e6: i64, lon_e6: i64) -> Result<Ring, StashError> {
    if lat_e6 < -90_000_000
        || lat_e6 > 90_000_000
        || lon_e6 < -180_000_000
        || lon_e6 > 180_000_000
    {
        return Err(StashError::OutsideGeoFence);
    }

    let dlat_e6 = (lat_e6 as i128 - zone.lat_e6 as i128).abs();
    let dlon_raw = (lon_e6 as i128 - zone.lon_e6 as i128).abs();
    let dlon_e6 = if dlon_raw > 180_000_000 {
        360_000_000 - dlon_raw
    } else {
        dlon_raw
    };

    // Convert micro-degrees to millimeters:
    // 1 deg lat ~= 111_132 m -> 1e-6 deg ~= 0.111132 m = 111.132 mm
    let dlat_mm = (dlat_e6 * 111_132) / 1_000;
    let dlon_mm = ((dlon_e6 * 111_320) / 1_000) * cos_e6(zone.lat_e6) / 1_000_000;

    let dist_sq_mm = dlat_mm
        .checked_mul(dlat_mm)
        .and_then(|a| dlon_mm.checked_mul(dlon_mm).and_then(|b| a.checked_add(b)))
        .ok_or(StashError::MathOverflow)?;

    let core_mm = (zone.core_radius_m as i128) * 1_000;
    let core_sq_mm = core_mm * core_mm;
    if dist_sq_mm <= core_sq_mm {
        return Ok(Ring::Core);
    }

    let outer_mm = (zone.outer_radius_m as i128) * 1_000;
    let outer_sq_mm = outer_mm * outer_mm;
    if dist_sq_mm <= outer_sq_mm {
        return Ok(Ring::Outer);
    }

    Err(StashError::OutsideGeoFence)
}
