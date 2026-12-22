import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reportTemplateService, reportExecutionService } from '../../../src/services/reporting.js';
import { queryReport } from '../../../src/services/report-query.js';
import { createTemplateSchema } from '../../../src/schemas/reporting.js';

const mocks = vi.hoisted(() => ({query:vi.fn()}));
vi.mock('../../../src/config/database.js',()=>({pool:mocks}));
vi.mock('../../../src/services/tenant.js',()=>({tenantService:{getSchemaName:()=> 'tenant_test'}}));
beforeEach(()=>mocks.query.mockReset());

describe('Reporting data and templates',()=>{
  it('validates report names and persistence fields',async()=>{
    expect(createTemplateSchema.safeParse({name:'',reportType:'issues'}).success).toBe(false);
    mocks.query.mockResolvedValueOnce({rows:[{id:'new-id',name:'Queue',report_type:'issues'}]});
    const row=await reportTemplateService.create('demo','member',{name:'Queue',reportType:'issues',queryConfig:{dataSource:'issues'}});
    expect(row.id).toBe('new-id');
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO tenant_test.report_templates'),['Queue','issues','{"dataSource":"issues"}','member']);
  });
  it('filters private templates in paginated results',async()=>{
    mocks.query.mockResolvedValueOnce({rows:[{name:'My template'}]}).mockResolvedValueOnce({rows:[{total:3}]});
    const data=await reportTemplateService.list('demo',{page:2,perPage:1},{viewer:'member'});
    expect(data.total).toBe(3);
    expect(mocks.query.mock.calls[0][0]).toContain('(is_public OR created_by=$1)');
    expect(mocks.query.mock.calls[0][1]).toEqual(['member',1,1]);
  });
  it('requires current data source permissions even when a template exists',async()=>{
    mocks.query.mockResolvedValueOnce({rows:[],rowCount:0});
    await expect(queryReport('tenant_test','member','issues',{}, {},{},20)).rejects.toThrow('access');
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
  it('builds grouped, sorted data with bound filter values and preserves labels',async()=>{
    mocks.query.mockResolvedValueOnce({rowCount:1}).mockResolvedValueOnce({rows:[{c0:'high',c1:8}]});
    const rows=await queryReport('tenant_test','member','issues',{columns:[{field:'priority'},{field:'id',aggregation:'count',label:'Total'}],sort:{field:'id',direction:'desc'},filters:[{field:'status',operator:'equals',value:'new'}]}, {},{},20);
    expect(rows.rows).toEqual([{priority:'high',Total:8}]);
    const [sql,args]=mocks.query.mock.calls[1];
    expect(sql).toContain('GROUP BY 1');expect(sql).toContain('ORDER BY 2 DESC');
    expect(args).toEqual(['new',21]);
  });
  it('rejects fields outside the selected report source',async()=>{
    mocks.query.mockResolvedValueOnce({rowCount:1});
    await expect(queryReport('tenant_test','member','issues',{columns:[{field:'unsupported'}]},{},{},20)).rejects.toThrow('Unknown report field');
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
  it('persists the exact result set when an execution completes',async()=>{
    mocks.query.mockResolvedValueOnce({rows:[{id:'t',report_type:'issues',query_config:{columns:[{field:'title'}]},output_format:'csv'}]})
      .mockResolvedValueOnce({rowCount:1}).mockResolvedValueOnce({rows:[{c0:'Mail delay'}]})
      .mockResolvedValueOnce({rows:[{id:'e',status:'completed',output_format:'csv'}]});
    const result=await reportExecutionService.execute('demo','member','t',{viewer:'member'});
    expect(result.execution.id).toBe('e');expect(result.data.rows).toEqual([{title:'Mail delay'}]);
    expect(JSON.parse(mocks.query.mock.calls[3][1][9])).toEqual(result.data);
  });
});
