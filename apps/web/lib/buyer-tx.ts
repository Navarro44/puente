/**
 * Shared types for the wallet-signed buyer flow (Phase 2).
 *
 * ── Why a step descriptor rather than raw calldata ───────────────────────────
 * The server prepares WHAT to sign; the browser wallet decides IF and signs it.
 * The server never holds a buyer key.
 *
 * A prepared step is a small discriminated union rather than an encoded
 * `{ to, data }` blob because the client submits through wagmi's
 * `useWriteContract`, which wants `{ address, abi, functionName, args }`. Sending
 * the descriptor instead of the ABI keeps the server→client payload tiny (the
 * Escrow ABI alone is ~15 KB) — the client re-attaches the ABI locally from
 * `@puente/shared` via `toWriteArgs()` in `./buyer-tx-steps`.
 *
 * uint256 values cross the server→client boundary as decimal strings and are
 * converted back to bigint in `toWriteArgs()`.
 */

import type { Address, Hex } from 'viem';

/** A single wallet signature the buyer must produce, in order. */
export type PreparedStep =
  | {
      kind: 'usdcApprove';
      /** USDC token contract. */
      address: Address;
      /** Escrow contract that will pull the funds. */
      spender: Address;
      /** amount + fee, USDC atomic units (6 decimals). */
      amount: string;
      label: string;
    }
  | {
      kind: 'createEscrow';
      /** EscrowFactory proxy. */
      address: Address;
      supplier: Address;
      /** Clean amount the supplier receives, atomic units. */
      amount: string;
      milestones: Array<{ milestoneType: Hex; pct: number }>;
      label: string;
    }
  | { kind: 'fund'; address: Address; escrowId: string; label: string }
  | { kind: 'confirmReceipt'; address: Address; escrowId: string; label: string }
  | { kind: 'raiseDispute'; address: Address; escrowId: string; label: string };

export type PrepareResult =
  | { ok: true; steps: PreparedStep[] }
  | { ok: false; error: string };

/** Returned by the record-* server actions once the chain tx has confirmed. */
export type RecordResult =
  | { ok: true; transactionId: string }
  | { ok: false; error: string };

/** Block explorer link for a confirmed transaction. */
export function basescanTxUrl(hash: string): string {
  return `https://sepolia.basescan.org/tx/${hash}`;
}

/**
 * The exact copy shown when the connected wallet is not the org's registered
 * buyer wallet. Used by both the client gate and the server-side guard so the
 * two never drift.
 */
export function walletMismatchMessage(connected: string): string {
  return (
    `Connected wallet ${connected} is not registered to this organization as a buyer. ` +
    `Register it in /settings/wallets or switch accounts.`
  );
}
