#![no_std]

use soroban_sdk::{
    contract, contractimpl, contracttype,
    token::TokenInterface,
    Address, Env, MuxedAddress, String,
};

const DECIMALS: u32 = 6;
const MAX_MINT_PER_CALL: i128 = 1_000_000_000_000; // 1,000,000 TUSDC
const TTL_THRESHOLD: u32 = 100_000;
const TTL_EXTEND_TO: u32 = 500_000;

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Balance(Address),
    Allowance(Address, Address),
}

#[contracttype]
#[derive(Clone)]
pub struct AllowanceValue {
    pub amount: i128,
    pub expiration_ledger: u32,
}

fn read_balance(env: &Env, addr: &Address) -> i128 {
    let key = DataKey::Balance(addr.clone());
    match env.storage().persistent().get::<_, i128>(&key) {
        Some(bal) => {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
            bal
        }
        None => 0,
    }
}

fn write_balance(env: &Env, addr: &Address, amount: i128) {
    let key = DataKey::Balance(addr.clone());
    env.storage().persistent().set(&key, &amount);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn spend_balance(env: &Env, addr: &Address, amount: i128) {
    assert!(amount >= 0, "negative amount");
    let bal = read_balance(env, addr);
    assert!(bal >= amount, "insufficient balance");
    write_balance(env, addr, bal - amount);
}

fn receive_balance(env: &Env, addr: &Address, amount: i128) {
    assert!(amount >= 0, "negative amount");
    let bal = read_balance(env, addr);
    write_balance(env, addr, bal.checked_add(amount).expect("balance overflow"));
}

fn read_allowance(env: &Env, from: &Address, spender: &Address) -> AllowanceValue {
    let key = DataKey::Allowance(from.clone(), spender.clone());
    match env.storage().persistent().get::<_, AllowanceValue>(&key) {
        Some(val) if val.expiration_ledger >= env.ledger().sequence() => val,
        _ => AllowanceValue {
            amount: 0,
            expiration_ledger: 0,
        },
    }
}

fn write_allowance(
    env: &Env,
    from: &Address,
    spender: &Address,
    amount: i128,
    expiration_ledger: u32,
) {
    let key = DataKey::Allowance(from.clone(), spender.clone());
    let val = AllowanceValue {
        amount,
        expiration_ledger,
    };
    env.storage().persistent().set(&key, &val);
    if amount > 0 {
        let live_for = expiration_ledger
            .checked_sub(env.ledger().sequence())
            .expect("expiration in past");
        env.storage().persistent().extend_ttl(&key, live_for, live_for);
    }
}

#[contract]
pub struct TestUsdcContract;

#[contractimpl]
impl TestUsdcContract {
    /// Permissionless testnet faucet mint so judges and demos can self-fund TUSDC.
    pub fn mint(env: Env, to: Address, amount: i128) {
        assert!(amount > 0 && amount <= MAX_MINT_PER_CALL, "invalid mint amount");
        receive_balance(&env, &to, amount);
    }
}

#[contractimpl]
impl TokenInterface for TestUsdcContract {
    fn allowance(env: Env, from: Address, spender: Address) -> i128 {
        read_allowance(&env, &from, &spender).amount
    }

    fn approve(
        env: Env,
        from: Address,
        spender: Address,
        amount: i128,
        expiration_ledger: u32,
    ) {
        from.require_auth();
        assert!(amount >= 0, "negative allowance");
        if amount > 0 {
            assert!(
                expiration_ledger >= env.ledger().sequence(),
                "expiration in past"
            );
        }
        write_allowance(&env, &from, &spender, amount, expiration_ledger);
    }

    fn balance(env: Env, id: Address) -> i128 {
        read_balance(&env, &id)
    }

    fn transfer(env: Env, from: Address, to: MuxedAddress, amount: i128) {
        from.require_auth();
        spend_balance(&env, &from, amount);
        receive_balance(&env, &to.address(), amount);
    }

    fn transfer_from(env: Env, spender: Address, from: Address, to: Address, amount: i128) {
        spender.require_auth();
        let allowance = read_allowance(&env, &from, &spender);
        assert!(allowance.amount >= amount, "insufficient allowance");
        write_allowance(
            &env,
            &from,
            &spender,
            allowance.amount - amount,
            allowance.expiration_ledger,
        );
        spend_balance(&env, &from, amount);
        receive_balance(&env, &to, amount);
    }

    fn burn(env: Env, from: Address, amount: i128) {
        from.require_auth();
        spend_balance(&env, &from, amount);
    }

    fn burn_from(env: Env, spender: Address, from: Address, amount: i128) {
        spender.require_auth();
        let allowance = read_allowance(&env, &from, &spender);
        assert!(allowance.amount >= amount, "insufficient allowance");
        write_allowance(
            &env,
            &from,
            &spender,
            allowance.amount - amount,
            allowance.expiration_ledger,
        );
        spend_balance(&env, &from, amount);
    }

    fn decimals(_env: Env) -> u32 {
        DECIMALS
    }

    fn name(env: Env) -> String {
        String::from_str(&env, "Hangr Test USDC")
    }

    fn symbol(env: Env) -> String {
        String::from_str(&env, "TUSDC")
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::Address as _;

    #[test]
    fn test_mint_and_transfer() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(TestUsdcContract, ());
        let client = TestUsdcContractClient::new(&env, &contract_id);

        let alice = Address::generate(&env);
        let bob = Address::generate(&env);

        assert_eq!(client.decimals(), 6);
        assert_eq!(client.symbol(), String::from_str(&env, "TUSDC"));

        client.mint(&alice, &1_000_000_000);
        assert_eq!(client.balance(&alice), 1_000_000_000);

        client.transfer(&alice, &MuxedAddress::from(bob.clone()), &250_000_000);
        assert_eq!(client.balance(&alice), 750_000_000);
        assert_eq!(client.balance(&bob), 250_000_000);
    }
}
