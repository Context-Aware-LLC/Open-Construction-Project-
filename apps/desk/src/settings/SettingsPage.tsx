// The business's own settings. Pairing a phone and exporting the books join
// this page as sections.
import { loadSettings } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { Problem } from '../problem.tsx';
import { useCtx } from '../session.tsx';
import { Page } from '../ui/Page.tsx';
import { AppearanceSection } from './Appearance.tsx';
import { BusinessSection, PaymentSection, RatesSection } from './Business.tsx';

export function SettingsPage() {
  const ctx = useCtx();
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
        </div>
      )}
    </Page>
  );
}
