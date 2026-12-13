/**
 * Client-side translation of a server-prepared step into wagmi
 * `useWriteContract` arguments.
 *
 * The ABIs are attached here (in the browser bundle) rather than shipped down
 * from the server with every prepare() call — see the note in ./buyer-tx.
 */

import { EscrowAbi, EscrowFactoryAbi } from '@puente/shared';
import type { PreparedStep } from './buyer-tx';

/** Minimal ERC-20 approve fragment — USDC is an external contract with no ABI in @puente/shared. */
export const USDC_APPROVE_ABI = [
  {
    name: 'approve',
    type: 'function',
    inputs: [
      { name: 'spender', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [{ name: '', type: 'bool' }],
    stateMutability: 'nonpayable',
  },
] as const;

/**
 * Map a prepared step to the shape wagmi's writeContractAsync expects.
 * Decimal strings become bigints here, at the last possible moment.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toWriteArgs(step: PreparedStep): any {
  switch (step.kind) {
    case 'usdcApprove':
      return {
        address: step.address,
        abi: USDC_APPROVE_ABI,
        functionName: 'approve',
        args: [step.spender, BigInt(step.amount)],
      };

    case 'createEscrow':
      return {
        address: step.address,
        abi: EscrowFactoryAbi,
        functionName: 'createEscrow',
        args: [
          step.supplier,
          BigInt(step.amount),
          step.milestones.map((m) => ({
            milestoneType: m.milestoneType,
            pct: BigInt(m.pct),
          })),
        ],
      };

    case 'fund':
      return {
        address: step.address,
        abi: EscrowAbi,
        functionName: 'fund',
        args: [BigInt(step.escrowId)],
      };

    case 'confirmReceipt':
      return {
        address: step.address,
        abi: EscrowAbi,
        functionName: 'confirmReceipt',
        args: [BigInt(step.escrowId)],
      };

    case 'raiseDispute':
      return {
        address: step.address,
        abi: EscrowAbi,
        functionName: 'raiseDispute',
        args: [BigInt(step.escrowId)],
      };
  }
}
