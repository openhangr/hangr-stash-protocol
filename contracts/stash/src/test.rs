#![cfg(test)]

use crate::errors::StashError;
use crate::types::{GeoZone, StashScope, StashStatus};
use crate::{StashContract, StashContractClient};
use p256::ecdsa::signature::hazmat::PrehashSigner;
use p256::ecdsa::{Signature as P256Signature, SigningKey};
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{Address, Bytes, BytesN, Env};

struct Fixture<'a> {
    env: Env,
    client: StashContractClient<'a>,
    token_id: Address,
    token: TokenClient<'a>,
    token_admin: StellarAssetClient<'a>,
    supplier: Address,
    rider: Address,
    distributor: Address,
}

fn setup() -> Fixture<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);

    let contract_id = env.register(StashContract, ());
    let client = StashContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let token_id = sac.address();
    let token = TokenClient::new(&env, &token_id);
    let token_admin = StellarAssetClient::new(&env, &token_id);

    let supplier = Address::generate(&env);
    let rider = Address::generate(&env);
    let distributor = Address::generate(&env);

    // Leak env reference lifetime only in unit test helper via Box? No —
    // soroban_sdk clients hold a cloned Env internally, so construct cleanly below.
    Fixture {
        env,
        client,
        token_id,
        token,
        token_admin,
        supplier,
        rider,
        distributor,
    }
}

/// Nairobi CBD origin zone (~1 km core, 2 km outer).
fn nairobi_cbd_zone() -> GeoZone {
    GeoZone {
        lat_e6: -1_286_389,
        lon_e6: 36_817_223,
        core_radius_m: 1_000,
        outer_radius_m: 2_000,
        outer_fee_bps: 15_000,
    }
}

/// Kilimani destination zone (1 km core, 2 km outer, 1.5x outer weight).
fn kilimani_zone() -> GeoZone {
    GeoZone {
        lat_e6: -1_292_100,
        lon_e6: 36_783_000,
        core_radius_m: 1_000,
        outer_radius_m: 2_000,
        outer_fee_bps: 15_000,
    }
}

#[test]
fn test_create_stash_and_views() {
    let f = setup();
    assert_eq!(f.client.get_stash_count(), 0);
    assert_eq!(f.client.try_get_stash(&1), Err(Ok(StashError::StashNotFound)));

    let id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_000, // 20% distributor, 80% rider
        &700,
        &3,
        &2_000,
        &5_000,
        &5_000,
    );

    assert_eq!(id, 1);
    assert_eq!(f.client.get_stash_count(), 1);

    let stash = f.client.get_stash(&1);
    assert_eq!(stash.id, 1);
    assert_eq!(stash.scope, StashScope::CrossWard);
    assert_eq!(stash.status, StashStatus::Pooling);
    assert_eq!(stash.rider_base_fee, 700);
    assert_eq!(stash.max_buyers, 3);
    assert_eq!(stash.buyer_count, 0);
}

#[test]
fn test_create_stash_validation_errors() {
    let f = setup();
    let from = nairobi_cbd_zone();
    let to = kilimani_zone();

    // Invalid distributor_bps (> 10_000)
    assert_eq!(
        f.client.try_create_stash(
            &StashScope::CrossWard,
            &f.token_id,
            &from,
            &to,
            &f.supplier,
            &f.rider,
            &f.distributor,
            &10_001,
            &700,
            &3,
            &2_000,
            &5_000,
            &5_000,
        ),
        Err(Ok(StashError::InvalidBps))
    );

    // Invalid rider_base_fee (<= 0)
    assert_eq!(
        f.client.try_create_stash(
            &StashScope::CrossWard,
            &f.token_id,
            &from,
            &to,
            &f.supplier,
            &f.rider,
            &f.distributor,
            &2_000,
            &0,
            &3,
            &2_000,
            &5_000,
            &5_000,
        ),
        Err(Ok(StashError::InvalidAmount))
    );

    // Invalid max_buyers (0)
    assert_eq!(
        f.client.try_create_stash(
            &StashScope::CrossWard,
            &f.token_id,
            &from,
            &to,
            &f.supplier,
            &f.rider,
            &f.distributor,
            &2_000,
            &700,
            &0,
            &2_000,
            &5_000,
            &5_000,
        ),
        Err(Ok(StashError::InvalidMaxBuyers))
    );

    // Invalid deadlines (pooling <= now, or delivery <= pooling)
    assert_eq!(
        f.client.try_create_stash(
            &StashScope::CrossWard,
            &f.token_id,
            &from,
            &to,
            &f.supplier,
            &f.rider,
            &f.distributor,
            &2_000,
            &700,
            &3,
            &1_000, // == now
            &5_000,
            &5_000,
        ),
        Err(Ok(StashError::InvalidDeadlines))
    );
    assert_eq!(
        f.client.try_create_stash(
            &StashScope::CrossWard,
            &f.token_id,
            &from,
            &to,
            &f.supplier,
            &f.rider,
            &f.distributor,
            &2_000,
            &700,
            &3,
            &2_000,
            &2_000, // == pooling
            &5_000,
        ),
        Err(Ok(StashError::InvalidDeadlines))
    );
    assert_eq!(
        f.client.try_create_stash(
            &StashScope::CrossWard,
            &f.token_id,
            &from,
            &to,
            &f.supplier,
            &f.rider,
            &f.distributor,
            &2_000,
            &700,
            &3,
            &2_000,
            &5_000,
            &4_999, // < delivery_deadline
        ),
        Err(Ok(StashError::InvalidDeadlines))
    );

    // Invalid GeoZone (outer < core)
    let bad_zone = GeoZone {
        lat_e6: -1_292_100,
        lon_e6: 36_783_000,
        core_radius_m: 2_000,
        outer_radius_m: 1_000,
        outer_fee_bps: 15_000,
    };
    assert_eq!(
        f.client.try_create_stash(
            &StashScope::CrossWard,
            &f.token_id,
            &from,
            &bad_zone,
            &f.supplier,
            &f.rider,
            &f.distributor,
            &2_000,
            &700,
            &3,
            &2_000,
            &5_000,
            &5_000,
        ),
        Err(Ok(StashError::InvalidGeoZone))
    );
}

#[test]
fn test_geo_rings_auto_lock_and_claim_savings() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_000,
        &700, // 2 core (1.0x) + 1 outer (1.5x) = 3.5x => core=200, core=200, outer=300
        &3,
        &2_000,
        &5_000,
        &5_000,
    );

    let buyer1 = Address::generate(&f.env);
    let buyer2 = Address::generate(&f.env);
    let buyer3 = Address::generate(&f.env);
    let outsider = Address::generate(&f.env);

    for b in [&buyer1, &buyer2, &buyer3, &outsider] {
        f.token_admin.mint(b, &5_000);
    }

    // Outsider ~5.5 km north of Kilimani -> rejected with OutsideGeoFence
    assert_eq!(
        f.client.try_join_and_fund(
            &stash_id,
            &outsider,
            &-1_242_100,
            &36_783_000,
            &1_000,
            &None,
            &None,
        ),
        Err(Ok(StashError::OutsideGeoFence))
    );

    // Quote for Buyer 1 (k=0, Core): 100% of 700 = 700
    assert_eq!(
        f.client.quote_delivery_deposit(&stash_id, &-1_289_100, &36_783_000),
        700
    );

    // Buyer 1: Core (~330 m from Kilimani center)
    let s1 = f.client.join_and_fund(
        &stash_id,
        &buyer1,
        &-1_289_100,
        &36_783_000,
        &1_000,
        &None,
        &None,
    );
    assert_eq!(s1, StashStatus::Pooling);

    // Duplicate join rejected
    assert_eq!(
        f.client.try_join_and_fund(
            &stash_id,
            &buyer1,
            &-1_289_100,
            &36_783_000,
            &1_000,
            &None,
            &None,
        ),
        Err(Ok(StashError::BuyerAlreadyJoined))
    );

    // Quote for Buyer 2 (k=1, Core): 75% of 700 = 525
    assert_eq!(
        f.client.quote_delivery_deposit(&stash_id, &-1_292_100, &36_788_000),
        525
    );

    // Buyer 2: Core (~555 m east)
    let s2 = f.client.join_and_fund(
        &stash_id,
        &buyer2,
        &-1_292_100,
        &36_788_000,
        &1_200,
        &None,
        &None,
    );
    assert_eq!(s2, StashStatus::Pooling);

    // Quote for Buyer 3 (k=2, Outer 1.5x): 60% * 1.5 = 90% of 700 = 630
    assert_eq!(
        f.client.quote_delivery_deposit(&stash_id, &-1_278_100, &36_783_000),
        630
    );

    // Buyer 3: Outer ring (~1.55 km north -> between 1km core and 2km outer)
    // Reaches max_buyers=3 -> auto-locks!
    let s3 = f.client.join_and_fund(
        &stash_id,
        &buyer3,
        &-1_278_100,
        &36_783_000,
        &800,
        &None,
        &None,
    );
    assert_eq!(s3, StashStatus::Locked);

    let stash = f.client.get_stash(&stash_id);
    assert_eq!(stash.status, StashStatus::Locked);
    assert_eq!(stash.total_goods, 3_000);
    assert_eq!(stash.total_delivery_deposited, 700 + 525 + 630);

    let leg1 = f.client.get_buyer_leg(&stash_id, &buyer1);
    let leg2 = f.client.get_buyer_leg(&stash_id, &buyer2);
    let leg3 = f.client.get_buyer_leg(&stash_id, &buyer3);
    assert!(!leg1.in_outer_ring);
    assert!(!leg2.in_outer_ring);
    assert!(leg3.in_outer_ring);
    assert_eq!(leg1.delivery_deposit, 700);
    assert_eq!(leg2.delivery_deposit, 525);
    assert_eq!(leg3.delivery_deposit, 630);
    assert_eq!(leg1.actual_delivery_fee, 200);
    assert_eq!(leg2.actual_delivery_fee, 200);
    assert_eq!(leg3.actual_delivery_fee, 300);

    // Claim savings: each buyer gets delivery_deposit - actual_delivery_fee back.
    assert_eq!(f.client.claim_savings(&stash_id, &buyer1), 500);
    assert_eq!(f.client.claim_savings(&stash_id, &buyer2), 325);
    assert_eq!(f.client.claim_savings(&stash_id, &buyer3), 330);

    // Double claim fails.
    assert_eq!(
        f.client.try_claim_savings(&stash_id, &buyer1),
        Err(Ok(StashError::SavingsAlreadyClaimed))
    );

    // Contract now holds exactly total_goods (3_000) + rider_base_fee (700) = 3_700.
    assert_eq!(f.token.balance(&f.client.address), 3_700);
    // Buyer balances: 5_000 - goods - actual_delivery_fee
    assert_eq!(f.token.balance(&buyer1), 5_000 - 1_000 - 200);
    assert_eq!(f.token.balance(&buyer2), 5_000 - 1_200 - 200);
    assert_eq!(f.token.balance(&buyer3), 5_000 - 800 - 300);
}

#[test]
fn test_solo_fallback_lock_after_deadline() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossRegion,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &1_000,
        &700,
        &4,
        &2_000,
        &5_000,
        &5_000,
    );

    let solo_buyer = Address::generate(&f.env);
    f.token_admin.mint(&solo_buyer, &5_000);

    // 1 buyer automatically covers 100% of rider_base_fee = 700
    let status = f.client.join_and_fund(
        &stash_id,
        &solo_buyer,
        &-1_292_100,
        &36_783_000,
        &2_000,
        &None,
        &None,
    );
    assert_eq!(status, StashStatus::Pooling);

    // Cannot lock before pooling_deadline when not full
    assert_eq!(
        f.client.try_lock_stash(&stash_id),
        Err(Ok(StashError::PoolingNotEnded))
    );

    // Advance past pooling_deadline -> permissionless lock succeeds (solo fallback)
    f.env.ledger().set_timestamp(2_001);
    let locked = f.client.lock_stash(&stash_id);
    assert_eq!(locked, StashStatus::Locked);

    let leg0 = f.client.get_buyer_leg(&stash_id, &solo_buyer);
    assert_eq!(leg0.actual_delivery_fee, 700);

    // Solo buyer paid exact rider_base_fee -> NoSavingsToClaim
    assert_eq!(
        f.client.try_claim_savings(&stash_id, &solo_buyer),
        Err(Ok(StashError::NoSavingsToClaim))
    );
}

#[test]
fn test_empty_pool_cancels_after_deadline() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossCountry,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &1_000,
        &700,
        &3,
        &2_000,
        &5_000,
        &5_000,
    );

    let buyer1 = Address::generate(&f.env);
    f.token_admin.mint(&buyer1, &5_000);

    // Advance past pooling_deadline with 0 buyers joined
    f.env.ledger().set_timestamp(2_001);

    // Joining after deadline fails with PoolingClosed
    assert_eq!(
        f.client.try_join_and_fund(
            &stash_id,
            &buyer1,
            &-1_292_100,
            &36_783_000,
            &1_000,
            &None,
            &None,
        ),
        Err(Ok(StashError::PoolingClosed))
    );

    // Permissionless lock transitions empty expired pool to Cancelled
    let status = f.client.lock_stash(&stash_id);
    assert_eq!(status, StashStatus::Cancelled);

    // Quoting on a Cancelled stash fails with InvalidStatus
    assert_eq!(
        f.client.try_quote_delivery_deposit(&stash_id, &-1_292_100, &36_783_000),
        Err(Ok(StashError::InvalidStatus))
    );
}

#[test]
fn test_dynamic_delivery_deposit_curve() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_000,
        &10_000, // Makes bps directly readable as token units
        &8,
        &2_000,
        &5_000,
        &5_000,
    );

    // Core curve: k=0..7 => 10_000, 7_500, 6_000, 5_000, 4_286, 3_750, 3_334, 3_334
    let expected_core: [i128; 8] = [10_000, 7_500, 6_000, 5_000, 4_286, 3_750, 3_334, 3_334];
    // Outer (1.5x, capped at 10_000): 10_000, 10_000, 9_000, 7_500, 6_429, 5_625, 5_001, 5_001
    let expected_outer: [i128; 8] = [10_000, 10_000, 9_000, 7_500, 6_429, 5_625, 5_001, 5_001];

    let core_lat = -1_292_100;
    let core_lon = 36_783_000;
    let outer_lat = -1_278_100; // ~1.55 km north (outer ring)
    let outer_lon = 36_783_000;

    let mut buyers = alloc::vec::Vec::new();
    for k in 0..8 {
        assert_eq!(
            f.client.quote_delivery_deposit(&stash_id, &core_lat, &core_lon),
            expected_core[k]
        );
        assert_eq!(
            f.client.quote_delivery_deposit(&stash_id, &outer_lat, &outer_lon),
            expected_outer[k]
        );

        let b = Address::generate(&f.env);
        f.token_admin.mint(&b, &20_000);
        // Alternate: k=0,1,2,3,4,5,6 Core, k=7 Outer
        let (lat, lon) = if k == 7 {
            (outer_lat, outer_lon)
        } else {
            (core_lat, core_lon)
        };
        f.client.join_and_fund(&stash_id, &b, &lat, &lon, &1_000, &None, &None);
        buyers.push(b);
    }

    // Auto-locked at max_buyers = 8
    let stash = f.client.get_stash(&stash_id);
    assert_eq!(stash.status, StashStatus::Locked);

    let mut sum_actual: i128 = 0;
    for (k, b) in buyers.iter().enumerate() {
        let leg = f.client.get_buyer_leg(&stash_id, b);
        let expected_dep = if k == 7 {
            expected_outer[k]
        } else {
            expected_core[k]
        };
        assert_eq!(leg.delivery_deposit, expected_dep);
        assert!(leg.actual_delivery_fee <= leg.delivery_deposit);
        sum_actual += leg.actual_delivery_fee;

        let savings = f.client.claim_savings(&stash_id, b);
        assert_eq!(savings, leg.delivery_deposit - leg.actual_delivery_fee);
    }

    assert_eq!(sum_actual, 10_000);
    // Contract holds exactly total_goods (8_000) + rider_base_fee (10_000) = 18_000
    assert_eq!(f.token.balance(&f.client.address), 18_000);
}

#[test]
fn test_remainder_dust_distribution_sums_exact() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &1_000,
        &100, // 100 / 3 = 33 rem 1 -> 34, 33, 33
        &3,
        &2_000,
        &5_000,
        &5_000,
    );

    let b1 = Address::generate(&f.env);
    let b2 = Address::generate(&f.env);
    let b3 = Address::generate(&f.env);
    for b in [&b1, &b2, &b3] {
        f.token_admin.mint(b, &1_000);
        f.client
            .join_and_fund(&stash_id, b, &-1_292_100, &36_783_000, &500, &None, &None);
    }

    let stash = f.client.get_stash(&stash_id);
    assert_eq!(stash.status, StashStatus::Locked);
    let f1 = f.client.get_buyer_leg(&stash_id, &b1).actual_delivery_fee;
    let f2 = f.client.get_buyer_leg(&stash_id, &b2).actual_delivery_fee;
    let f3 = f.client.get_buyer_leg(&stash_id, &b3).actual_delivery_fee;
    assert_eq!((f1, f2, f3), (34, 33, 33));
    assert_eq!(f1 + f2 + f3, 100);
}

#[test]
fn test_origin_handover_attest_releases_no_funds() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_000,
        &700,
        &2,
        &2_000,
        &5_000,
        &5_000,
    );

    let b1 = Address::generate(&f.env);
    let b2 = Address::generate(&f.env);
    for b in [&b1, &b2] {
        f.token_admin.mint(b, &5_000);
    }

    // Cannot attest pickup while still Pooling
    assert_eq!(
        f.client.try_attest_origin_handover(&stash_id),
        Err(Ok(StashError::InvalidStatus))
    );

    // Fill stash -> auto-locks (b1 deposits 700, b2 deposits 525 => 1_225 delivery, 2_500 goods)
    f.client
        .join_and_fund(&stash_id, &b1, &-1_292_100, &36_783_000, &1_000, &None, &None);
    let status = f.client
        .join_and_fund(&stash_id, &b2, &-1_292_100, &36_783_000, &1_500, &None, &None);
    assert_eq!(status, StashStatus::Locked);

    // Rider attests pickup -> releases ZERO funds to supplier or rider
    f.client.attest_origin_handover(&stash_id);
    assert!(f.client.get_stash(&stash_id).origin_handover_attested);
    assert_eq!(f.token.balance(&f.supplier), 0);
    assert_eq!(f.token.balance(&f.rider), 0);
    assert_eq!(f.token.balance(&f.distributor), 0);

    // Duplicate pickup attestation fails
    assert_eq!(
        f.client.try_attest_origin_handover(&stash_id),
        Err(Ok(StashError::OriginHandoverAlreadyAttested))
    );

    let stash = f.client.get_stash(&stash_id);
    assert_eq!(stash.status, StashStatus::Locked);
    // Contract still holds full goods (2_500) + delivery deposits (1_225) = 3_725
    assert_eq!(f.token.balance(&f.client.address), 3_725);
}

#[test]
fn test_attest_buyer_delivery_and_errors() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_000,
        &700,
        &2,
        &2_000,
        &5_000,
        &5_000,
    );

    let b1 = Address::generate(&f.env);
    let b2 = Address::generate(&f.env);
    let stranger = Address::generate(&f.env);
    for b in [&b1, &b2] {
        f.token_admin.mint(b, &5_000);
    }

    f.client
        .join_and_fund(&stash_id, &b1, &-1_292_100, &36_783_000, &1_000, &None, &None);

    // Cannot attest while still Pooling
    assert_eq!(
        f.client.try_attest_buyer_delivery(&stash_id, &b1),
        Err(Ok(StashError::InvalidStatus))
    );

    // Second buyer joins -> auto-locks
    f.client
        .join_and_fund(&stash_id, &b2, &-1_292_100, &36_783_000, &1_500, &None, &None);

    // Buyer cannot confirm delivery before rider confirms pickup
    assert_eq!(
        f.client.try_attest_buyer_delivery(&stash_id, &b1),
        Err(Ok(StashError::OriginHandoverNotAttested))
    );

    // Rider confirms pickup (releases 0 funds)
    f.client.attest_origin_handover(&stash_id);
    assert_eq!(f.token.balance(&f.supplier), 0);

    // Unknown buyer fails with BuyerNotFound
    assert_eq!(
        f.client.try_attest_buyer_delivery(&stash_id, &stranger),
        Err(Ok(StashError::BuyerNotFound))
    );

    // Buyer 1 attests delivery -> atomically releases goods (1_000 -> supplier) + freight (350 => rider=280, dist=70)
    assert_eq!(f.client.attest_buyer_delivery(&stash_id, &b1), 1_350);
    let leg1 = f.client.get_buyer_leg(&stash_id, &b1);
    let leg2 = f.client.get_buyer_leg(&stash_id, &b2);
    assert!(leg1.delivered_attested);
    assert!(leg1.delivery_released);
    assert!(!leg2.delivered_attested);
    assert!(!leg2.delivery_released);
    assert_eq!(f.token.balance(&f.supplier), 1_000);
    assert_eq!(f.token.balance(&f.rider), 280);
    assert_eq!(f.token.balance(&f.distributor), 70);

    // Duplicate attestation fails
    assert_eq!(
        f.client.try_attest_buyer_delivery(&stash_id, &b1),
        Err(Ok(StashError::DeliveryAlreadyAttested))
    );
}

#[test]
fn test_happy_path_end_to_end_progressive_settlement() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_000, // 20% distributor, 80% rider
        &700,   // 2 core (200 each) + 1 outer (300) = 700
        &3,
        &2_000,
        &5_000,
        &5_000,
    );

    let b1 = Address::generate(&f.env);
    let b2 = Address::generate(&f.env);
    let b3 = Address::generate(&f.env);
    for b in [&b1, &b2, &b3] {
        f.token_admin.mint(b, &5_000);
    }

    // Core (700), Core (525), Outer (630) -> auto-locks
    f.client
        .join_and_fund(&stash_id, &b1, &-1_289_100, &36_783_000, &1_000, &None, &None);
    f.client
        .join_and_fund(&stash_id, &b2, &-1_292_100, &36_788_000, &1_200, &None, &None);
    assert_eq!(
        f.client
            .join_and_fund(&stash_id, &b3, &-1_278_100, &36_783_000, &800, &None, &None),
        StashStatus::Locked
    );

    // Buyers claim delivery savings immediately upon lock
    assert_eq!(f.client.claim_savings(&stash_id, &b1), 500);
    assert_eq!(f.client.claim_savings(&stash_id, &b2), 325);
    assert_eq!(f.client.claim_savings(&stash_id, &b3), 330);

    // Pickup: rider attests -> releases ZERO funds; unlocks buyer delivery confirmations
    f.client.attest_origin_handover(&stash_id);
    assert_eq!(f.token.balance(&f.supplier), 0);

    // Buyer 1 receives -> auto-releases goods (1_000 -> supplier) + freight (200 => rider=160, dist=40)
    assert_eq!(f.client.attest_buyer_delivery(&stash_id, &b1), 1_200);
    assert_eq!(f.token.balance(&f.supplier), 1_000);
    assert_eq!(f.token.balance(&f.rider), 160);
    assert_eq!(f.token.balance(&f.distributor), 40);
    assert_eq!(f.client.get_stash(&stash_id).status, StashStatus::Locked);

    // Buyer 2 receives -> auto-releases goods (1_200 -> supplier) + freight (200 => rider+=160, dist+=40)
    assert_eq!(f.client.attest_buyer_delivery(&stash_id, &b2), 1_400);
    assert_eq!(f.token.balance(&f.supplier), 2_200);
    assert_eq!(f.token.balance(&f.rider), 320);
    assert_eq!(f.token.balance(&f.distributor), 80);
    assert_eq!(f.client.get_stash(&stash_id).status, StashStatus::Locked);

    // Buyer 3 (outer) receives -> auto-releases goods (800 -> supplier) + freight (300 => rider+=240, dist+=60) -> Completed!
    assert_eq!(f.client.attest_buyer_delivery(&stash_id, &b3), 1_100);
    assert_eq!(f.token.balance(&f.supplier), 3_000);
    assert_eq!(f.token.balance(&f.rider), 560);
    assert_eq!(f.token.balance(&f.distributor), 140);
    assert_eq!(f.client.get_stash(&stash_id).status, StashStatus::Completed);

    // Ephemeral escrow is completely drained to 0
    assert_eq!(f.token.balance(&f.client.address), 0);
}

#[test]
fn test_solo_fallback_end_to_end() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossRegion,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &1_000, // 10% distributor, 90% rider
        &700,
        &4,
        &2_000,
        &5_000,
        &5_000,
    );

    let solo = Address::generate(&f.env);
    f.token_admin.mint(&solo, &5_000);

    f.client
        .join_and_fund(&stash_id, &solo, &-1_292_100, &36_783_000, &2_000, &None, &None);

    // Advance past pooling_deadline -> solo lock
    f.env.ledger().set_timestamp(2_001);
    assert_eq!(f.client.lock_stash(&stash_id), StashStatus::Locked);

    // Buyer cannot confirm delivery before pickup
    assert_eq!(
        f.client.try_attest_buyer_delivery(&stash_id, &solo),
        Err(Ok(StashError::OriginHandoverNotAttested))
    );

    // Rider confirms pickup (0 released)
    f.client.attest_origin_handover(&stash_id);
    assert_eq!(f.token.balance(&f.supplier), 0);

    // Solo buyer confirms delivery -> releases goods (2_000) + freight (700) and completes stash
    assert_eq!(f.client.attest_buyer_delivery(&stash_id, &solo), 2_700);
    assert_eq!(f.token.balance(&f.supplier), 2_000);
    assert_eq!(f.token.balance(&f.rider), 630);
    assert_eq!(f.token.balance(&f.distributor), 70);
    assert_eq!(f.client.get_stash(&stash_id).status, StashStatus::Completed);
    assert_eq!(f.token.balance(&f.client.address), 0);
}

#[test]
fn test_locked_zero_releases_refund_after_deadline() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_000,
        &600,
        &2,
        &2_000,
        &5_000,
        &5_000,
    );

    let b1 = Address::generate(&f.env);
    let b2 = Address::generate(&f.env);
    f.token_admin.mint(&b1, &5_000);
    f.token_admin.mint(&b2, &5_000);

    // Both core -> deposits 600 and 450; actual_delivery_fee = 300 each; savings = 300 and 150
    f.client
        .join_and_fund(&stash_id, &b1, &-1_292_100, &36_783_000, &1_000, &None, &None);
    f.client
        .join_and_fund(&stash_id, &b2, &-1_292_100, &36_783_000, &1_200, &None, &None);

    // Even if rider confirmed pickup, zero buyer deliveries means 0 funds released
    f.client.attest_origin_handover(&stash_id);

    // Buyer 1 claims savings before delivery_deadline; Buyer 2 does not
    assert_eq!(f.client.claim_savings(&stash_id, &b1), 300);

    // Refund before delivery_deadline fails
    assert_eq!(
        f.client.try_claim_refund(&stash_id, &b1),
        Err(Ok(StashError::DeliveryDeadlineNotPassed))
    );

    // Advance past delivery_deadline with ZERO buyer deliveries -> Cancelled (100% refundable)
    f.env.ledger().set_timestamp(5_001);
    assert_eq!(f.client.claim_refund(&stash_id, &b1), 1_300); // 1_000 goods + 300 actual fee
    assert_eq!(f.client.get_stash(&stash_id).status, StashStatus::Cancelled);
    assert_eq!(f.client.claim_refund(&stash_id, &b2), 1_650); // 1_200 goods + 450 full deposit

    // Double refund rejected
    assert_eq!(
        f.client.try_claim_refund(&stash_id, &b1),
        Err(Ok(StashError::AlreadyRefunded))
    );

    assert_eq!(f.token.balance(&f.supplier), 0);
    assert_eq!(f.token.balance(&f.rider), 0);
    assert_eq!(f.token.balance(&b1), 5_000);
    assert_eq!(f.token.balance(&b2), 5_000);
    assert_eq!(f.token.balance(&f.client.address), 0);
}

#[test]
fn test_partially_settled_refund_preserves_cleared_legs() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_000,
        &700, // b1=200, b2=200, b3(outer)=300
        &3,
        &2_000,
        &5_000,
        &5_000,
    );

    let b1 = Address::generate(&f.env);
    let b2 = Address::generate(&f.env);
    let b3 = Address::generate(&f.env);
    for b in [&b1, &b2, &b3] {
        f.token_admin.mint(b, &5_000);
    }

    f.client
        .join_and_fund(&stash_id, &b1, &-1_289_100, &36_783_000, &1_000, &None, &None);
    f.client
        .join_and_fund(&stash_id, &b2, &-1_292_100, &36_788_000, &1_200, &None, &None);
    f.client
        .join_and_fund(&stash_id, &b3, &-1_278_100, &36_783_000, &800, &None, &None);

    // b1 and b2 claim savings; b3 leaves savings (330) unclaimed
    assert_eq!(f.client.claim_savings(&stash_id, &b1), 500);
    assert_eq!(f.client.claim_savings(&stash_id, &b2), 325);

    // Pickup (0 released) + b1 & b2 deliveries cleared (auto-released); b3 never delivered
    f.client.attest_origin_handover(&stash_id);
    assert_eq!(f.client.attest_buyer_delivery(&stash_id, &b1), 1_200);
    assert_eq!(f.client.attest_buyer_delivery(&stash_id, &b2), 1_400);

    // Advance past delivery_deadline
    f.env.ledger().set_timestamp(5_001);

    // b1 already cleared everything -> NothingToRefund
    assert_eq!(
        f.client.try_claim_refund(&stash_id, &b1),
        Err(Ok(StashError::NothingToRefund))
    );

    // b3 recovers unreleased goods (800) + unreleased delivery fee (300) + unclaimed savings (330) = 1_430
    assert_eq!(f.client.claim_refund(&stash_id, &b3), 1_430);
    assert_eq!(
        f.client.get_stash(&stash_id).status,
        StashStatus::PartiallySettled
    );

    // b3 cannot also claim savings after refund settled them
    assert_eq!(
        f.client.try_claim_savings(&stash_id, &b3),
        Err(Ok(StashError::SavingsAlreadyClaimed))
    );

    // Supplier only paid for delivered buyers (1_000 + 1_200 = 2_200); b3 fully refunded; contract = 0
    assert_eq!(f.token.balance(&f.supplier), 2_200);
    assert_eq!(f.token.balance(&f.rider), 320);
    assert_eq!(f.token.balance(&f.distributor), 80);
    assert_eq!(f.token.balance(&b3), 5_000);
    assert_eq!(f.token.balance(&f.client.address), 0);
}

#[test]
fn test_adversarial_delivery_and_refund_invariants() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_000,
        &600,
        &2,
        &2_000,
        &5_000,
        &5_000,
    );

    let b1 = Address::generate(&f.env);
    let b2 = Address::generate(&f.env);
    f.token_admin.mint(&b1, &5_000);
    f.token_admin.mint(&b2, &5_000);

    f.client
        .join_and_fund(&stash_id, &b1, &-1_292_100, &36_783_000, &1_000, &None, &None);
    f.client
        .join_and_fund(&stash_id, &b2, &-1_292_100, &36_783_000, &1_000, &None, &None);

    // Release delivery before attestation fails
    assert_eq!(
        f.client.try_release_buyer_delivery(&stash_id, &b1),
        Err(Ok(StashError::DeliveryNotAttested))
    );

    // Rider confirms pickup first
    f.client.attest_origin_handover(&stash_id);

    // Attest b1 (auto-releases 1_000 goods + 300 fee = 1_300), then attempt manual release -> DeliveryAlreadyReleased
    assert_eq!(f.client.attest_buyer_delivery(&stash_id, &b1), 1_300);
    assert_eq!(
        f.client.try_release_buyer_delivery(&stash_id, &b1),
        Err(Ok(StashError::DeliveryAlreadyReleased))
    );

    // b2 delivery completes the stash
    assert_eq!(f.client.attest_buyer_delivery(&stash_id, &b2), 1_300);
    assert_eq!(f.client.get_stash(&stash_id).status, StashStatus::Completed);

    // Refund on Completed fails with NothingToRefund
    f.env.ledger().set_timestamp(5_001);
    assert_eq!(
        f.client.try_claim_refund(&stash_id, &b1),
        Err(Ok(StashError::NothingToRefund))
    );
}

fn base64url_encode_32_test(input: &[u8; 32]) -> alloc::string::String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = alloc::string::String::with_capacity(43);
    for i in 0..10 {
        let b0 = input[3 * i];
        let b1 = input[3 * i + 1];
        let b2 = input[3 * i + 2];
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        out.push(TABLE[(b2 & 0x3f) as usize] as char);
    }
    let b0 = input[30];
    let b1 = input[31];
    out.push(TABLE[(b0 >> 2) as usize] as char);
    out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
    out.push(TABLE[((b1 & 0x0f) << 2) as usize] as char);
    out
}

extern crate alloc;

fn build_webauthn_assertion(
    env: &Env,
    signing_key: &SigningKey,
    challenge: &[u8; 32],
    flags: u8,
) -> (Bytes, Bytes, BytesN<64>) {
    // 37-byte authenticatorData: rpIdHash(32) || flags(1) || signCount(4)
    let mut auth_raw = [0u8; 37];
    auth_raw[32] = flags;
    auth_raw[36] = 1;
    let auth_data = Bytes::from_slice(env, &auth_raw);

    let b64 = base64url_encode_32_test(challenge);
    let client_json_str = alloc::format!(
        "{{\"type\":\"webauthn.get\",\"challenge\":\"{}\",\"origin\":\"https://hangr.app\"}}",
        b64
    );
    let client_data_json = Bytes::from_slice(env, client_json_str.as_bytes());

    let client_data_hash = env.crypto().sha256(&client_data_json);
    let mut signed_payload = auth_data.clone();
    signed_payload.extend_from_slice(&client_data_hash.to_array());
    let digest = env.crypto().sha256(&signed_payload);

    let sig: P256Signature = signing_key
        .sign_prehash(&digest.to_array())
        .expect("p256 sign_prehash");
    let low_s_sig = sig.normalize_s().unwrap_or(sig);
    let sig_bytes: [u8; 64] = low_s_sig.to_bytes().into();

    (auth_data, client_data_json, BytesN::from_array(env, &sig_bytes))
}

#[test]
fn test_passkey_webauthn_attestation_and_validation() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_000,
        &600,
        &2,
        &2_000,
        &5_000,
        &5_000,
    );

    let b1 = Address::generate(&f.env);
    let b2 = Address::generate(&f.env);
    f.token_admin.mint(&b1, &5_000);
    f.token_admin.mint(&b2, &5_000);

    // Deterministic P-256 test keypair
    let sk_bytes = [7u8; 32];
    let signing_key = SigningKey::from_bytes(&sk_bytes.into()).unwrap();
    let pk_encoded = signing_key.verifying_key().to_encoded_point(false);
    let pk_arr: [u8; 65] = pk_encoded.as_bytes().try_into().unwrap();
    let passkey_pk = BytesN::from_array(&f.env, &pk_arr);

    // b1 registers passkey, b2 does not
    f.client.join_and_fund(
        &stash_id,
        &b1,
        &-1_292_100,
        &36_783_000,
        &1_000,
        &Some(passkey_pk),
        &None,
    );
    f.client
        .join_and_fund(&stash_id, &b2, &-1_292_100, &36_783_000, &1_000, &None, &None);

    let nonce = 42u64;
    let challenge = f.client.get_passkey_challenge(&stash_id, &b1, &nonce);

    // 0. Passkey delivery before pickup -> OriginHandoverNotAttested
    let (auth_ok, client_ok, sig_ok) =
        build_webauthn_assertion(&f.env, &signing_key, &challenge.to_array(), 0x05);
    assert_eq!(
        f.client.try_attest_buyer_delivery_passkey(
            &stash_id,
            &b1,
            &nonce,
            &auth_ok,
            &client_ok,
            &sig_ok,
        ),
        Err(Ok(StashError::OriginHandoverNotAttested))
    );

    // Rider confirms pickup first (0 released)
    f.client.attest_origin_handover(&stash_id);

    // 1. Buyer without registered passkey -> PasskeyNotRegistered
    assert_eq!(
        f.client.try_attest_buyer_delivery_passkey(
            &stash_id,
            &b2,
            &nonce,
            &auth_ok,
            &client_ok,
            &sig_ok,
        ),
        Err(Ok(StashError::PasskeyNotRegistered))
    );

    // 2. Tampered challenge in clientDataJSON -> InvalidPasskeySignature
    let wrong_challenge = [0xAAu8; 32];
    let (auth_bad, client_bad, sig_bad) =
        build_webauthn_assertion(&f.env, &signing_key, &wrong_challenge, 0x05);
    assert_eq!(
        f.client.try_attest_buyer_delivery_passkey(
            &stash_id,
            &b1,
            &nonce,
            &auth_bad,
            &client_bad,
            &sig_bad,
        ),
        Err(Ok(StashError::InvalidPasskeySignature))
    );

    // 3. Missing UP flag (0x00) -> InvalidPasskeySignature
    let (auth_no_up, client_no_up, sig_no_up) =
        build_webauthn_assertion(&f.env, &signing_key, &challenge.to_array(), 0x00);
    assert_eq!(
        f.client.try_attest_buyer_delivery_passkey(
            &stash_id,
            &b1,
            &nonce,
            &auth_no_up,
            &client_no_up,
            &sig_no_up,
        ),
        Err(Ok(StashError::InvalidPasskeySignature))
    );

    // 4. Valid WebAuthn P-256 signature succeeds and auto-releases goods (1_000 -> supplier) + freight (300 => rider=240, dist=60)!
    assert_eq!(
        f.client.attest_buyer_delivery_passkey(
            &stash_id,
            &b1,
            &nonce,
            &auth_ok,
            &client_ok,
            &sig_ok,
        ),
        1_300
    );
    let leg0 = f.client.get_buyer_leg(&stash_id, &b1);
    assert!(leg0.delivered_attested);
    assert!(leg0.delivery_released);
    assert_eq!(f.token.balance(&f.supplier), 1_000);
    assert_eq!(f.token.balance(&f.rider), 240);
    assert_eq!(f.token.balance(&f.distributor), 60);
    assert_eq!(
        f.client.try_release_buyer_delivery(&stash_id, &b1),
        Err(Ok(StashError::DeliveryAlreadyReleased))
    );

    // 5. Replaying the same attestation fails
    assert_eq!(
        f.client.try_attest_buyer_delivery_passkey(
            &stash_id,
            &b1,
            &nonce,
            &auth_ok,
            &client_ok,
            &sig_ok,
        ),
        Err(Ok(StashError::DeliveryAlreadyAttested))
    );
}

#[test]
fn test_grace_period_and_cutoff_invariants() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_000,
        &600, // 2 core buyers -> actual fee 300 each; deposits 600 and 450
        &2,
        &2_000,
        &5_000, // delivery_deadline
        &6_000, // grace_deadline (+1_000s grace window)
    );

    let b1 = Address::generate(&f.env);
    let b2 = Address::generate(&f.env);
    f.token_admin.mint(&b1, &5_000);
    f.token_admin.mint(&b2, &5_000);

    f.client
        .join_and_fund(&stash_id, &b1, &-1_292_100, &36_783_000, &1_000, &None, &None);
    f.client
        .join_and_fund(&stash_id, &b2, &-1_292_100, &36_783_000, &1_200, &None, &None);

    // Rider attests pickup before delivery_deadline (releases 0 funds)
    f.client.attest_origin_handover(&stash_id);
    assert_eq!(f.token.balance(&f.supplier), 0);

    // Move into grace period: delivery_deadline (5_000) < now (5_500) <= grace_deadline (6_000)
    f.env.ledger().set_timestamp(5_500);

    // 1. Buyer cannot prematurely end the rider's grace period with claim_refund
    assert_eq!(
        f.client.try_claim_refund(&stash_id, &b2),
        Err(Ok(StashError::DeliveryDeadlineNotPassed))
    );

    // 2. Late delivery attestation during grace period SUCCEEDS for b1 and auto-releases 1_000 goods + 300 fee = 1_300!
    assert_eq!(f.client.attest_buyer_delivery(&stash_id, &b1), 1_300);

    // Move past hard cutoff: now (6_001) > grace_deadline (6_000)
    f.env.ledger().set_timestamp(6_001);

    // 3. New attestations after grace_deadline are REJECTED (no indefinite open releases)
    assert_eq!(
        f.client.try_attest_buyer_delivery(&stash_id, &b2),
        Err(Ok(StashError::DeliveryWindowClosed))
    );

    // 4. Unattested buyer b2 claims refund -> transitions stash to PartiallySettled
    //    b2 gets unattested goods (1_200) + unattested delivery (300) + unclaimed savings (150) = 1_650
    assert_eq!(f.client.claim_refund(&stash_id, &b2), 1_650);
    assert_eq!(
        f.client.get_stash(&stash_id).status,
        StashStatus::PartiallySettled
    );

    // 5. b1's delivery savings (600 - 300 = 300) were already auto-claimed on delivery settlement,
    //    so a manual claim_savings fails with SavingsAlreadyClaimed, and b1 cannot refund attested legs.
    assert!(f.client.get_buyer_leg(&stash_id, &b1).savings_claimed);
    assert_eq!(
        f.client.try_claim_savings(&stash_id, &b1),
        Err(Ok(StashError::SavingsAlreadyClaimed))
    );
    assert_eq!(
        f.client.try_claim_refund(&stash_id, &b1),
        Err(Ok(StashError::NothingToRefund))
    );

    // 6. Exact accounting: supplier=1_000 (b1 only), rider=240, distributor=60, b2=5_000 (full refund), contract=0
    assert_eq!(f.token.balance(&f.supplier), 1_000);
    assert_eq!(f.token.balance(&f.rider), 240);
    assert_eq!(f.token.balance(&f.distributor), 60);
    assert_eq!(f.token.balance(&b1), 5_000 - 1_000 - 300);
    assert_eq!(f.token.balance(&b2), 5_000);
    assert_eq!(f.token.balance(&f.client.address), 0);
}

#[test]
fn test_scale_60_buyers_o1_lock_pagination_and_zero_residual() {
    let f = setup();
    let rider_fee: i128 = 60_000_000; // $60.00 in 6-decimal stroops
    let n: u32 = 60;
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_000, // 20% distributor, 80% rider
        &rider_fee,
        &n,
        &2_000,
        &5_000,
        &5_000,
    );

    let core_lat = -1_292_100;
    let core_lon = 36_783_000;
    let outer_lat = -1_278_100; // ~1.55 km north (outer ring)
    let outer_lon = 36_783_000;

    let mut buyers = alloc::vec::Vec::new();
    let mut expected_total_goods: i128 = 0;

    for k in 0..n {
        let b = Address::generate(&f.env);
        let goods: i128 = 10_000_000 + (k as i128) * 100_000; // $10.00 + $0.10 * k
        f.token_admin.mint(&b, &(goods + rider_fee));
        let (lat, lon) = if k % 3 == 2 {
            (outer_lat, outer_lon)
        } else {
            (core_lat, core_lon)
        };
        let status = f
            .client
            .join_and_fund(&stash_id, &b, &lat, &lon, &goods, &None, &None);
        if k + 1 < n {
            assert_eq!(status, StashStatus::Pooling);
        } else {
            assert_eq!(status, StashStatus::Locked);
        }
        expected_total_goods += goods;
        buyers.push(b);
    }

    let stash = f.client.get_stash(&stash_id);
    assert_eq!(stash.status, StashStatus::Locked);
    assert_eq!(stash.buyer_count, n);
    assert_eq!(stash.outer_count, 20);
    assert_eq!(stash.total_goods, expected_total_goods);

    // Verify paginated reads cover all 60 buyers accurately
    let page1 = f.client.get_buyers_page(&stash_id, &0, &25);
    let page2 = f.client.get_buyers_page(&stash_id, &25, &25);
    let page3 = f.client.get_buyers_page(&stash_id, &50, &25);
    assert_eq!(page1.len(), 25);
    assert_eq!(page2.len(), 25);
    assert_eq!(page3.len(), 10);

    let mut sum_actual_fee: i128 = 0;
    for b in &buyers {
        let leg = f.client.get_buyer_leg(&stash_id, b);
        assert!(leg.actual_delivery_fee > 0);
        assert!(leg.actual_delivery_fee <= leg.delivery_deposit);
        sum_actual_fee += leg.actual_delivery_fee;

        let savings = f.client.claim_savings(&stash_id, b);
        assert_eq!(savings, leg.delivery_deposit - leg.actual_delivery_fee);
    }
    // Exact stroop-level conservation: sum(actual_delivery_fee) == rider_base_fee
    assert_eq!(sum_actual_fee, rider_fee);
    assert_eq!(
        f.token.balance(&f.client.address),
        expected_total_goods + rider_fee
    );

    // Pickup (0 funds released) + all 60 buyer deliveries
    f.client.attest_origin_handover(&stash_id);
    assert_eq!(f.token.balance(&f.supplier), 0);

    for b in &buyers {
        f.client.attest_buyer_delivery(&stash_id, b);
    }

    let final_stash = f.client.get_stash(&stash_id);
    assert_eq!(final_stash.status, StashStatus::Completed);
    assert_eq!(final_stash.attested_count, n);
    assert_eq!(final_stash.released_count, n);
    assert_eq!(f.token.balance(&f.supplier), expected_total_goods);
    assert_eq!(
        f.token.balance(&f.rider) + f.token.balance(&f.distributor),
        rider_fee
    );
    // Zero residual stroops in the contract!
    assert_eq!(f.token.balance(&f.client.address), 0);
}

#[test]
fn test_handover_hashlock_claim_delivery_with_code() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_500, // 25% distributor, 75% rider
        &600,
        &2,
        &2_000,
        &5_000,
        &6_000,
    );

    let buyer1 = Address::generate(&f.env);
    let buyer2 = Address::generate(&f.env);
    f.token_admin.mint(&buyer1, &5_000);
    f.token_admin.mint(&buyer2, &5_000);

    // Buyer 1 registers a SHA-256 hashlock commitment; Buyer 2 registers None.
    let secret1 = Bytes::from_slice(&f.env, b"hangr:v1:1:buyer1:7K4M-9P2X");
    let hash1: BytesN<32> = f.env.crypto().sha256(&secret1).to_bytes();

    f.client.join_and_fund(
        &stash_id,
        &buyer1,
        &-1_292_100,
        &36_783_000,
        &1_000,
        &None,
        &Some(hash1.clone()),
    );
    let status = f.client.join_and_fund(
        &stash_id,
        &buyer2,
        &-1_292_100,
        &36_783_000,
        &500,
        &None,
        &None,
    );
    assert_eq!(status, StashStatus::Locked);

    let leg1 = f.client.get_buyer_leg(&stash_id, &buyer1);
    assert_eq!(leg1.handover_hash, Some(hash1));

    // Cannot claim before rider confirms pickup
    assert_eq!(
        f.client
            .try_claim_delivery_with_code(&stash_id, &buyer1, &secret1),
        Err(Ok(StashError::OriginHandoverNotAttested))
    );

    // Rider confirms pickup (0 funds released)
    f.client.attest_origin_handover(&stash_id);
    assert_eq!(f.token.balance(&f.supplier), 0);

    // Wrong code is rejected
    let wrong_secret = Bytes::from_slice(&f.env, b"hangr:v1:1:buyer1:0000-0000");
    assert_eq!(
        f.client
            .try_claim_delivery_with_code(&stash_id, &buyer1, &wrong_secret),
        Err(Ok(StashError::InvalidHandoverCode))
    );

    // Buyer without a registered handover hash is rejected
    assert_eq!(
        f.client
            .try_claim_delivery_with_code(&stash_id, &buyer2, &secret1),
        Err(Ok(StashError::HandoverHashNotRegistered))
    );

    // Rider presents exact buyer1 secret -> atomically pays Supplier + Rider + Distributor
    let released = f
        .client
        .claim_delivery_with_code(&stash_id, &buyer1, &secret1);
    assert_eq!(released, 1_000 + 300); // goods 1000 + actual_delivery_fee 300
    assert_eq!(f.token.balance(&f.supplier), 1_000);
    assert_eq!(f.token.balance(&f.distributor), 75); // 25% of 300
    assert_eq!(f.token.balance(&f.rider), 225); // 75% of 300

    // Replay is rejected
    assert_eq!(
        f.client
            .try_claim_delivery_with_code(&stash_id, &buyer1, &secret1),
        Err(Ok(StashError::DeliveryAlreadyAttested))
    );

    // Buyer 2 confirms via standard wallet -> stash completes (both buyers auto-claimed savings on delivery)
    f.client.attest_buyer_delivery(&stash_id, &buyer2);
    let final_stash = f.client.get_stash(&stash_id);
    assert_eq!(final_stash.status, StashStatus::Completed);
    assert_eq!(f.token.balance(&f.supplier), 1_500);
    assert_eq!(f.token.balance(&f.rider), 450);
    assert_eq!(f.token.balance(&f.distributor), 150);
    assert_eq!(f.token.balance(&buyer1), 5_000 - 1_000 - 300);
    assert_eq!(f.token.balance(&buyer2), 5_000 - 500 - 300);
    assert_eq!(f.token.balance(&f.client.address), 0);
}

#[test]
fn test_create_stash_requires_supplier_auth() {
    let env = Env::default();
    env.ledger().set_timestamp(1_000);
    let contract_id = env.register(StashContract, ());
    let client = StashContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let supplier = Address::generate(&env);
    let rider = Address::generate(&env);
    let distributor = Address::generate(&env);

    // Without auth mocked, create_stash must fail authorization check
    let res = client.try_create_stash(
        &StashScope::CrossWard,
        &sac.address(),
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &supplier,
        &rider,
        &distributor,
        &2_500,
        &600,
        &2,
        &2_000,
        &5_000,
        &5_500,
    );
    assert!(res.is_err());

    // With supplier auth mocked, create_stash succeeds and records supplier auth
    env.mock_all_auths();
    let id = client.create_stash(
        &StashScope::CrossWard,
        &sac.address(),
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &supplier,
        &rider,
        &distributor,
        &2_500,
        &600,
        &2,
        &2_000,
        &5_000,
        &5_500,
    );
    assert_eq!(id, 1);
    let auths = env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, supplier);
}

#[test]
fn test_emits_typed_protocol_events() {
    use soroban_sdk::testutils::Events as _;

    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_500,
        &600,
        &2,
        &2_000,
        &5_000,
        &5_500,
    );
    assert!(!f.env.events().all().events().is_empty());

    let buyer1 = Address::generate(&f.env);
    let buyer2 = Address::generate(&f.env);
    f.token_admin.mint(&buyer1, &5_000);
    f.token_admin.mint(&buyer2, &5_000);

    f.client.join_and_fund(
        &stash_id,
        &buyer1,
        &-1_292_100,
        &36_783_000,
        &1_000,
        &None,
        &None,
    );
    assert!(!f.env.events().all().events().is_empty());

    // Second join auto-locks and emits BuyerJoined + StashLocked
    let status = f.client.join_and_fund(
        &stash_id,
        &buyer2,
        &-1_292_100,
        &36_783_000,
        &1_000,
        &None,
        &None,
    );
    assert_eq!(status, StashStatus::Locked);
    assert!(f.env.events().all().events().len() >= 2);

    // Claim savings emits SavingsClaimed
    let excess = f.client.claim_savings(&stash_id, &buyer1);
    assert!(excess > 0);
    assert!(!f.env.events().all().events().is_empty());

    // Pickup emits OriginHandoverAttested
    f.client.attest_origin_handover(&stash_id);
    assert!(!f.env.events().all().events().is_empty());

    // Delivery emits DeliverySettled
    f.client.attest_buyer_delivery(&stash_id, &buyer1);
    assert!(!f.env.events().all().events().is_empty());
}

#[test]
fn test_claim_savings_is_permissionless() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_000,
        &600, // 2 core buyers -> actual fee 300 each; deposits 600 and 450
        &2,
        &2_000,
        &5_000,
        &5_000,
    );

    let buyer1 = Address::generate(&f.env);
    let buyer2 = Address::generate(&f.env);
    f.token_admin.mint(&buyer1, &5_000);
    f.token_admin.mint(&buyer2, &5_000);

    f.client
        .join_and_fund(&stash_id, &buyer1, &-1_292_100, &36_783_000, &1_000, &None, &None);
    f.client
        .join_and_fund(&stash_id, &buyer2, &-1_292_100, &36_783_000, &1_000, &None, &None);

    // Clear all mocked auths: claim_savings must succeed with zero authorizations
    f.env.mock_auths(&[]);
    assert_eq!(f.client.claim_savings(&stash_id, &buyer1), 300);
    assert!(f.env.auths().is_empty());
    assert_eq!(f.token.balance(&buyer1), 5_000 - 1_000 - 300);
    assert!(f.client.get_buyer_leg(&stash_id, &buyer1).savings_claimed);
}

#[test]
fn test_delivery_settlement_autoclaims_unclaimed_savings() {
    let f = setup();
    let stash_id = f.client.create_stash(
        &StashScope::CrossWard,
        &f.token_id,
        &nairobi_cbd_zone(),
        &kilimani_zone(),
        &f.supplier,
        &f.rider,
        &f.distributor,
        &2_000,
        &700, // 2 core (200 each) + 1 outer (300) = 700
        &3,
        &2_000,
        &5_000,
        &5_000,
    );

    let b1 = Address::generate(&f.env);
    let b2 = Address::generate(&f.env);
    let b3 = Address::generate(&f.env);
    for b in [&b1, &b2, &b3] {
        f.token_admin.mint(b, &5_000);
    }

    let secret3 = Bytes::from_slice(&f.env, b"hangr:v1:1:b3:AUTO-SAVE");
    let hash3: BytesN<32> = f.env.crypto().sha256(&secret3).to_bytes();

    // Deposits: b1=700 (savings 500), b2=525 (savings 325), b3=630 (savings 330)
    f.client
        .join_and_fund(&stash_id, &b1, &-1_289_100, &36_783_000, &1_000, &None, &None);
    f.client
        .join_and_fund(&stash_id, &b2, &-1_292_100, &36_788_000, &1_200, &None, &None);
    f.client.join_and_fund(
        &stash_id,
        &b3,
        &-1_278_100,
        &36_783_000,
        &800,
        &None,
        &Some(hash3),
    );

    // Only b1 manually claims savings before delivery; b2 and b3 do not.
    assert_eq!(f.client.claim_savings(&stash_id, &b1), 500);
    assert_eq!(f.token.balance(&b1), 5_000 - 1_000 - 200);
    assert_eq!(f.token.balance(&b2), 5_000 - 1_200 - 525);
    assert_eq!(f.token.balance(&b3), 5_000 - 800 - 630);

    f.client.attest_origin_handover(&stash_id);

    // b1 delivery settles without double-paying savings
    assert_eq!(f.client.attest_buyer_delivery(&stash_id, &b1), 1_200);
    assert_eq!(f.token.balance(&b1), 5_000 - 1_000 - 200);

    // b2 delivery auto-claims 325 savings back to b2
    assert_eq!(f.client.attest_buyer_delivery(&stash_id, &b2), 1_400);
    assert_eq!(f.token.balance(&b2), 5_000 - 1_200 - 200);
    assert!(f.client.get_buyer_leg(&stash_id, &b2).savings_claimed);
    assert_eq!(
        f.client.try_claim_savings(&stash_id, &b2),
        Err(Ok(StashError::SavingsAlreadyClaimed))
    );

    // b3 delivery via rider handover code auto-claims 330 savings back to b3
    assert_eq!(
        f.client.claim_delivery_with_code(&stash_id, &b3, &secret3),
        1_100
    );
    assert_eq!(f.token.balance(&b3), 5_000 - 800 - 300);
    assert!(f.client.get_buyer_leg(&stash_id, &b3).savings_claimed);
    assert_eq!(
        f.client.try_claim_savings(&stash_id, &b3),
        Err(Ok(StashError::SavingsAlreadyClaimed))
    );

    // All parties settled cleanly and contract balance is 0
    assert_eq!(f.client.get_stash(&stash_id).status, StashStatus::Completed);
    assert_eq!(f.token.balance(&f.supplier), 3_000);
    assert_eq!(f.token.balance(&f.rider), 560);
    assert_eq!(f.token.balance(&f.distributor), 140);
    assert_eq!(f.token.balance(&f.client.address), 0);
}
