import { useTranslation } from 'react-i18next';

import { Page, Placeholder } from '@/components/layout/page';

export default function DashboardPage() {
  const { t } = useTranslation();

  return (
    <Page title={t('nav.dashboard')} description={t('placeholder.dashboard.description')}>
      <Placeholder title={t('nav.dashboard')} body={t('placeholder.dashboard.body')} phase="P9" />
    </Page>
  );
}
