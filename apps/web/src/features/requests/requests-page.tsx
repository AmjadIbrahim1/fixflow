import { useTranslation } from 'react-i18next';

import { Page, Placeholder } from '@/components/layout/page';

export default function RequestsPage() {
  const { t } = useTranslation();

  return (
    <Page title={t('nav.requests')} description={t('placeholder.requests.description')}>
      <Placeholder title={t('nav.requests')} body={t('placeholder.requests.body')} phase="P5" />
    </Page>
  );
}
