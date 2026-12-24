import { useTranslations } from 'next-intl';
import { LanguageSwitcher } from '@/components/i18n/LanguageSwitcher';
import { AppearanceControl } from '@/components/providers/theme-provider';
import type { ReactNode } from 'react';
import { FireLaterMark } from '@/components/layout/brand';
import styles from './AuthShell.module.css';

export function AuthShell({ children }: { children: ReactNode }) {
  const t = useTranslations('auth.authShell');
  return (
    
    <main className={styles.shell}>
      <aside className={styles.cover} aria-label={t('firelaterPlatform')}>
        <div className={styles.brand}>
          <FireLaterMark />
          <span>FireLater</span>
        </div>
        <div className={styles.intro}>
          <span className={styles.rule} aria-hidden="true" />
          <p className={styles.kicker}>{t('itServiceManagementPlatform')}</p>
          <p className={styles.display}>
            {t('service')}
            <br />
            {t('operations')}<span>.</span>
          </p>
          <p className={styles.summary}>
            {t('trackIncidentsCoordinateChangesAndHand')}
          </p>
        </div>
      </aside>
      <section className={styles.panel}>{children}<LanguageSwitcher className="mt-4" /><AppearanceControl className={styles.appearance} /></section>
    </main>
  );
}
