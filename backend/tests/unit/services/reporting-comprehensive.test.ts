import { beforeEach, describe, expect, it, vi } from 'vitest';
import { scheduledReportService, nextReportRun, savedReportService, dashboardWidgetService, reportExecutionService, reportTemplateService } from '../../../src/services/reporting.js';
const db=vi.hoisted(()=>({query:vi.fn()}));
vi.mock('../../../src/config/database.js',()=>({pool:db}));
vi.mock('../../../src/services/tenant.js',()=>({tenantService:{getSchemaName:()=> 'tenant_demo'}}));
beforeEach(()=>db.query.mockReset());

describe('Report schedule lifecycle',()=>{
  it('computes weekly and custom schedules in their configured time zone',()=>{
    const now=new Date('2026-12-11T18:00:00Z');
    expect(nextReportRun('weekly',undefined,'America/New_York',now).toISOString()).toBe('2026-12-14T13:00:00.000Z');
    expect(nextReportRun('custom','15 10 * * *','UTC',now).toISOString()).toBe('2026-12-12T10:15:00.000Z');
    expect(()=>nextReportRun('custom','invalid','UTC',now)).toThrow();
  });
  it('stores a delivery target and next occurrence',async()=>{
    db.query.mockResolvedValueOnce({rows:[{id:'s',recipients:['ops@example.test']}]});
    const s=await scheduledReportService.create('demo','member',{name:'Mail',templateId:'123e4567-e89b-42d3-a456-426614174000',scheduleType:'daily',deliveryMethod:'email',recipients:['ops@example.test']});
    expect(s.id).toBe('s');expect(db.query.mock.calls[0][0]).toContain('next_run_at');
    expect(db.query.mock.calls[0][1]).toContain('["ops@example.test"]');
  });
  it('compares the dispatched occurrence before advancing a failed or completed run',async()=>{
    const old=new Date('2026-11-01T08:00:00Z');
    db.query.mockResolvedValueOnce({rows:[{schedule_type:'daily',timezone:'UTC'}]}).mockResolvedValueOnce({rowCount:1});
    await scheduledReportService.updateLastRun('demo','s','failed','Delivery unavailable',old);
    expect(db.query.mock.calls[1][1]).toEqual(['s','failed','Delivery unavailable',expect.any(Date),old]);
    expect(db.query.mock.calls[1][0]).toContain("date_trunc('milliseconds',next_run_at)=$5");
  });
  it('returns actionable due schedules only',async()=>{
    db.query.mockResolvedValueOnce({rows:[{id:'ready'}]});
    expect(await scheduledReportService.getDueReports('demo')).toEqual([{id:'ready'}]);
    expect(db.query.mock.calls[0][0]).toContain('is_active AND next_run_at <= NOW()');
  });
  it('retains the scheduling time when updating only a name',async()=>{
    db.query.mockResolvedValueOnce({rows:[{id:'s',schedule_type:'daily'}]}).mockResolvedValueOnce({rows:[{id:'s',name:'Renamed'}],rowCount:1});
    expect((await scheduledReportService.update('demo','s',{name:'Renamed'})).name).toBe('Renamed');
    expect(db.query.mock.calls[1][0]).not.toContain('next_run_at=');
  });
});

describe('User report records',()=>{
  it('lists only the viewer’s executions in history',async()=>{
    db.query.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rows:[{total:0}]});
    expect(await reportExecutionService.list('demo',{page:1,perPage:10},{viewer:'member',status:'completed'})).toEqual({executions:[],total:0});
    expect(db.query.mock.calls[0][0]).toContain('executed_by=$2');
  });
  it('filters snapshot access by execution owner',async()=>{
    db.query.mockResolvedValueOnce({rows:[]});
    expect(await reportExecutionService.findById('demo','id','member')).toBeNull();
    expect(db.query.mock.calls[0][1]).toEqual(['id','member']);
  });
  it('binds the owner for widget edits and removals',async()=>{
    db.query.mockResolvedValueOnce({rowCount:1,rows:[{id:'w',title:'Alerts'}]}).mockResolvedValueOnce({rowCount:1});
    await dashboardWidgetService.update('demo','me','w',{title:'Alerts'});
    await dashboardWidgetService.delete('demo','me','w');
    expect(db.query.mock.calls[0][1]).toEqual(['Alerts','w','me']);
    expect(db.query.mock.calls[1][1]).toEqual(['w','me']);
  });
  it('lists tenant and user specific bookmarks and rejects missing deletes',async()=>{
    db.query.mockResolvedValueOnce({rows:[{id:'b'}]}).mockResolvedValueOnce({rowCount:0});
    expect(await savedReportService.list('demo','me')).toEqual([{id:'b'}]);
    await expect(savedReportService.delete('demo','me','missing')).rejects.toThrow();
  });
  it('reports missing templates on updates and deletes',async()=>{
    db.query.mockResolvedValue({rows:[],rowCount:0});
    await expect(reportTemplateService.update('demo','unknown',{name:'New'})).rejects.toThrow();
    await expect(reportTemplateService.delete('demo','unknown')).rejects.toThrow();
  });
});
