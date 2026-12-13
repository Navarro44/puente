'use server';

/**
 * Server-signed transaction actions.
 *
 * ── Phase 2 status ────────────────────────────────────────────────────────────
 * The BUYER actions that used to live here (createTransaction, fundTransaction,
 * confirmReceipt) are gone. They are now prepared server-side and signed in the
 * browser with the buyer's own wallet — see lib/actions/buyer-actions.ts.
 * BUYER_PRIVATE_KEY is no longer read anywhere in this application.
 *
 * What remains is confirmShipment, a SUPPLIER action. It is still server-signed
 * with SUPPLIER_PRIVATE_KEY as a Phase 1 holdover; migrating it to a
 * supplier-held wallet is task P2-3b.
 */

import { redirect } from 'next/navigation';
import { EscrowAbi } from '@puente/shared';
import { createSupabaseServerClient } from '../supabase/server';
import { getServiceClient } from '../supabase/service';
import { publicClient, getSupplierWalletClient } from '../chain';
import { deployment } from '../deployments';
import { blTextToBytes32 } from '../format';

const ESCROW_ADDR = deployment.Escrow.address as `0x${string}`;

async function getAuthUser() {
  const supabase = createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login');
  return user;
}

export async function confirmShipment(formData: FormData) {
  const user = await getAuthUser();
  const txId = formData.get('transaction_id') as string;
  const blText = formData.get('bl_reference') as string;

  if (!blText) {
    redirect(`/transactions/${txId}?error=${encodeURIComponent('B/L reference is required')}`);
  }

  const blRef = blTextToBytes32(blText);
  const db = getServiceClient();

  const { data: tx } = await db.from('transactions').select('escrow_id').eq('id', txId).single();
  if (!tx) redirect('/transactions');

  const supplierWallet = getSupplierWalletClient();

  const shipTx = await supplierWallet.writeContract({
    address: ESCROW_ADDR,
    abi: EscrowAbi,
    functionName: 'confirmShipment',
    args: [BigInt(tx.escrow_id), blRef],
  });
  const shipReceipt = await publicClient.waitForTransactionReceipt({ hash: shipTx });

  // Write bill of lading record
  await db.from('bills_of_lading').insert({
    transaction_id: txId,
    bl_reference: blRef,
    verification_state: 'pending',
  });

  // Update transaction state
  await db
    .from('transactions')
    .update({
      state: 'Shipped',
      shipped_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', txId);

  await db.from('audit_events').insert({
    transaction_id: txId,
    event_type: 'shipment_confirmed',
    actor_address: supplierWallet.account.address,
    actor_user_id: user.id,
    onchain_tx_hash: shipTx,
    block_number: shipReceipt.blockNumber.toString(),
    data: { bl_reference: blRef, bl_text: blText },
  });

  redirect(`/transactions/${txId}`);
}
