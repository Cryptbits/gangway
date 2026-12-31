# Gangway

**Withdraw from a Stellar passkey wallet through an anchor. No seed phrase.**

**Live app:** ADD_LIVE_URL (Stellar Testnet)

## The problem

Anchors pay out after they receive a classic Stellar payment with their memo. A passkey smart wallet is a contract, so it can't send one.

## How Gangway solves it

```mermaid
flowchart LR
  W[Passkey wallet] -->|exact amount| R[Single-use relay]
  R -->|payment with memo| A[Anchor]
  R -.->|leftover| W
```

The relay is created in your browser for one withdrawal. The server never holds its key.

## Using it

1. Create a passkey wallet with your fingerprint, face or device PIN
2. Choose an asset and amount, then complete the anchor's form
3. Check the destination, amount and memo, then approve
4. Follow both transactions until the anchor reports completion

## Proof on Testnet

| | |
|---|---|
| Wallet contract | ADD_WALLET_CONTRACT_ID |
| Wallet to relay | ADD_FIRST_TX_HASH |
| Relay to anchor | ADD_SECOND_TX_HASH |

## Built on Stellar

- Soroban smart accounts (Smart Account Kit) with WebAuthn passkeys
- Stellar Asset Contracts
- SEP-1, SEP-24 and SEP-45 for anchor discovery, withdrawal and sign-in

## What is checked

Gangway reads both transactions back from the ledger and compares them with what you approved. A withdrawal shows as complete only when the anchor says so.

## Limits

Testnet only, with test funds. The Smart Account Kit is pre-1.0 and unaudited.

## More

[Architecture](ARCHITECTURE.md) · [Security](SECURITY.md) · [Threat model](docs/threat-model.md) · [Developer setup](AGENTS.md)
