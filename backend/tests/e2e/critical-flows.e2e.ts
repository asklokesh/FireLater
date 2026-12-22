import { test, expect, json } from './workspace';

test('a workspace owner can sign in, rotate the session, and sign out', async ({request,operator}) => {
  const {slug,email,password}=operator;
  const login=await json(await request.post('/v1/auth/login',{data:{tenant:slug,email,password}}));
  expect(login.user.email).toBe(email);
  expect(login).not.toHaveProperty('refreshToken');
  const refreshed=await json(await request.post('/v1/auth/refresh',{data:{tenant:slug}}));
  const headers={Authorization:'Bearer '+refreshed.accessToken};
  expect((await json(await request.get('/v1/auth/me',{headers}))).id).toBe(operator.userId);
  const beforeLogout = (await request.storageState()).cookies.find(c=>c.name==='refreshToken');
  expect(beforeLogout).toBeTruthy();
  expect((await request.post('/v1/auth/logout',{headers})).status()).toBe(200);
  expect((await request.storageState()).cookies.some(c=>c.name==='refreshToken')).toBe(false);
  expect((await request.post('/v1/auth/refresh',{data:{tenant:slug}})).status()).toBe(400);
  expect((await request.post('/v1/auth/refresh',{headers:{cookie:'refreshToken='+beforeLogout!.value},data:{tenant:slug}})).status()).toBe(401);
});
test('invalid credentials cannot sign in',async({request,operator})=>{
  expect((await request.post('/v1/auth/login',{data:{tenant:operator.slug,email:operator.email,password:'wrongpass'}})).status()).toBe(401);
});
test('registration validates required inputs',async({request})=>{
  expect((await request.post('/v1/auth/register',{data:{tenantSlug:'invalid space'}})).status()).toBe(400);
});
test('an operator can track and resolve an issue',async({request,operator})=>{
  const headers=operator.headers;
  const opened=await json(await request.post('/v1/issues',{headers,data:{title:'Acceptance incident',assignedTo:operator.userId}}),201);
  const id=opened.id ?? opened.issue.id;
  const path='/v1/issues/'+id;
  expect((await request.post(path+'/status',{headers,data:{status:'in_progress'}})).status()).toBe(200);
  expect((await request.post(path+'/status',{headers,data:{status:'resolved'}})).status()).toBe(200);
  const detail=await json(await request.get(path,{headers}));
  expect((detail.issue ?? detail).status).toBe('resolved');
});
test('issue creation validates input',async({request,operator})=>{
  expect((await request.post('/v1/issues',{headers:operator.headers,data:{}})).status()).toBe(400);
});
test('a change progresses from draft through approval',async({request,operator})=>{
  const headers=operator.headers;
  const record=await json(await request.post('/v1/changes',{headers,data:{title:'Upgrade service runtime',type:'standard'}}),201);
  const path='/v1/changes/'+record.id;
  expect((await json(await request.post(path+'/submit',{headers}))).status).toBe('submitted');
  expect((await json(await request.post(path+'/approve',{headers,data:{comments:'Reviewed'}}))).status).toBe('approved');
  expect((await json(await request.get(path,{headers}))).status).toBe('approved');
});
test('a saved on-call schedule can be edited and retrieved',async({request,operator})=>{
  const headers=operator.headers;
  const record=await json(await request.post('/v1/oncall/schedules',{headers,data:{name:'Operations',timezone:'America/New_York'}}),201);
  const path='/v1/oncall/schedules/'+record.id;
  await json(await request.put(path,{headers,data:{name:'Primary operations'}}));
  expect((await json(await request.get(path,{headers}))).name).toBe('Primary operations');
});
for (const decision of ['approve','reject'] as const) {
  test('assigned approver can '+decision+' a new catalog request',async({request,operator})=>{
    const headers=operator.headers;
    const group=await json(await request.post('/v1/groups',{headers,data:{name:'Reviewers'}}),201);
    expect((await request.post('/v1/groups/'+group.id+'/members',{headers,data:{userId:operator.userId}})).status()).toBe(201);
    const item=await json(await request.post('/v1/catalog/items',{headers,data:{name:'Access request',
      formSchema:{fields:[{name:'reason',label:'Reason',type:'text'}]},approvalRequired:true,approvalGroupId:group.id,isActive:true}}),201);
    const record=await json(await request.post('/v1/requests',{headers,data:{catalogItemId:item.id,formData:{reason:'Rotation'}}}),201);
    const queue=await json(await request.get('/v1/requests/pending-approvals',{headers}));
    const approval=queue.data.find((row:{request_id:string})=>row.request_id===record.id);
    expect(approval.id).not.toBe(record.id);
    const result=await json(await request.post('/v1/requests/'+record.id+'/approvals/'+approval.id+'/'+decision,
      {headers,data:{comments:'Reviewed access policy'}}));
    expect(result.status).toBe(decision==='approve'?'approved':'rejected');
  });
}
