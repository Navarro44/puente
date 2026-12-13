'use client';

/**
 * useEscrowAction — drives one buyer action from prepared steps to a recorded
 * result, prompting the browser wallet for each signature in turn.
 *
 * Flow per action:
 *   prepare() on the server  →  for each step: wallet signs → wait for receipt
 *                            →  record(hashes) on the server
 *
 * Multi-step actions (approve → fund) are driven imperatively with
 * `writeContractAsync` rather than the declarative `useWriteContract` +
 * `useWaitForTransactionReceipt` pair, because step N+1 must not be prompted
 * until step N's receipt has confirmed. Same wagmi primitives, sequenced.
 */

import { useCallback, useState } from 'react';
import { useWriteContract, usePublicClient } from 'wagmi';
import {
  BaseError,
  ContractFunctionRevertedError,
  UserRejectedRequestError,
  type Hex,
} from 'viem';
import type { PrepareResult, RecordResult } from '../buyer-tx';
import { toWriteArgs } from '../buyer-tx-steps';

export type ActionPhase =
  | 'idle'
  | 'preparing'
  | 'awaiting-signature'
  | 'confirming'
  | 'recording'
  | 'success'
  | 'cancelled'
  | 'error';

export interface EscrowActionState {
  phase: ActionPhase;
  /** Label of the step currently being signed/confirmed, e.g. "Approve USDC". */
  stepLabel: string | null;
  /** 1-based index of the current step, and how many there are in total. */
  stepIndex: number;
  stepCount: number;
  /** Hashes of every step that confirmed, in order. */
  hashes: Hex[];
  error: string | null;
  isBusy: boolean;
}

const IDLE: EscrowActionState = {
  phase: 'idle',
  stepLabel: null,
  stepIndex: 0,
  stepCount: 0,
  hashes: [],
  error: null,
  isBusy: false,
};

/**
 * Turn a viem/wagmi failure into user-facing copy.
 *
 * Distinguishes a deliberate wallet rejection (not an error — the user changed
 * their mind) from a contract revert, whose reason string is surfaced verbatim
 * so operators see e.g. "ERC20: transfer amount exceeds allowance".
 */
export function describeTxError(err: unknown): { cancelled: boolean; message: string } {
  if (err instanceof BaseError) {
    const rejection = err.walk((e) => e instanceof UserRejectedRequestError);
    if (rejection) return { cancelled: true, message: 'Action cancelled.' };

    const reverted = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError) {
      const reason =
        reverted.reason ??
        reverted.data?.errorName ??
        reverted.shortMessage ??
        'Transaction reverted.';
      return { cancelled: false, message: `Transaction reverted: ${reason}` };
    }

    return { cancelled: false, message: err.shortMessage || err.message };
  }
  if (err instanceof Error) return { cancelled: false, message: err.message };
  return { cancelled: false, message: String(err) };
}

export function useEscrowAction() {
  const { writeContractAsync } = useWriteContract();
  const publicClient = usePublicClient();
  const [state, setState] = useState<EscrowActionState>(IDLE);

  const reset = useCallback(() => setState(IDLE), []);

  const run = useCallback(
    async (opts: {
      prepare: () => Promise<PrepareResult>;
      record: (hashes: Hex[]) => Promise<RecordResult>;
      onSuccess?: (result: { transactionId: string; hashes: Hex[] }) => void;
    }): Promise<void> => {
      setState({ ...IDLE, phase: 'preparing', isBusy: true });

      try {
        const prepared = await opts.prepare();
        if (!prepared.ok) {
          setState({ ...IDLE, phase: 'error', error: prepared.error });
          return;
        }

        const steps = prepared.steps;
        const hashes: Hex[] = [];

        for (let i = 0; i < steps.length; i++) {
          const step = steps[i];

          setState({
            phase: 'awaiting-signature',
            stepLabel: step.label,
            stepIndex: i + 1,
            stepCount: steps.length,
            hashes: [...hashes],
            error: null,
            isBusy: true,
          });

          const hash = (await writeContractAsync(toWriteArgs(step))) as Hex;

          setState({
            phase: 'confirming',
            stepLabel: step.label,
            stepIndex: i + 1,
            stepCount: steps.length,
            hashes: [...hashes],
            error: null,
            isBusy: true,
          });

          if (!publicClient) throw new Error('No RPC client available.');
          const receipt = await publicClient.waitForTransactionReceipt({ hash });
          if (receipt.status !== 'success') {
            // Reverted after inclusion — no revert data to walk, so report plainly.
            setState({
              phase: 'error',
              stepLabel: step.label,
              stepIndex: i + 1,
              stepCount: steps.length,
              hashes: [...hashes, hash],
              error: `"${step.label}" reverted on-chain.`,
              isBusy: false,
            });
            return;
          }

          hashes.push(hash);
        }

        // Every step confirmed — hand the final hash to the server to mirror.
        setState({
          phase: 'recording',
          stepLabel: null,
          stepIndex: steps.length,
          stepCount: steps.length,
          hashes: [...hashes],
          error: null,
          isBusy: true,
        });

        const recorded = await opts.record(hashes);
        if (!recorded.ok) {
          setState({
            phase: 'error',
            stepLabel: null,
            stepIndex: steps.length,
            stepCount: steps.length,
            hashes: [...hashes],
            // The chain succeeded; only the mirror write failed. Say so — the
            // indexer will reconcile Supabase within one poll cycle regardless.
            error: `On-chain transaction succeeded, but recording it failed: ${recorded.error}`,
            isBusy: false,
          });
          return;
        }

        setState({
          phase: 'success',
          stepLabel: null,
          stepIndex: steps.length,
          stepCount: steps.length,
          hashes: [...hashes],
          error: null,
          isBusy: false,
        });

        opts.onSuccess?.({ transactionId: recorded.transactionId, hashes });
      } catch (err) {
        const { cancelled, message } = describeTxError(err);
        setState({
          ...IDLE,
          phase: cancelled ? 'cancelled' : 'error',
          error: message,
        });
      }
    },
    [writeContractAsync, publicClient],
  );

  return { ...state, run, reset };
}
