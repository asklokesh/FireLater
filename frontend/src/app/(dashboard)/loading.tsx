import { useTranslations } from 'next-intl';
import { PageLoading } from '@/components/ui/loading';

export default function DashboardLoading() {
  const t = useTranslations('loading.view');
  return <PageLoading text={t('loadingPage')} />;
}
