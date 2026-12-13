import { redirect } from 'next/navigation';
import Link from 'next/link';
import { createSupabaseServerClient } from '../../../../../lib/supabase/server';
import { getServiceClient } from '../../../../../lib/supabase/service';
import { deployment } from '../../../../../lib/deployments';
import {
  CreateTransactionForm,
  type SupplierOption,
} from '../../../../../components/create-transaction-form';

const FX_RATE = 0.053; // 1 MXN = 0.053 USDC (mock on-ramp rate)
const FEE_BPS = deployment.protocolConfig.feeBps;

export default async function NewTransactionPage({
  searchParams,
}: {
  searchParams: { error?: string; supplier_id?: string };
}) {
  const supabase = createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const db = getServiceClient();
  const { data: profile } = await db
    .from('users')
    .select('role, organization_id')
    .eq('id', user.id)
    .single();
  if (!profile) redirect('/onboard');
  if (profile.role !== 'procurement' && profile.role !== 'admin') redirect('/transactions');

  const [{ data: suppliers }, { data: buyerWallet }] = await Promise.all([
    db
      .from('suppliers')
      .select(
        'id, legal_name, registration_country, wallet_address, kyb_status, onchain_credential_hash, onchain_credential_expiry',
      )
      .eq('buyer_organization_id', profile.organization_id)
      .order('legal_name'),
    db
      .from('org_wallets')
      .select('wallet_address')
      .eq('organization_id', profile.organization_id)
      .eq('role', 'buyer')
      .limit(1)
      .maybeSingle(),
  ]);

  const error = searchParams.error;

  // Warn about supplier credential issues
  const credentialWarning = (s: {
    kyb_status: string;
    onchain_credential_hash: string | null;
    onchain_credential_expiry: number | null;
  }): string | null => {
    if (s.kyb_status === 'pending') return 'KYB not yet verified — cannot fund until verified.';
    if (s.kyb_status === 'revoked') return 'KYB credential revoked — cannot create transaction.';
    if (s.kyb_status === 'expired') return 'KYB credential expired — renew before funding.';
    if (!s.onchain_credential_hash) return 'No on-chain credential anchor — verify before funding.';
    const expiry = s.onchain_credential_expiry;
    if (expiry && Number(expiry) > 0 && Number(expiry) < Date.now() / 1000)
      return 'On-chain credential has expired — renew before funding.';
    return null;
  };

  const options: SupplierOption[] = (suppliers ?? []).map((s) => ({
    id: s.id,
    legal_name: s.legal_name,
    registration_country: s.registration_country,
    kyb_status: s.kyb_status,
    credentialWarning: credentialWarning(s),
  }));

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <div className="flex items-center gap-2">
        <Link href="/transactions" className="text-sm text-gray-500 hover:text-gray-700">
          ← Transactions
        </Link>
      </div>

      <div>
        <h1 className="text-2xl font-bold text-gray-900">New Transaction</h1>
        <p className="text-sm text-gray-500 mt-1">
          Creates an on-chain escrow on Base Sepolia using USDC. You sign from your own wallet.
        </p>
      </div>

      <div className="bg-white rounded-xl border border-gray-200 p-6">
        {error && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-md text-sm text-red-700">
            {decodeURIComponent(error)}
          </div>
        )}

        <CreateTransactionForm
          suppliers={options}
          registeredBuyerWallet={buyerWallet?.wallet_address ?? null}
          feeBps={FEE_BPS}
          fxRate={FX_RATE}
          preselectedSupplierId={searchParams.supplier_id}
        />
      </div>
    </div>
  );
}
