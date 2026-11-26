import { useTranslation } from 'react-i18next';

import { Page, Placeholder } from '@/components/layout/page';

export default function SettingsPage() {
  const { t } = useTranslation();

  return (
    <Page title={t('nav.settings')} description={t('placeholder.settings.description')}>
      <Placeholder title={t('nav.settings')} body={t('placeholder.settings.body')} phase="P10" />
    </Page>
  );
}
