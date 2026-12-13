'use client';

/**
 * Wallet-signed buyer actions on the transaction detail page:
 * Fund (approve → fund), Confirm Receipt, and Raise Dispute.
 *
 * Each replaces a former `<form action={serverAction}>` that signed with
 * BUYER_PRIVATE_KEY on the server. The on-chain effect is identical; only the
 * signer moved to the browser.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useBuyerWallet } from '../lib/hooks/use-buyer-wallet';
import { useEscrowAction } from '../lib/hooks/use-escrow-action';
import {
  prepareFund,
  recordFunded,
  prepareConfirmReceipt,
  recordReceiptConfirmed,
  prepareRaiseDispute,
  recordDisputeRaised,
} from '../lib/actions/buyer-actions';
import { WalletBanner, ConnectedAs, TxStatus } from './wallet-ui';
import { formatUsdc } from '../lib/format';

interface BaseProps {
  transactionId: string;
  registeredBuyerWallet: string | null;
}

/**
 * Fund = two sequential wallet prompts: approve the exact amount + fee, then
 * fund. Deliberately not bundled so the buyer sees the spend approval and the
 * transfer as separate decisions.
 */
export function FundAction({
  transactionId,
  registeredBuyerWallet,
  amount,
  fee,
}: BaseProps & { amount: string; fee: string }) {
  const router = useRouter();
  const wallet = useBuyerWallet(registeredBuyerWallet);
  const action = useEscrowAction();

  const total = (BigInt(amount) + BigInt(fee)).toString();

  async function onFund() {
    if (!wallet.address) return;
    await action.run({
      prepare: () => prepareFund({ connectedAddress: wallet.address!, transactionId }),
      // hashes = [approveHash, fundHash]; the fund hash is the one to mirror.
      record: (hashes) =>
        recordFunded({
          connectedAddress: wallet.address!,
          transactionId,
          hash: hashes[hashes.length - 1],
        }),
      onSuccess: () => router.refresh(),
    });
  }

  return (
    <div className="space-y-2">
      <WalletBanner wallet={wallet} />

      <div className="p-3 bg-blue-50 rounded text-xs text-blue-700">
        Funding: {formatUsdc(amount)} + {formatUsdc(fee)} fee = {formatUsdc(total)} total
        <p className="mt-1 text-blue-600">Two signatures: approve, then fund.</p>
      </div>

      <TxStatus state={action} />

      <button
        type="button"
        onClick={onFund}
        disabled={!wallet.canSign || action.isBusy}
        className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 text-white font-medium py-2 px-4 rounded text-sm transition-colors"
      >
        {action.isBusy ? 'Working…' : 'Fund Escrow'}
      </button>

      <ConnectedAs address={wallet.canSign ? wallet.address : null} />
    </div>
  );
}

export function ConfirmReceiptAction({ transactionId, registeredBuyerWallet }: BaseProps) {
  const router = useRouter();
  const wallet = useBuyerWallet(registeredBuyerWallet);
  const action = useEscrowAction();

  async function onConfirm() {
    if (!wallet.address) return;
    await action.run({
      prepare: () => prepareConfirmReceipt({ connectedAddress: wallet.address!, transactionId }),
      record: (hashes) =>
        recordReceiptConfirmed({
          connectedAddress: wallet.address!,
          transactionId,
          hash: hashes[0],
        }),
      onSuccess: () => router.refresh(),
    });
  }

  return (
    <div className="space-y-2">
      <WalletBanner wallet={wallet} />

      <div className="p-3 bg-purple-50 rounded text-xs text-purple-700">
        Tranche 1 released. Confirm receipt to release the remainder to the supplier.
      </div>

      <TxStatus state={action} />

      <button
        type="button"
        onClick={onConfirm}
        disabled={!wallet.canSign || action.isBusy}
        className="w-full bg-green-600 hover:bg-green-700 disabled:bg-gray-300 text-white font-medium py-2 px-4 rounded text-sm transition-colors"
      >
        {action.isBusy ? 'Working…' : 'Confirm Receipt'}
      </button>

      <ConnectedAs address={wallet.canSign ? wallet.address : null} />
    </div>
  );
}

export function RaiseDisputeAction({ transactionId, registeredBuyerWallet }: BaseProps) {
  const router = useRouter();
  const wallet = useBuyerWallet(registeredBuyerWallet);
  const action = useEscrowAction();
  const [reason, setReason] = useState('');

  async function onRaise(e: React.FormEvent) {
    e.preventDefault();
    if (!wallet.address) return;
    await action.run({
      prepare: () => prepareRaiseDispute({ connectedAddress: wallet.address!, transactionId }),
      record: (hashes) =>
        recordDisputeRaised({
          connectedAddress: wallet.address!,
          transactionId,
          hash: hashes[0],
          reason,
        }),
      onSuccess: () => router.refresh(),
    });
  }

  return (
    <form onSubmit={onRaise} className="space-y-2 pt-2 border-t border-gray-100 mt-2">
      <WalletBanner wallet={wallet} />

      <div>
        <label className="block text-xs font-medium text-gray-600 mb-1">Dispute reason</label>
        <textarea
          rows={2}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Describe the issue…"
          className="w-full rounded border border-gray-300 px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
        />
      </div>

      <TxStatus state={action} />

      <button
        type="submit"
        disabled={!wallet.canSign || action.isBusy}
        className="w-full bg-red-600 hover:bg-red-700 disabled:bg-gray-300 text-white font-medium py-2 px-4 rounded text-sm transition-colors"
      >
        {action.isBusy ? 'Working…' : 'Raise Dispute'}
      </button>

      <ConnectedAs address={wallet.canSign ? wallet.address : null} />
    </form>
  );
}
