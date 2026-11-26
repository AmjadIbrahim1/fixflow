import { useTranslation } from 'react-i18next';

import { Page, Placeholder } from '@/components/layout/page';

export default function PropertiesPage() {
  const { t } = useTranslation();

  return (
    <Page title={t('nav.properties')} description={t('placeholder.properties.description')}>
      <Placeholder title={t('nav.properties')} body={t('placeholder.properties.body')} phase="P4" />
    </Page>
  );
}
