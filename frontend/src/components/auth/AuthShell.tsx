import { AppearanceControl } from '@/components/providers/theme-provider';
import type { ReactNode } from 'react';
import { FireLaterMark } from '@/components/layout/brand';
import styles from './AuthShell.module.css';

export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <main className={styles.shell}>
      <aside className={styles.cover} aria-label="FireLater platform">
        <div className={styles.brand}>
          <FireLaterMark />
          <span>FireLater</span>
        </div>
        <div className={styles.intro}>
          <span className={styles.rule} aria-hidden="true" />
          <p className={styles.kicker}>IT Service Management Platform</p>
          <p className={styles.display}>
            Service
            <br />
            operations<span>.</span>
          </p>
          <p className={styles.summary}>
            Track incidents, coordinate changes, and hand off on-call work in one workspace.
          </p>
        </div>
      </aside>
      <section className={styles.panel}>{children}<AppearanceControl className={styles.appearance} /></section>
    </main>
  );
}
