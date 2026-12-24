'use client';

import { useLocale, useTranslations } from 'next-intl';

import { Temporal } from '@js-temporal/polyfill';
import { useQueryClient } from '@tanstack/react-query';
import { getErrorMessage } from '@/lib/errorMessages';
import { usePermission } from '@/stores/auth';
import { defaultRotation, RotationFields, rotationPayload, makeRotationLabels, type Rotation } from '@/components/oncall-schedule-fields';
import { RecordBreadcrumb } from '@/components/layout/workspace-breadcrumbs';

import { useState, useEffect, useCallback } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Clock,
  Users,
  Plus,
  Edit,
  Trash2,
  ChevronLeft,
  ChevronUp,
  ChevronDown,
  ChevronRight,
  Phone,
  Loader2,
  AlertCircle,
  Save,
  X,
  RefreshCw,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { oncallApi, usersApi, groupsApi } from '@/lib/api';

interface ScheduleData {
  id: string;
  name: string;
  description: string | null;
  timezone: string;
  rotation_type: Rotation;
  rotation_length: number;
  rotation_enabled: boolean;
  rotation_start_at: string | null;
  handoff_time: string;
  handoff_day: number | null;
  is_active: boolean;
  group_id: string | null;
  group_name: string | null;
  created_at: string;
  updated_at: string;
}

interface RotationMember {
  id: string;
  user_id: string;
  user_name: string;
  user_email: string;
  position: number;
  created_at: string;
}

interface ShiftData {
  id: string;
  user_id: string;
  user_name: string;
  user_email: string;
  start_time: string;
  end_time: string;
  shift_type?: 'primary' | 'secondary' | 'override';
  is_override?: boolean;
  generated?: boolean;
  segment_id?: string;
  notes: string | null;
}

interface UserData {
  id: string;
  name: string;
  email: string;
}

interface GroupData {
  id: string;
  name: string;
}

export default function ScheduleEditorPage() {
  const locale = useLocale();
  const t = useTranslations('oncall.schedulesDetail');
  const rotation = useTranslations('shared.oncallScheduleFields');
  const client = useQueryClient();
  const refreshLists = () => client.invalidateQueries({ queryKey: ['oncall'] });
  const canManage = usePermission('oncall:manage');
  const canReadUsers = usePermission('users:read');
  const canReadGroups = usePermission('groups:read');
  const [actionError, setActionError] = useState('');
  const params = useParams();
  const scheduleId = params.id as string;

  const [schedule, setSchedule] = useState<ScheduleData | null>(null);
  const [rotationMembers, setRotationMembers] = useState<RotationMember[]>([]);
  const [shifts, setShifts] = useState<ShiftData[]>([]);
  const [users, setUsers] = useState<UserData[]>([]);
  const [groups, setGroups] = useState<GroupData[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Edit mode
  const [isEditing, setIsEditing] = useState(false);
  const [editForm, setEditForm] = useState({
    name: '',
    description: '',
    ...defaultRotation,
    is_active: true,
    group_id: '',
  });
  const [isSaving, setIsSaving] = useState(false);

  // Calendar view state
  const [currentDate, setCurrentDate] = useState(new Date());
  const [_viewMode, _setViewMode] = useState<'week' | 'month'>('week');

  // Add member modal
  const [showAddMember, setShowAddMember] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [isAddingMember, setIsAddingMember] = useState(false);

  // Override modal
  const [showOverrideModal, setShowOverrideModal] = useState(false);
  const [shiftKind, setShiftKind] = useState<'primary' | 'override'>('override');
  const shiftAction = shiftKind === 'override' ? t('createOverride') : t('scheduleShift');
  function openShift(kind: 'primary' | 'override') {
    setActionError('');
    setShiftKind(kind);
    setShowOverrideModal(true);
  }
  const [overrideForm, setOverrideForm] = useState({
    userId: '',
    startDate: '',
    startTime: '09:00',
    endDate: '',
    endTime: '09:00',
    notes: '',
  });
  const [isCreatingOverride, setIsCreatingOverride] = useState(false);

  const loadSchedule = useCallback((signal?: AbortSignal) => {
    return oncallApi.getSchedule(scheduleId).then((data) => {
      if (signal?.aborted) return;
      setError(null);
      setSchedule(data);
      setEditForm({
        name: data.name,
        description: data.description || '',
        timezone: data.timezone,
        rotation_type: data.rotation_type,
        rotation_length: data.rotation_length ?? 1,
        rotation_enabled: Boolean(data.rotation_enabled),
        handoff_time: data.handoff_time?.slice(0, 5) ?? '09:00',
        handoff_day: data.handoff_day ?? 1,
        is_active: data.is_active,
        group_id: data.group_id || '',
      });
    }).catch((err) => {
      if (signal?.aborted) return;
      console.error('Failed to load schedule:', err);
      setError(t('failedToLoadSchedule'));
    }).finally(() => {
      if (signal?.aborted) return;
      setIsLoading(false);
    });
  }, [scheduleId, t]);

  const loadRotationMembers = useCallback((signal?: AbortSignal) => {
    return oncallApi.getRotations(scheduleId).then((response) => {
      if (signal?.aborted) return;
      setRotationMembers(response.data || []);
    }).catch((err) => {
      if (signal?.aborted) return;
      console.error('Failed to load rotation members:', err);
    });
  }, [scheduleId]);

  const loadShifts = useCallback((signal?: AbortSignal) => {
    const startDate = new Date(currentDate);
    startDate.setDate(startDate.getDate() - 7);
    const endDate = new Date(currentDate);
    endDate.setDate(endDate.getDate() + 30);

    
    return oncallApi.getShifts(scheduleId, {
        start_date: startDate.toISOString().split('T')[0],
        end_date: endDate.toISOString().split('T')[0],
      }).then((response) => {
      if (signal?.aborted) return;
      setShifts(response.data || []);
    }).catch((err) => {
      if (signal?.aborted) return;
      console.error('Failed to load shifts:', err);
    });
  }, [scheduleId, currentDate]);

  const loadUsers = useCallback((signal?: AbortSignal) => {
    return usersApi.list({ limit: 100 }).then((response) => {
      if (signal?.aborted) return;
      setUsers(response.data || []);
    }).catch((err) => {
      if (signal?.aborted) return;
      console.error('Failed to load users:', err);
    });
  }, []);

  const loadGroups = useCallback((signal?: AbortSignal) => {
    return groupsApi.list({ limit: 100 }).then((response) => {
      if (signal?.aborted) return;
      setGroups(response.data || []);
    }).catch((err) => {
      if (signal?.aborted) return;
      console.error('Failed to load groups:', err);
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadSchedule(controller.signal);
    loadRotationMembers(controller.signal);
    loadShifts(controller.signal);
    if (canManage && canReadUsers) loadUsers(controller.signal);
    if (canManage && canReadGroups) loadGroups(controller.signal);
    return () => controller.abort();
  }, [loadSchedule, loadRotationMembers, loadShifts, loadUsers, loadGroups, canManage, canReadUsers, canReadGroups]);

  const handleSave = async () => {
    try {
      if (!canManage) return;
      if (editForm.name.trim().length < 2 || !editForm.handoff_time || editForm.rotation_length < 1 || editForm.rotation_length > 52) {
        setActionError(t('enterAScheduleNameAHandoff'));
        return;
      }
      setActionError('');
      setIsSaving(true);
      await oncallApi.updateSchedule(scheduleId, {
        name: editForm.name.trim(),
        description: editForm.description.trim(),
        ...rotationPayload(editForm),
        isActive: editForm.is_active,
        groupId: editForm.group_id || null,
      });
      setIsEditing(false);
      await refreshLists();
      await Promise.all([loadSchedule(), loadShifts()]);
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddMember = async () => {
    if (!canManage || !selectedUserId) return;

    try {
      setActionError('');
      setIsAddingMember(true);
      await oncallApi.addToRotation(scheduleId, selectedUserId);
      setShowAddMember(false);
      setSelectedUserId('');
      await refreshLists();
      await Promise.all([loadRotationMembers(), loadShifts()]);
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setIsAddingMember(false);
    }
  };

  async function moveMember(id: string, position: number) {
    if (!canManage) return;
    try {
      setActionError('');
      await oncallApi.updateRotationPosition(scheduleId, id, position);
      await Promise.all([loadRotationMembers(), loadShifts(), refreshLists()]);
    } catch (err) {
      setActionError(getErrorMessage(err));
    }
  }

  const handleRemoveMember = async (rotationId: string) => {
    if (!canManage || !confirm(t('areYouSureYouWantTo'))) return;

    try {
      setActionError('');
      await oncallApi.removeFromRotation(scheduleId, rotationId);
      await refreshLists();
      await Promise.all([loadRotationMembers(), loadShifts()]);
    } catch (err) {
      setActionError(getErrorMessage(err));
    }
  };

  const handleCreateOverride = async () => {
    if (!canManage || !overrideForm.userId || !overrideForm.startDate || !overrideForm.endDate) return;

    try {
      setActionError('');
      const zone = schedule?.timezone || 'UTC';
      const start = Temporal.PlainDateTime.from(`${overrideForm.startDate}T${overrideForm.startTime}`).toZonedDateTime(zone);
      const end = Temporal.PlainDateTime.from(`${overrideForm.endDate}T${overrideForm.endTime}`).toZonedDateTime(zone);
      if (end.epochMilliseconds <= start.epochMilliseconds) {
        setActionError(t('theShiftMustEndAfterIts'));
        return;
      }
      setIsCreatingOverride(true);
      const times = { userId: overrideForm.userId, startTime: start.toInstant().toString(), endTime: end.toInstant().toString() };
      if (shiftKind === 'override') {
        await oncallApi.createOverride(scheduleId, { ...times, reason: overrideForm.notes || undefined });
      } else {
        await oncallApi.createShift(scheduleId, { ...times, shiftType: 'primary' });
      }
      setShowOverrideModal(false);
      setOverrideForm({
        userId: '',
        startDate: '',
        startTime: '09:00',
        endDate: '',
        endTime: '09:00',
        notes: '',
      });
      await refreshLists();
      await Promise.all([loadSchedule(), loadShifts()]);
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setIsCreatingOverride(false);
    }
  };

  function shiftsForDay(day: Temporal.PlainDate, zone: string) {
    const start = day.toZonedDateTime(zone).epochMilliseconds;
    const end = day.add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds;
    return shifts.filter(s => new Date(s.start_time).getTime() < end && new Date(s.end_time).getTime() > start);
  }

  const navigateWeek = (direction: 'prev' | 'next') => {
    const newDate = new Date(currentDate);
    newDate.setDate(newDate.getDate() + (direction === 'next' ? 7 : -7));
    setCurrentDate(newDate);
  };

  if (isLoading) {
    return (
      
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (error || !schedule) {
    return (
      
      <div className="bg-error-subtle border border-red-200 rounded-xl p-6 text-center">
        <AlertCircle className="h-12 w-12 text-error mx-auto mb-4" />
        <h3 className="text-lg font-medium text-error mb-2">{error || t('scheduleNotFound')}</h3>
        <Link href="/oncall">
          <Button variant="outline">{t('backToOnCall')}</Button>
        </Link>
      </div>
    );
  }

  let zone = schedule.timezone || 'UTC';
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); } catch { zone = 'UTC'; }
  const dayOfWeek = Temporal.Instant.fromEpochMilliseconds(currentDate.getTime()).toZonedDateTimeISO(zone).toPlainDate();
  const firstDay = dayOfWeek.subtract({ days: dayOfWeek.dayOfWeek % 7 });
  const weekDays = Array.from({ length: 7 }, (_, index) => firstDay.add({ days: index }));
  const todayInZone = Temporal.Now.plainDateISO(zone);
  const availableUsers = users.filter(
    (u) => !rotationMembers.some((m) => m.user_id === u.id)
  );

  return (
    
    <div className="space-y-6">
      {actionError && !showAddMember && !showOverrideModal &&  <p role="alert" className="text-error">{actionError}</p>}
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start space-x-4">
          <Link href="/oncall" className="mt-1">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div>
            <div className="flex items-center space-x-3">
              <h1 className="text-2xl font-bold text-foreground"><RecordBreadcrumb name={schedule.name} />
                {isEditing ? (
                  <Input aria-label={t('scheduleName')} maxLength={255}
                    value={editForm.name}
                    onChange={(e) => setEditForm((p) => ({ ...p, name: e.target.value }))}
                    className="text-2xl font-bold"
                  />
                ) : (
                  schedule.name
                )}
              </h1>
              <span className={`px-2.5 py-0.5 rounded-full text-xs font-medium ${
                schedule.is_active ? 'bg-success-subtle text-success' : 'bg-background text-foreground'
              }`}>
                {schedule.is_active ? t('active') : t('inactive')}
              </span>
            </div>
            <p className="mt-1 text-sm text-muted">
              {t('valueRotationTimezone', { value: makeRotationLabels(rotation)[schedule.rotation_type], timezone: schedule.timezone })}
            </p>
          </div>
        </div>
        <div className="flex items-center space-x-2">
          {isEditing ? (
            
            <>
              <Button variant="outline" onClick={() => setIsEditing(false)}>
                <X className="h-4 w-4 me-2" />
                {t('cancel')}
              </Button>
              <Button onClick={handleSave} disabled={isSaving}>
                {isSaving ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <Save className="h-4 w-4 me-2" />}
                {t('save')}
              </Button>
            </>
          ) : (
            
            <Button disabled={!canManage} onClick={() => setIsEditing(true)}>
              <Edit className="h-4 w-4 me-2" />
              {t('editSchedule')}
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column - Calendar */}
        <div className="lg:col-span-2 min-w-0 space-y-6">
          {/* Calendar Header */}
          <div className="bg-surface rounded-xl shadow-sm">
            <div className="px-4 sm:px-6 py-4 border-b border-border flex flex-wrap gap-2 items-center justify-between">
              <div className="flex items-center space-x-4">
                <button aria-label={t('previousWeek')} onClick={() => navigateWeek('prev')} className="p-1 hover:bg-background rounded">
                  <ChevronLeft className="h-5 w-5 text-secondary" />
                </button>
                <h2 className="text-lg font-medium text-foreground">
                  {weekDays[0].toLocaleString(locale, { month: 'long', year: 'numeric' })}
                </h2>
                <button aria-label={t('nextWeek')} onClick={() => navigateWeek('next')} className="p-1 hover:bg-background rounded">
                  <ChevronRight className="h-5 w-5 text-secondary" />
                </button>
              </div>
              <div className="flex items-center space-x-2">
                <Button variant="outline" size="sm" onClick={() => setCurrentDate(new Date())}>
                  {t('today')}
                </Button>
                <Button variant="outline" disabled={!canManage} onClick={() => openShift('primary')}>{t('addShift')}</Button>
                <Button disabled={!canManage} onClick={() => openShift('override')}>
                  <Plus className="h-4 w-4 me-2" />
                  {t('addOverride')}
                </Button>
              </div>
            </div>

            {/* Calendar Grid */}
            <div role="region" aria-label={t('weeklyCoverage')} className="p-3 sm:p-6 overflow-x-auto">
              <div className="grid min-w-[28rem] grid-cols-7 gap-2">
                {weekDays.map((day) => {
                  const dayShifts = shiftsForDay(day, zone);
                  const today = day.equals(todayInZone);

                  return (
                    
                    <div
                      key={day.toString()}
                      className={`border rounded-xl p-3 min-h-[100px] ${
                        today ? 'border-blue-500 bg-primary-subtle' : 'border-border'
                      }`}
                    >
                      <div className="text-xs text-muted">
                        {day.toLocaleString(locale, { weekday: 'short' })}
                      </div>
                      <div className={`text-lg font-medium ${today ? 'text-primary' : 'text-foreground'}`}>
                        {day.day}
                      </div>
                      {dayShifts.map(shift => (
                        
                        <div key={shift.segment_id || shift.id} className={`mt-2 p-2 rounded text-xs ${
                          (shift.shift_type === 'override' || shift.is_override) ? 'bg-warning-subtle text-warning' : 'bg-success-subtle text-success'
                        }`}>
                          <div className="font-medium">{shift.user_name}</div>
                          {shift.generated &&  <div className="text-xs opacity-75">{t('rotation')}</div>}
                          {(shift.shift_type === 'override' || shift.is_override) && (
                            
                            <div className="text-xs opacity-75">{t('override')}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Edit Form (when editing) */}
          {isEditing && (
            
            <div className="bg-surface rounded-xl shadow-sm p-6">
              <h3 className="text-lg font-medium text-foreground mb-4">{t('scheduleSettings')}</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1" htmlFor="schedule-description">{t('description')}</label>
                  <textarea id="schedule-description"
                    value={editForm.description}
                    onChange={(e) => setEditForm((p) => ({ ...p, description: e.target.value }))}
                    rows={2}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
                <RotationFields value={editForm} change={patch => setEditForm(p => ({ ...p, ...patch }))} />
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1" htmlFor="schedule-group">{t('assignmentGroup')}</label>
                  <select id="schedule-group" disabled={!canReadGroups}
                    value={editForm.group_id}
                    onChange={(e) => setEditForm((p) => ({ ...p, group_id: e.target.value }))}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                  >
                    <option value="">{t('noGroup')}</option>
                    {!canReadGroups && schedule.group_id &&  <option value={schedule.group_id}>{schedule.group_name}</option>}
                    {groups.map((group) => (
                      
                      <option key={group.id} value={group.id}>{group.name}</option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center">
                  <input
                    type="checkbox"
                    id="is_active"
                    checked={editForm.is_active}
                    onChange={(e) => setEditForm((p) => ({ ...p, is_active: e.target.checked }))}
                    className="h-4 w-4 text-primary rounded me-2"
                  />
                  <label htmlFor="is_active" className="text-sm font-medium text-secondary">
                    {t('scheduleIsActive')}
                  </label>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Right Column - Rotation Members */}
        <div className="space-y-6">
          <div className="bg-surface rounded-xl shadow-sm">
            <div className="px-4 sm:px-6 py-4 border-b border-border flex flex-wrap gap-2 items-center justify-between">
              <h3 className="text-lg font-medium text-foreground">{t('rotationMembers')}</h3>
              <Button aria-label={t('addRotationMember')} size="sm" disabled={!canManage} onClick={() => setShowAddMember(true)}>
                <Plus className="h-4 w-4" />
              </Button>
            </div>
            <div className="p-6">
              {rotationMembers.length === 0 ? (
                
                <div className="text-center py-8">
                  <Users className="h-12 w-12 text-muted mx-auto mb-4" />
                  <p className="text-muted">{t('noMembersInRotation')}</p>
                  <Button variant="outline" className="mt-4" disabled={!canManage} onClick={() => setShowAddMember(true)}>
                    <Plus className="h-4 w-4 me-2" />
                    {t('addMember')}
                  </Button>
                </div>
              ) : (
                
                <div className="space-y-3">
                  {rotationMembers.sort((a, b) => a.position - b.position).map((member, idx) => (
                    
                    <div
                      key={member.id}
                      className="flex items-center justify-between p-3 bg-surface-hover rounded-xl"
                    >
                      <div className="flex items-center">
                        <div className="h-8 w-8 rounded-full bg-primary-subtle flex items-center justify-center text-sm font-medium text-primary">
                          {idx + 1}
                        </div>
                        <div className="ms-3">
                          <div className="text-sm font-medium text-foreground">{member.user_name}</div>
                          <div className="text-xs text-muted">{member.user_email}</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <button aria-label={t('moveNameEarlier', { name: member.user_name })} disabled={!canManage || idx === 0}
                          onClick={() => moveMember(member.id, idx)} className="rounded p-1 disabled:opacity-30"><ChevronUp size={16} /></button>
                        <button aria-label={t('moveNameLater', { name: member.user_name })} disabled={!canManage || idx === rotationMembers.length - 1}
                          onClick={() => moveMember(member.id, idx + 2)} className="rounded p-1 disabled:opacity-30"><ChevronDown size={16} /></button>
                      <button
                        aria-label={t('removeName', { name: member.user_name })} disabled={!canManage} onClick={() => handleRemoveMember(member.id)}
                        className="text-error hover:text-error"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Who's On-Call Now */}
          <div className="bg-surface rounded-xl shadow-sm">
            <div className="px-6 py-4 border-b border-border">
              <h3 className="text-lg font-medium text-foreground">{t('currentlyOnCall')}</h3>
            </div>
            <div className="p-6">
              {shifts.find((s) => {
                const now = new Date();
                return new Date(s.start_time) <= now && now < new Date(s.end_time);
              }) ? (
                (() => {
                  const currentShift = shifts.find((s) => {
                    const now = new Date();
                    return new Date(s.start_time) <= now && now < new Date(s.end_time);
                  })!;
                  return (
                    
                    <div className="flex items-center">
                      <div className="h-12 w-12 rounded-full bg-success-subtle flex items-center justify-center">
                        <Phone className="h-6 w-6 text-success" />
                      </div>
                      <div className="ms-4">
                        <div className="font-medium text-foreground">{currentShift.user_name}</div>
                        <div className="text-sm text-muted">{currentShift.user_email}</div>
                        {(currentShift.shift_type === 'override' || currentShift.is_override) && (
                          
                          <span className="text-xs bg-warning-subtle text-warning px-2 py-0.5 rounded">
                            {t('override')}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })()
              ) : (
                
                <p className="text-muted text-center">{t('noOneCurrentlyOnCall')}</p>
              )}
            </div>
          </div>

          {/* Schedule Info */}
          <div className="bg-surface rounded-xl shadow-sm">
            <div className="px-6 py-4 border-b border-border">
              <h3 className="text-lg font-medium text-foreground">{t('scheduleInfo')}</h3>
            </div>
            <div className="p-6 space-y-4">
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted">{t('rotation')}</span>
                <span className="font-medium text-foreground flex items-center">
                  <RefreshCw className="h-4 w-4 me-1 text-muted" />
                  {makeRotationLabels(rotation)[schedule.rotation_type]}
                </span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted">{t('handoff')}</span>
                <span className="font-medium text-foreground flex items-center">
                  <Clock className="h-4 w-4 me-1 text-muted" />
                  {schedule.handoff_time}
                </span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted">{t('timezone')}</span>
                <span className="font-medium text-foreground">{schedule.timezone}</span>
              </div>
              {schedule.group_name && (
                
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted">{t('group')}</span>
                  <span className="font-medium text-foreground flex items-center">
                    <Users className="h-4 w-4 me-1 text-muted" />
                    {schedule.group_name}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Add Member Modal */}
      {showAddMember && (
        
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div role="dialog" aria-modal="true" aria-labelledby="schedule-dialog-title" className="bg-surface rounded-xl shadow-xl max-w-md w-full max-h-[90dvh] overflow-auto mx-4 p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4" id="schedule-dialog-title">{t('addRotationMember2')}</h2>
            {actionError &&  <p role="alert" className="text-error">{actionError}</p>}
            <div className="mb-4">
              <label className="block text-sm font-medium text-secondary mb-1" htmlFor="rotation-user">{t('selectUser')}</label>
              {canReadUsers ?  <select id="rotation-user"
                value={selectedUserId}
                onChange={(e) => setSelectedUserId(e.target.value)}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
              >
                <option value="">{t('selectAUser')}</option>
                {availableUsers.map((user) => (
                  
                  <option key={user.id} value={user.id}>
                    {user.name} ({user.email})
                  </option>
                ))}
              </select> : <Input id="rotation-user" value={selectedUserId} onChange={e => setSelectedUserId(e.target.value)} placeholder={t('workspaceUserId')} />}
            </div>
            <div className="flex justify-end space-x-3">
              <Button variant="outline" onClick={() => setShowAddMember(false)}>
                {t('cancel')}
              </Button>
              <Button onClick={handleAddMember} disabled={!selectedUserId || isAddingMember}>
                {isAddingMember ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <Plus className="h-4 w-4 me-2" />}
                {t('addMember')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Override Modal */}
      {showOverrideModal && (
        
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div role="dialog" aria-modal="true" aria-labelledby="schedule-dialog-title" className="bg-surface rounded-xl shadow-xl max-w-md w-full max-h-[90dvh] overflow-auto mx-4 p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4" id="schedule-dialog-title">{shiftAction}</h2>
            {actionError &&  <p role="alert" className="text-error">{actionError}</p>}
            <p className="mb-3 text-xs text-secondary">{t('enterTimesInZone', { zone })}</p>
            <p className="text-sm text-secondary mb-4">
              {shiftKind === 'override' ? t('createATemporaryOverrideToAssign') : t('assignAnOnCallResponderFor')}
            </p>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-secondary mb-1" htmlFor="override-user">{t('user')}</label>
                {canReadUsers ?  <select id="override-user"
                  value={overrideForm.userId}
                  onChange={(e) => setOverrideForm((p) => ({ ...p, userId: e.target.value }))}
                  className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                >
                  <option value="">{t('selectAUser')}</option>
                  {users.map((user) => (
                    
                    <option key={user.id} value={user.id}>
                      {user.name}
                    </option>
                  ))}
                </select> : <Input id="override-user" value={overrideForm.userId} onChange={e => setOverrideForm(p => ({ ...p, userId: e.target.value }))} placeholder={t('workspaceUserId')} />}
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1" htmlFor="override-start-date">{t('startDate')}</label>
                  <input id="override-start-date"
                    type="date"
                    value={overrideForm.startDate}
                    onChange={(e) => setOverrideForm((p) => ({ ...p, startDate: e.target.value }))}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1" htmlFor="override-start-time">{t('startTime')}</label>
                  <input id="override-start-time"
                    type="time"
                    value={overrideForm.startTime}
                    onChange={(e) => setOverrideForm((p) => ({ ...p, startTime: e.target.value }))}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1" htmlFor="override-end-date">{t('endDate')}</label>
                  <input id="override-end-date"
                    type="date"
                    value={overrideForm.endDate}
                    onChange={(e) => setOverrideForm((p) => ({ ...p, endDate: e.target.value }))}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1" htmlFor="override-end-time">{t('endTime')}</label>
                  <input id="override-end-time"
                    type="time"
                    value={overrideForm.endTime}
                    onChange={(e) => setOverrideForm((p) => ({ ...p, endTime: e.target.value }))}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
              </div>
              {shiftKind === 'override' &&  <div>
                <label className="block text-sm font-medium text-secondary mb-1" htmlFor="override-notes">{t('notesOptional')}</label>
                <textarea id="override-notes"
                  value={overrideForm.notes}
                  onChange={(e) => setOverrideForm((p) => ({ ...p, notes: e.target.value }))}
                  rows={2}
                  placeholder={t('reasonForOverride')}
                  className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>}
            </div>
            <div className="flex justify-end space-x-3 mt-6">
              <Button variant="outline" onClick={() => setShowOverrideModal(false)}>
                {t('cancel')}
              </Button>
              <Button
                onClick={handleCreateOverride}
                disabled={!overrideForm.userId || !overrideForm.startDate || !overrideForm.endDate || isCreatingOverride}
              >
                {isCreatingOverride ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <Plus className="h-4 w-4 me-2" />}
                {shiftAction}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
