import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SlaDueDates } from '../SlaDueDates';
import type { Issue } from '@/hooks/useApi';

const issue = (sla: Partial<NonNullable<Issue['sla']>>): Issue => ({
  id: 'issue-1',
  issue_number: 'ISS-00001',
  title: 'Printer on fire',
  status: 'pending',
  priority: 'high',
  created_at: '2026-12-11T20:00:00Z',
  updated_at: '2026-12-11T20:00:00Z',
  response_due_at: '2026-12-11T22:00:00Z',
  resolution_due_at: '2026-12-14T21:00:00Z',
  sla: {
    responseBusinessHours: true,
    resolutionBusinessHours: true,
    calendarName: 'New York',
    timezone: 'America/New_York',
    paused: false,
    responseRemainingMinutes: -30,
    resolutionRemainingMinutes: 450,
    ...sla,
  },
});

describe('SlaDueDates', () => {
  it('shows due times in the calendar time zone with the business time left', () => {
    render(<SlaDueDates issue={issue({})} />);
    expect(screen.getByText('Resolution Due (business hours)')).toBeInTheDocument();
    // 21:00 UTC is 16:00 in New York.
    expect(screen.getByText('Mon, Dec 14, 2026, 4:00 PM EST')).toBeInTheDocument();
    expect(screen.getByText('7h 30m of business time left')).toBeInTheDocument();
    expect(screen.getByText('Overdue by 30m of business time')).toBeInTheDocument();
  });

  it('says when the clock is stopped', () => {
    render(<SlaDueDates issue={issue({ paused: true })} />);
    expect(screen.getByText('7h 30m of business time left (clock paused)')).toBeInTheDocument();
  });

  it('makes no business-hours claim for a 24x7 target', () => {
    render(<SlaDueDates issue={issue({ responseBusinessHours: false, resolutionBusinessHours: false })} />);
    expect(screen.getByText('Resolution Due')).toBeInTheDocument();
    expect(screen.getByText('7h 30m of time left')).toBeInTheDocument();
  });
});
