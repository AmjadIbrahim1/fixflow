import { useTranslation } from 'react-i18next';

import { Page, Placeholder } from '@/components/layout/page';

export default function WorkOrdersPage() {
  const { t } = useTranslation();

  return (
    <Page title={t('nav.workOrders')} description={t('placeholder.workOrders.description')}>
      <Placeholder title={t('nav.workOrders')} body={t('placeholder.workOrders.body')} phase="P6" />
    </Page>
  );
}
