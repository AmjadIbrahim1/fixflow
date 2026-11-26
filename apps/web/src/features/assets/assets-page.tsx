import { useTranslation } from 'react-i18next';

import { Page, Placeholder } from '@/components/layout/page';

export default function AssetsPage() {
  const { t } = useTranslation();

  return (
    <Page title={t('nav.assets')} description={t('placeholder.assets.description')}>
      <Placeholder title={t('nav.assets')} body={t('placeholder.assets.body')} phase="P4" />
    </Page>
  );
}
