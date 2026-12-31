<div align="center">

<img src="src/app/icon.svg" width="88" alt="Gangway logo">

# Gangway

### Your passkey wallet, connected to the way anchors already get paid

**[Open the live app](https://gang-way.vercel.app)**

</div>

---

## What is Gangway?

Gangway is a web app for withdrawing funds from a Stellar passkey wallet through an anchor.

You create a wallet with your fingerprint, face or device PIN. You choose an asset and amount, give the anchor its payout details, and approve with the same passkey. Gangway handles the payment the anchor is waiting for and shows you the proof on the ledger.

## Why we built it

Passkey wallets make Stellar easier to use. There is no seed phrase to write down or lose.

Getting money out is where it can break. An anchor is the bridge from Stellar to a bank or another payout. Many anchors identify your withdrawal by an ordinary Stellar payment with a memo attached. A passkey wallet is a smart contract, and it cannot send that kind of payment.

So a person can hold funds in an easy, secure wallet and still have no way to cash out through that anchor. Asking them to set up a second wallet with a seed phrase throws away the reason they chose a passkey.

**Gangway closes that gap without asking the anchor to change anything.**

## What you can do

| Feature | What it gives you |
|---|---|
| Passkey wallet | Create or reconnect a smart wallet with your device |
| Sponsored fees | Create a wallet and send from it without paying network fees from your own balance |
| Test funds in one click | Start testing without a terminal or a separate faucet |
| Anchor withdrawal | Enter payout details on the anchor's own page |
| Clear approval | See destination, amount and memo before you approve |
| Recovery | Resume an interrupted withdrawal with a recovery code or encrypted file |
| Return of funds | Send money left in the relay back to your wallet |
| Activity and proof | Review past withdrawals and open each transaction on the explorer |

## How a withdrawal works

```mermaid
sequenceDiagram
  actor You
  participant W as Passkey wallet
  participant R as Single-use relay
  participant A as Anchor
  You->>A: Give payout details
  A-->>You: Destination, amount and memo
  You->>W: Approve with passkey
  W->>R: Exact amount
  R->>A: Classic payment with memo
  A-->>You: Status until completed
```

1. **Request.** The anchor returns the payment instructions for your withdrawal
2. **Protect.** You save a recovery code before any money moves
3. **Approve.** Your passkey authorises the exact amount to a temporary relay account
4. **Pay.** The relay sends the anchor an ordinary payment with the required memo
5. **Verify.** Gangway reads both transactions back from the ledger
6. **Complete.** The withdrawal shows as complete only when the anchor reports it

## Why use a relay?

A Stellar smart wallet can pay some recipients directly by placing a numeric ID inside the destination address. That requires the recipient to use numeric memos and to watch for contract transfers.

| | Direct smart wallet payment | Gangway |
|---|---|---|
| Changes needed by the anchor | Must read contract transfers | None |
| Memo types | Numeric ID only | Text, ID and hash |
| What the anchor receives | A contract transfer | An ordinary Stellar payment |

The relay is a temporary account created in your browser for one withdrawal. It is not a custodian: our server never holds its key, and leftover funds can only return to your wallet.

## Who it is for

- **People with passkey wallets** who want to withdraw without managing a seed phrase
- **Wallet builders** adding cash-out without waiting for every anchor to upgrade
- **Anchors** that want to serve smart wallet users with their current payment system

## Built on Stellar

| Part | Role |
|---|---|
| Soroban smart accounts | The user's wallet |
| WebAuthn passkeys | Approval without a seed phrase |
| Smart Account Kit | Wallet creation and signing |
| Stellar Asset Contracts | Token transfers from the smart wallet |
| SEP-1 | Anchor discovery |
| SEP-45 | Sign-in for smart contract wallets |
| SEP-24 | Hosted withdrawal |

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Interface]
    K[Passkey and relay key]
  end
  subgraph Server
    API[Anchor integration]
    V[Ledger verification]
    F[Fee sponsor]
  end
  UI --> API
  UI --> F
  K --> S[Stellar Testnet]
  API --> A[Anchor]
  V --> S
  F --> S
```

Built with Next.js and TypeScript.

## Security

- Your passkey stays with your device
- The relay key is encrypted in your browser and never sent to the server
- The server contacts only approved anchor hosts
- Payments are checked against the destination, asset, amount and memo you approved
- The fee sponsor pays only for wallet creation and approved token transfers
- Automated tests cover the withdrawal flow and its failure cases

## Verify it on Testnet

| What | Link |
|---|---|
| Wallet contract | (https://stellar.expert/explorer/testnet/contract/CD3GFOPKZS4SXZYV537Y4YTXTBSRFRRJJW4JWCLD3CIGIZ532UZERZX6) |
| Wallet to relay | (https://stellar.expert/explorer/testnet/tx/8c7685b911ae953f70eec76a9026e13b0e78923076d3e44343bb85d6b13c0f0b) |
| Relay to anchor | (https://stellar.expert/explorer/testnet/tx/273f1ea8c611de96c32896fb2620cc448dfa908c5c3729f33855a5a972b62e7a) |

<details>
<summary>Contracts Gangway uses</summary>

Gangway does not include its own contract code. Each wallet is deployed from the Smart Account Kit's published code.

| Contract | Testnet ID |
|---|---|
| Smart account WASM hash | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` |
| WebAuthn verifier | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |
| XLM asset contract | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| USDC asset contract | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| SRT asset contract | `CBZVLMD5DBKIFSVU23WAVMJD25IRUBWCVAXGURPUPMB2CUNFBQN742UV` |

</details>

## Current status

**Working today:** wallet creation, test funds and the full withdrawal against the Stellar test anchor.

**Know the risks:** keys held in a browser are exposed to malicious scripts and extensions. Losing both your browser data and your recovery code can strand funds in a relay.

## License

MIT
