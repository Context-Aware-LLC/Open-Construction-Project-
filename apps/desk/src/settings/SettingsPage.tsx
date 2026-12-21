// The business's own settings, and pairing a phone. Exporting the books is a section too.
import { loadSettings, RANK } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { Problem } from '../problem.tsx';
import { useCtx, useSession } from '../session.tsx';
import { Page } from '../ui/Page.tsx';
import { AppearanceSection } from './Appearance.tsx';
import { BusinessSection, PaymentSection, RatesSection } from './Business.tsx';
import { ExportSection } from './Export.tsx';
import { PhoneSection } from './Phone.tsx';

export function SettingsPage() {
  const ctx = useCtx();
  const { company } = useSession();
  const query = useQuery({ queryKey: ['settings'], queryFn: () => loadSettings(ctx()) });
  return (
    <Page title="Settings">
      {query.error && <Problem error={query.error} retry={() => void query.refetch()} />}
      {query.data === undefined ? (
        query.isPending && <p className="muted">Loading…</p>
      ) : (
        <div className="settings-sections">
          <BusinessSection business={query.data.business} />
          <RatesSection business={query.data.business} />
          <PaymentSection business={query.data.business} />
          <AppearanceSection values={query.data.values} />
          {RANK[company.level] >= RANK.money && <PhoneSection />}
          {RANK[company.level] >= RANK.money && <ExportSection />}
        </div>
      )}
    </Page>
  );
}
