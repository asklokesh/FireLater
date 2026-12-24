'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useAdminLoad } from '../use-admin-load';

import { useMemo, useState, useCallback } from 'react';
import {
  Settings,
  Bell,
  Shield,
  Database,
  Cloud,
  Mail,
  Palette,
  Globe,
  Save,
  Loader2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { settingsApi } from '@/lib/api';

const makeSettingsSections = (t: Translator) => [
  { id: 'general', name: t('general'), icon: Settings },
  { id: 'notifications', name: t('notifications'), icon: Bell },
  { id: 'security', name: t('security'), icon: Shield },
  { id: 'integrations', name: t('integrations'), icon: Cloud },
  { id: 'email', name: t('email'), icon: Mail },
  { id: 'appearance', name: t('appearance'), icon: Palette },
];

interface TenantSettings {
  timezone?: string;
  dateFormat?: string;
  theme?: 'light' | 'dark' | 'system';
  primaryColor?: string;
  logoUrl?: string | null;
  notifications?: {
    email?: boolean;
    slack?: boolean;
    slaBreachAlerts?: boolean;
  };
  security?: {
    require2FA?: boolean;
    sessionTimeoutMinutes?: number;
    passwordPolicy?: 'standard' | 'strong' | 'strict';
  };
  email?: {
    senderEmail?: string;
    senderName?: string;
    provider?: 'sendgrid' | 'ses' | 'mailgun' | 'smtp';
  };
}

export default function SettingsPage() {
  const t = useTranslations('admin.settings');
  const settingsSections = useMemo(() => makeSettingsSections(t), [t]);
  const [activeSection, setActiveSection] = useState('general');
  const [isSaving, setIsSaving] = useState(false);
  const [tenantName, setTenantName] = useState('');
  const [tenantSlug, setTenantSlug] = useState('');
  const [settings, setSettings] = useState<TenantSettings>({});

  const fetchSettings = useCallback(() => settingsApi.get(), []);
  const { loading: isLoading } = useAdminLoad(
    fetchSettings,
    data => {
      setTenantName(data.tenant.name);
      setTenantSlug(data.tenant.slug);
      setSettings(data.settings || {});
    },
    err => console.error('Failed to load settings:', err),
  );

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await settingsApi.update({
        name: tenantName,
        settings: settings as Record<string, unknown>,
      });
    } catch (err) {
      console.error('Failed to save settings:', err);
    } finally {
      setIsSaving(false);
    }
  };

  const updateSetting = (path: string, value: unknown) => {
    setSettings((prev) => {
      const parts = path.split('.');
      if (parts.length === 1) {
        return { ...prev, [parts[0]]: value };
      }
      const [section, key] = parts;
      return {
        ...prev,
        [section]: {
          ...(prev[section as keyof TenantSettings] as Record<string, unknown> || {}),
          [key]: value,
        },
      };
    });
  };

  if (isLoading) {
    return (
      
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('settings')}</h1>
          <p className="mt-1 text-sm text-secondary">
            {t('configureYourTenantSettings')}
          </p>
        </div>
        <Button onClick={handleSave} isLoading={isSaving}>
          <Save className="h-4 w-4 me-2" />
          {t('saveChanges')}
        </Button>
      </div>

      <div className="flex gap-6">
        {/* Sidebar */}
        <nav className="w-64 flex-shrink-0">
          <ul className="space-y-1">
            {settingsSections.map((section) => {
              const Icon = section.icon;
              return (
                
                <li key={section.id}>
                  <button
                    onClick={() => setActiveSection(section.id)}
                    className={`w-full flex items-center px-3 py-2 text-sm font-medium rounded-lg ${
                      activeSection === section.id
                        ? 'bg-info-subtle text-primary'
                        : 'text-secondary hover:bg-surface-hover'
                    }`}
                  >
                    <Icon className="h-5 w-5 me-3" />
                    {section.name}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        {/* Content */}
        <div className="flex-1 bg-surface rounded-xl shadow-sm">
          {activeSection === 'general' && (
            
            <div className="p-6 space-y-6">
              <div>
                <h2 className="text-lg font-semibold text-foreground mb-4">{t('generalSettings')}</h2>
                <div className="space-y-4">
                  <Input
                    id="tenantName"
                    type="text"
                    label={t('organizationName')}
                    placeholder={t('myCompany')}
                    value={tenantName}
                    onChange={(e) => setTenantName(e.target.value)}
                  />
                  <Input
                    id="tenantSlug"
                    type="text"
                    label={t('organizationSlug')}
                    placeholder={t('myCompany2')}
                    value={tenantSlug}
                    disabled
                  />
                  <div>
                    <label className="block text-sm font-medium text-secondary mb-1">
                      {t('timezone')}
                    </label>
                    <select
                      className="w-full px-3 py-2 border border-border-strong rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                      value={settings.timezone || 'UTC'}
                      onChange={(e) => updateSetting('timezone', e.target.value)}
                    >
                      <option value="UTC">{t('utc')}</option>
                      <option value="America/New_York">{t('easternTimeUs')}</option>
                      <option value="America/Chicago">{t('centralTimeUs')}</option>
                      <option value="America/Denver">{t('mountainTimeUs')}</option>
                      <option value="America/Los_Angeles">{t('pacificTimeUs')}</option>
                      <option value="Europe/London">{t('london')}</option>
                      <option value="Europe/Paris">{t('paris')}</option>
                      <option value="Asia/Tokyo">{t('tokyo')}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-secondary mb-1">
                      {t('dateFormat')}
                    </label>
                    <select
                      className="w-full px-3 py-2 border border-border-strong rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                      value={settings.dateFormat || 'MM/DD/YYYY'}
                      onChange={(e) => updateSetting('dateFormat', e.target.value)}
                    >
                      <option value="MM/DD/YYYY">{t('mmDdYyyy')}</option>
                      <option value="DD/MM/YYYY">{t('ddMmYyyy')}</option>
                      <option value="YYYY-MM-DD">{t('yyyyMmDd')}</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeSection === 'notifications' && (
            
            <div className="p-6 space-y-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('notificationSettings')}</h2>
              <div className="space-y-4">
                <div className="flex items-center justify-between py-3 border-b border-border">
                  <div>
                    <p className="font-medium text-foreground">{t('emailNotifications')}</p>
                    <p className="text-sm text-secondary">{t('receiveEmailUpdatesForImportantEvents')}</p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      className="sr-only peer"
                      checked={settings.notifications?.email ?? true}
                      onChange={(e) => updateSetting('notifications.email', e.target.checked)}
                    />
                    <div className="w-11 h-6 bg-background peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-primary/20 rounded-full peer peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-surface after:border-border-strong after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary"></div>
                  </label>
                </div>
                <div className="flex items-center justify-between py-3 border-b border-border">
                  <div>
                    <p className="font-medium text-foreground">{t('slackNotifications')}</p>
                    <p className="text-sm text-secondary">{t('sendNotificationsToSlackChannels')}</p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      className="sr-only peer"
                      checked={settings.notifications?.slack ?? false}
                      onChange={(e) => updateSetting('notifications.slack', e.target.checked)}
                    />
                    <div className="w-11 h-6 bg-background peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-primary/20 rounded-full peer peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-surface after:border-border-strong after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary"></div>
                  </label>
                </div>
                <div className="flex items-center justify-between py-3 border-b border-border">
                  <div>
                    <p className="font-medium text-foreground">{t('slaBreachAlerts')}</p>
                    <p className="text-sm text-secondary">{t('getNotifiedBeforeSlaBreaches')}</p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      className="sr-only peer"
                      checked={settings.notifications?.slaBreachAlerts ?? true}
                      onChange={(e) => updateSetting('notifications.slaBreachAlerts', e.target.checked)}
                    />
                    <div className="w-11 h-6 bg-background peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-primary/20 rounded-full peer peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-surface after:border-border-strong after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary"></div>
                  </label>
                </div>
              </div>
            </div>
          )}

          {activeSection === 'security' && (
            
            <div className="p-6 space-y-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('securitySettings')}</h2>
              <div className="space-y-4">
                <div className="flex items-center justify-between py-3 border-b border-border">
                  <div>
                    <p className="font-medium text-foreground">{t('twoFactorAuthentication')}</p>
                    <p className="text-sm text-secondary">{t('require2faForAllUsers')}</p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input type="checkbox" className="sr-only peer" />
                    <div className="w-11 h-6 bg-background peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-primary/20 rounded-full peer peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-surface after:border-border-strong after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary"></div>
                  </label>
                </div>
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">
                    {t('sessionTimeoutMinutes')}
                  </label>
                  <select className="w-full px-3 py-2 border border-border-strong rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/20">
                    <option value="30">{t('n30Minutes')}</option>
                    <option value="60">{t('n1Hour')}</option>
                    <option value="120">{t('n2Hours')}</option>
                    <option value="480">{t('n8Hours')}</option>
                    <option value="1440">{t('n24Hours')}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">
                    {t('passwordPolicy')}
                  </label>
                  <select className="w-full px-3 py-2 border border-border-strong rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/20">
                    <option value="standard">{t('standard8Characters')}</option>
                    <option value="strong">{t('strong12CharsMixedCaseNumbers')}</option>
                    <option value="strict">{t('strict16CharsSpecialCharacters')}</option>
                  </select>
                </div>
              </div>
            </div>
          )}

          {activeSection === 'integrations' && (
            
            <div className="p-6 space-y-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('integrations')}</h2>
              <div className="space-y-4">
                <div className="p-4 border border-border rounded-xl">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-3">
                      <div className="h-10 w-10 rounded-xl bg-info-subtle flex items-center justify-center">
                        <Cloud className="h-5 w-5 text-primary" />
                      </div>
                      <div>
                        <p className="font-medium text-foreground">{t('aws')}</p>
                        <p className="text-sm text-secondary">{t('amazonWebServicesIntegration')}</p>
                      </div>
                    </div>
                    <Button variant="outline" size="sm">{t('configure')}</Button>
                  </div>
                </div>
                <div className="p-4 border border-border rounded-xl">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-3">
                      <div className="h-10 w-10 rounded-xl bg-success-subtle flex items-center justify-center">
                        <Database className="h-5 w-5 text-success" />
                      </div>
                      <div>
                        <p className="font-medium text-foreground">{t('slack')}</p>
                        <p className="text-sm text-secondary">{t('slackWorkspaceIntegration')}</p>
                      </div>
                    </div>
                    <Button variant="outline" size="sm">{t('connect')}</Button>
                  </div>
                </div>
                <div className="p-4 border border-border rounded-xl">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-3">
                      <div className="h-10 w-10 rounded-xl bg-info-subtle flex items-center justify-center">
                        <Globe className="h-5 w-5 text-primary" />
                      </div>
                      <div>
                        <p className="font-medium text-foreground">{t('pagerduty')}</p>
                        <p className="text-sm text-secondary">{t('pagerdutyIncidentManagement')}</p>
                      </div>
                    </div>
                    <Button variant="outline" size="sm">{t('connect')}</Button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeSection === 'email' && (
            
            <div className="p-6 space-y-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('emailSettings')}</h2>
              <div className="space-y-4">
                <Input
                  id="senderEmail"
                  type="email"
                  label={t('senderEmail')}
                  placeholder={t('noreplyCompanyCom')}
                  defaultValue="noreply@acme-corp.com"
                />
                <Input
                  id="senderName"
                  type="text"
                  label={t('senderName')}
                  placeholder={t('itSupport')}
                  defaultValue="FireLater IT Support"
                />
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">
                    {t('emailProvider')}
                  </label>
                  <select className="w-full px-3 py-2 border border-border-strong rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/20">
                    <option value="sendgrid">{t('sendgrid')}</option>
                    <option value="ses">{t('amazonSes')}</option>
                    <option value="mailgun">{t('mailgun')}</option>
                    <option value="smtp">{t('customSmtp')}</option>
                  </select>
                </div>
              </div>
            </div>
          )}

          {activeSection === 'appearance' && (
            
            <div className="p-6 space-y-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('appearance')}</h2>
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">
                    {t('theme')}
                  </label>
                  <select className="w-full px-3 py-2 border border-border-strong rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/20">
                    <option value="light">{t('light')}</option>
                    <option value="dark">{t('dark')}</option>
                    <option value="system">{t('system')}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">
                    {t('primaryColor')}
                  </label>
                  <div className="flex space-x-2">
                    {['blue', 'green', 'purple', 'orange', 'red'].map((color) => (
                      <button
                        key={color}
                        className={`h-8 w-8 rounded-full bg-${color}-500 border-2 ${
                          color === 'blue' ? 'border-foreground' : 'border-transparent'
                        }`}
                        style={{
                          backgroundColor:
                            color === 'blue'
                              ? '#3b82f6'
                              : color === 'green'
                              ? '#22c55e'
                              : color === 'purple'
                              ? '#a855f7'
                              : color === 'orange'
                              ? '#f97316'
                              : '#ef4444',
                        }}
                      />
                    ))}
                  </div>
                </div>
                <Input
                  id="logoUrl"
                  type="url"
                  label={t('customLogoUrl')}
                  placeholder="https://example.com/logo.png"
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
