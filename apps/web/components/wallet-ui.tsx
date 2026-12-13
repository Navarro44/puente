'use client';

/**
 * Shared presentational pieces for the wallet-signed buyer flow:
 *   WalletBanner — connect prompt / mismatch / wrong-network notice
 *   TxStatus     — pending, cancelled, reverted and success feedback
 */

import { basescanTxUrl } from '../lib/buyer-tx';
import { truncateAddress } from '../lib/format';
import type { BuyerWalletState } from '../lib/hooks/use-buyer-wallet';
import type { EscrowActionState } from '../lib/hooks/use-escrow-action';

/**
 * Renders the reason a buyer cannot sign right now, with the matching remedy.
 * Renders nothing once the wallet is connected, registered and on Base Sepolia.
 */
export function WalletBanner({ wallet }: { wallet: BuyerWalletState }) {
  if (wallet.canSign) return null;

  return (
    <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-sm text-amber-800 space-y-2">
      <p>{wallet.message}</p>

      {wallet.status === 'disconnected' && (
        <button
          type="button"
          onClick={wallet.connect}
          disabled={wallet.isConnecting}
          className="bg-amber-600 hover:bg-amber-700 disabled:bg-amber-300 text-white text-xs font-medium py-1.5 px-3 rounded transition-colors"
        >
          {wallet.isConnecting ? 'Connecting…' : 'Connect wallet'}
        </button>
      )}

      {wallet.status === 'wrong-chain' && (
        <button
          type="button"
          onClick={wallet.switchToBaseSepolia}
          className="bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium py-1.5 px-3 rounded transition-colors"
        >
          Switch to Base Sepolia
        </button>
      )}

      {wallet.status === 'mismatch' && (
        <a
          href="/settings/wallets"
          className="inline-block bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium py-1.5 px-3 rounded transition-colors"
        >
          Manage registered wallets →
        </a>
      )}

      {wallet.status === 'no-registered-wallet' && (
        <a
          href="/settings/wallets"
          className="inline-block bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium py-1.5 px-3 rounded transition-colors"
        >
          Register a buyer wallet →
        </a>
      )}
    </div>
  );
}

/** Small green "connected as 0x…" line shown next to an enabled action. */
export function ConnectedAs({ address }: { address: string | null }) {
  if (!address) return null;
  return (
    <p className="text-xs text-gray-400">
      Signing as <span className="font-mono">{truncateAddress(address)}</span>
    </p>
  );
}

export function TxStatus({ state }: { state: EscrowActionState }) {
  const { phase, stepLabel, stepIndex, stepCount, hashes, error } = state;
  if (phase === 'idle') return null;

  const stepSuffix = stepCount > 1 ? ` (${stepIndex} of ${stepCount})` : '';

  if (phase === 'preparing') {
    return <Note tone="info">Preparing transaction…</Note>;
  }

  if (phase === 'awaiting-signature') {
    return (
      <Note tone="info">
        Confirm in your wallet: <span className="font-medium">{stepLabel}</span>
        {stepSuffix}
      </Note>
    );
  }

  if (phase === 'confirming') {
    return (
      <Note tone="info">
        Waiting for confirmation: <span className="font-medium">{stepLabel}</span>
        {stepSuffix}
      </Note>
    );
  }

  if (phase === 'recording') {
    return <Note tone="info">Confirmed on-chain. Recording…</Note>;
  }

  if (phase === 'cancelled') {
    return <Note tone="warn">Action cancelled.</Note>;
  }

  if (phase === 'error') {
    return (
      <Note tone="error">
        <span>{error}</span>
        <TxLinks hashes={hashes} />
      </Note>
    );
  }

  // success
  return (
    <Note tone="success">
      <span>✓ Complete.</span>
      <TxLinks hashes={hashes} />
    </Note>
  );
}

function TxLinks({ hashes }: { hashes: string[] }) {
  if (hashes.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-1 mt-1">
      {hashes.map((h, i) => (
        <a
          key={h}
          href={basescanTxUrl(h)}
          target="_blank"
          rel="noopener noreferrer"
          className="underline font-mono text-xs"
        >
          {hashes.length > 1 ? `tx ${i + 1}: ` : ''}
          {truncateAddress(h)} ↗
        </a>
      ))}
    </span>
  );
}

function Note({
  tone,
  children,
}: {
  tone: 'info' | 'warn' | 'error' | 'success';
  children: React.ReactNode;
}) {
  const cls = {
    info: 'bg-blue-50 border-blue-200 text-blue-700',
    warn: 'bg-yellow-50 border-yellow-200 text-yellow-700',
    error: 'bg-red-50 border-red-200 text-red-700',
    success: 'bg-green-50 border-green-200 text-green-700',
  }[tone];

  return (
    <div className={`p-3 border rounded-md text-xs flex flex-col gap-1 ${cls}`}>{children}</div>
  );
}
