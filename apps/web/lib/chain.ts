/**
 * Server-side chain clients.
 *
 * publicClient — read-only; used by server actions to read escrow state and to
 * re-read receipts that the browser wallet submitted.
 *
 * makeWalletClient — server-side signing. As of Phase 2 the BUYER no longer
 * signs here: buyer actions are signed in the browser via wagmi
 * (lib/actions/buyer-actions.ts prepares, the wallet signs). The helper is kept
 * for the signers that legitimately remain server-side:
 *   • supplier   — pending migration in P2-3b
 *   • arbitrator — stays server-side until KMS
 * The oracle signs from its own process (apps/oracle), not here.
 *
 * There is deliberately no getBuyerWalletClient(): a buyer key must never be
 * readable by this application again.
 */

import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';

const RPC_URL = process.env.BASE_SEPOLIA_RPC_URL ?? 'https://sepolia.base.org';

export const publicClient = createPublicClient({
  chain: baseSepolia,
  transport: http(RPC_URL),
});

function makeWalletClient(envKey: string, label: string) {
  const key = process.env[envKey];
  if (!key) throw new Error(`${envKey} is not set — required for ${label}`);
  return createWalletClient({
    account: privateKeyToAccount(key as `0x${string}`),
    chain: baseSepolia,
    transport: http(RPC_URL),
  });
}

export const getSupplierWalletClient = () =>
  makeWalletClient('SUPPLIER_PRIVATE_KEY', 'supplier on-chain actions');

export const getArbitratorWalletClient = () =>
  makeWalletClient('ARBITRATOR_PRIVATE_KEY', 'arbitrator dispute resolution');
