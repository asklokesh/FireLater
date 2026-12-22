import { expect, test } from '@playwright/test';
import { json, register } from './workspace';

test('preview and import Jira and BMC Remedy exports from the administration page', async ({
  page,
  playwright,
}) => {
  const api = await playwright.request.newContext({ baseURL: process.env.API_BASE_URL });
  try {
    const account = await register(api);
    await page.goto('/login');
    await page.getByLabel('Organization', { exact: true }).fill(account.slug);
    await page.getByLabel('Email address').fill(account.email);
    await page.getByLabel('Password', { exact: true }).fill(account.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/admin/import');
    for (const fixture of [
      {
        source: 'jira',
        entity: 'incident',
        filename: 'issues.json',
        title: 'Certificate renewal',
        status: 'new',
        content: JSON.stringify({
          issues: [
            {
              key: 'OPS-806',
              fields: {
                summary: 'Certificate renewal',
                status: { name: 'To Do' },
                priority: { name: 'Highest' },
              },
            },
          ],
        }),
      },
      {
        source: 'bmc_remedy',
        entity: 'request',
        filename: 'service-requests.csv',
        title: 'Repair terminal',
        status: 'completed',
        content: 'Request Number,Summary,Status,Priority\nRMD-305,Repair terminal,Fulfilled,2-High\n',
      },
    ]) {
      await page.getByRole('combobox',{name:'Source',exact:true}).selectOption(fixture.source);
      await page.getByRole('combobox',{name:'Record type',exact:true}).selectOption(fixture.entity);
      await page
        .getByLabel('Source file')
        .setInputFiles({
          name: fixture.filename,
          mimeType: fixture.source === 'jira' ? 'application/json' : 'text/csv',
          buffer: Buffer.from(fixture.content),
        });
      await page.getByRole('button', { name: 'Preview file' }).click();
      const row = page.getByRole('row').filter({ hasText: fixture.title });
      await expect(row).toContainText(fixture.status);
      await page.getByRole('button', { name: 'Import records', exact: true }).click();
      await expect(page.getByRole('status').filter({ hasText: '1 imported' })).toBeVisible();
    }
    const jobs = await json(await api.get('/v1/migration', { headers: account.headers }));
    expect(jobs).toEqual(
      expect.arrayContaining(
        ['jira', 'bmc_remedy'].map((sourceSystem) =>
          expect.objectContaining({ sourceSystem, status: 'completed', successfulRecords: 1 }),
        ),
      ),
    );
  } finally {
    await api.dispose();
  }
});

test('import complete ZIP packages and read each record history and binary attachment',async({page,playwright})=>{
  const {execFileSync}=await import('node:child_process');
  const {mkdtemp,readFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {resolve,join}=await import('node:path');
  const tmp=await mkdtemp(join(tmpdir(),'firelater-browser-import-'));
  const api=await playwright.request.newContext({baseURL:process.env.API_BASE_URL});
  try{
    const user=await register(api);
    await page.goto('/login');
    await page.getByLabel('Organization',{exact:true}).fill(user.slug);
    await page.getByLabel('Email address').fill(user.email);
    await page.getByLabel('Password',{exact:true}).fill(user.password);
    await page.getByRole('button',{name:'Sign in',exact:true}).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    for(const [source,entity,title,area,events,filename,fileId,author] of [
      ['servicenow','change','Archive the billing release','changes',3,'evidence.gz','binary1','legacy.operator'],
      ['jira','incident','Recover processing','issues',2,'backup.gz','31','Former agent'],
      ['bmc_remedy','request','Restore directory','requests',1,'proof.gz','proof.gz','legacy.person'],
    ] as const){
      const fixture=resolve('tests/fixtures/import',source);
      const archive=join(tmp,source+'.zip');
      execFileSync('python3',['../scripts/package-import.py',source,entity,fixture,archive]);
      await page.goto('/admin/import');
      await page.getByRole('combobox',{name:'Source',exact:true}).selectOption(source);
      await page.getByRole('combobox',{name:'Record type',exact:true}).selectOption(entity);
      await page.getByLabel('Source file').setInputFiles(archive);
      await page.getByRole('button',{name:'Preview file'}).click();
      await expect(page.getByRole('heading',{name:'Preview · '+source+'.zip'})).toBeVisible();
      await expect(page.getByText(events+' history '+(events===1?'event':'events')+' · 1 attachment')).toBeVisible();
      await page.getByRole('button',{name:'Import records',exact:true}).click();
      await page.getByRole('link',{name:title,exact:true}).click();
      await expect(page).toHaveURL(new RegExp('/'+area+'/[a-f0-9-]+$'));
      const files=page.getByRole('region',{name:/attachments$/i});
      await expect(files).toContainText(author);
      const download=page.waitForEvent('download');
      await files.getByRole('button',{name:new RegExp(filename)}).click();
      const saved=await download;
      expect(saved.suggestedFilename()).toBe(filename);
      expect(await readFile((await saved.path())!)).toEqual(await readFile(join(fixture,'files',fileId)));
      if(entity==='request') await page.getByRole('button',{name:'History',exact:true}).click();
      const history=page.getByRole('region',{name:'Imported history',exact:true});
      await expect(history.getByRole('listitem')).toHaveCount(events);
      await expect(history).toContainText(source);
    }
  }finally{await api.dispose();await rm(tmp,{recursive:true,force:true});}
});
