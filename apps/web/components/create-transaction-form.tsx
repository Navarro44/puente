'use client';

/**
 * Wallet-signed replacement for the former server-signed create-transaction form.
 *
 * The server prepares the createEscrow call; MetaMask signs it; the confirmed
 * hash goes back to the server to be mirrored into Supabase. Nothing is written
 * to the database unless the chain accepted the escrow first.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useBuyerWallet } from '../lib/hooks/use-buyer-wallet';
import { useEscrowAction } from '../lib/hooks/use-escrow-action';
import { prepareCreateEscrow, recordCreateEscrow } from '../lib/actions/buyer-actions';
import { WalletBanner, ConnectedAs, TxStatus } from './wallet-ui';

export interface SupplierOption {
  id: string;
  legal_name: string;
  registration_country: string;
  kyb_status: string;
  credentialWarning: string | null;
}

export function CreateTransactionForm({
  suppliers,
  registeredBuyerWallet,
  feeBps,
  fxRate,
  preselectedSupplierId,
}: {
  suppliers: SupplierOption[];
  registeredBuyerWallet: string | null;
  feeBps: number;
  fxRate: number;
  preselectedSupplierId?: string;
}) {
  const router = useRouter();
  const wallet = useBuyerWallet(registeredBuyerWallet);
  const action = useEscrowAction();

  const [supplierId, setSupplierId] = useState(preselectedSupplierId ?? '');
  const [amountUsdc, setAmountUsdc] = useState('');
  const [tranche1Pct, setTranche1Pct] = useState('30');

  const noSuppliers = suppliers.length === 0;
  const disabled = !wallet.canSign || action.isBusy || noSuppliers || !supplierId || !amountUsdc;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!wallet.address) return;

    await action.run({
      prepare: () =>
        prepareCreateEscrow({
          connectedAddress: wallet.address!,
          supplierId,
          amountUsdc,
          tranche1Pct: parseInt(tranche1Pct, 10),
        }),
      record: (hashes) =>
        recordCreateEscrow({ connectedAddress: wallet.address!, hash: hashes[0] }),
      onSuccess: ({ transactionId }) => {
        router.push(`/transactions/${transactionId}`);
        router.refresh();
      },
    });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <WalletBanner wallet={wallet} />

      {/* Supplier selection */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">Supplier</label>
        {noSuppliers ? (
          <p className="text-sm text-gray-400">
            No suppliers registered.{' '}
            <Link href="/suppliers" className="text-blue-600 hover:underline">
              Add a supplier →
            </Link>
          </p>
        ) : (
          <select
            name="supplier_id"
            required
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="" disabled>
              Select a supplier…
            </option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.legal_name} ({s.registration_country}) — KYB: {s.kyb_status}
              </option>
            ))}
          </select>
        )}

        {suppliers.map((s) =>
          s.credentialWarning ? (
            <div
              key={s.id}
              className={`mt-2 p-2 rounded text-xs ${
                s.kyb_status === 'revoked'
                  ? 'bg-red-50 text-red-700 border border-red-200'
                  : 'bg-yellow-50 text-yellow-700 border border-yellow-200'
              }`}
            >
              ⚠ {s.legal_name}: {s.credentialWarning}
            </div>
          ) : null,
        )}
      </div>

      {/* Amount */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">Amount (USDC)</label>
        <input
          name="amount_usdc"
          type="number"
          step="0.01"
          min="1"
          required
          value={amountUsdc}
          onChange={(e) => setAmountUsdc(e.target.value)}
          placeholder="1000.00"
          className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <p className="text-xs text-gray-400 mt-1">
          Clean amount the supplier will receive. Protocol fee of {feeBps / 100}% is added on top
          and charged at funding.
        </p>
      </div>

      {/* Milestone structure */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">Milestone structure</label>
        <select
          name="tranche1_pct"
          value={tranche1Pct}
          onChange={(e) => setTranche1Pct(e.target.value)}
          className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          <option value="30">30% on B/L verification — 70% on receipt (default)</option>
          <option value="50">50% on B/L verification — 50% on receipt</option>
          <option value="20">20% on B/L verification — 80% on receipt</option>
        </select>
      </div>

      {/* Mock FX quote */}
      <div className="bg-gray-50 rounded-md p-4 text-sm space-y-1">
        <p className="font-medium text-gray-700">Mock on-ramp quote</p>
        <p className="text-gray-500">FX rate: 1 MXN = {fxRate} USDC (simulated)</p>
        <p className="text-gray-500">Protocol fee: {feeBps / 100}% on-chain</p>
        <p className="text-gray-400 text-xs mt-1">
          You will be asked to sign the escrow creation in your wallet.
        </p>
      </div>

      <TxStatus state={action} />

      <button
        type="submit"
        disabled={disabled}
        className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 text-white font-medium py-2 px-4 rounded-md text-sm transition-colors"
      >
        {action.isBusy ? 'Working…' : 'Create Transaction →'}
      </button>

      <ConnectedAs address={wallet.canSign ? wallet.address : null} />
    </form>
  );
}
