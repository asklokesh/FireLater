import {test,expect,json,register} from './workspace';
import type {APIRequestContext} from '@playwright/test';

const path='/v1/integrations/webhooks';
const sample={name:'Release receiver',url:'https://webhook.acceptance.invalid/receive',events:['issue.created']};
async function create(request:APIRequestContext,headers:Record<string,string>,extra={}) {
  return (await json(await request.post(path,{headers,data:{...sample,...extra}}),201)).data;
}

test('a webhook can be created and its signing secret is only returned at creation',async({request,operator})=>{
  const hook=await create(request,operator.headers);
  expect(hook.secret).toBeTruthy();
  const fetched=await json(await request.get(path+'/'+hook.id,{headers:operator.headers}));
  expect(fetched.data.name).toBe(sample.name);
  expect(fetched.data).not.toHaveProperty('secret');
});
test('webhooks are listed within their tenant',async({request,operator})=>{
  const hook=await create(request,operator.headers);
  const other=await register(request);
  const listed=await json(await request.get(path,{headers:operator.headers}));
  expect(listed.data.some((item:{id:string})=>item.id===hook.id)).toBe(true);
  expect((await request.get(path+'/'+hook.id,{headers:other.headers})).status()).toBe(404);
});
test('an operator can update and deactivate their webhook',async({request,operator})=>{
  const headers=operator.headers;
  const hook=await create(request,headers);
  const changed=await json(await request.patch(path+'/'+hook.id,{headers,data:{name:'Disabled receiver',isActive:false}}));
  expect(changed.data).toMatchObject({name:'Disabled receiver',is_active:false});
});
test('deleting a receiver removes it',async({request,operator})=>{
  const hook=await create(request,operator.headers);
  expect((await request.delete(path+'/'+hook.id,{headers:operator.headers})).status()).toBe(204);
  expect((await request.get(path+'/'+hook.id,{headers:operator.headers})).status()).toBe(404);
});
test('unreachable test delivery reports an explicit failure',async({request,operator})=>{
  const hook=await create(request,operator.headers);
  const result=await json(await request.post(path+'/'+hook.id+'/test',{headers:operator.headers}));
  expect(result.data.success).toBe(false);
  expect(result.data.error).toBeTruthy();
});
test('delivery logs accept a valid status and reject invalid pagination',async({request,operator})=>{
  const hook=await create(request,operator.headers);
  const deliveries=path+'/'+hook.id+'/deliveries';
  expect((await json(await request.get(deliveries+'?status=failed',{headers:operator.headers}))).data).toEqual([]);
  expect((await request.get(deliveries+'?page=-1',{headers:operator.headers})).status()).toBe(400);
});
test('a receiver can store an event filter and private custom header',async({request,operator})=>{
  const hook=await create(request,operator.headers,{filters:{priority:'critical'},customHeaders:{'X-Release-Test':'test-only'}});
  expect(hook.filters).toEqual({priority:'critical'});
  expect(hook).not.toHaveProperty('custom_headers');
});
for(const [name,invalid] of Object.entries({url:{url:'invalid'},events:{events:[]},loopback:{url:'http://127.0.0.1/test'}})){
  test('rejects '+name+' configuration',async({request,operator})=>{
    expect((await request.post(path,{headers:operator.headers,data:{...sample,...invalid}})).status()).toBe(400);
  });
}
test('managing webhooks requires authentication',async({request})=>{
  expect((await request.get(path)).status()).toBe(401);
});
test('available webhook events include incident creation',async({request,operator})=>{
  const {data}=await json(await request.get(path+'/events',{headers:operator.headers}));
  expect(JSON.stringify(data)).toContain('issue.created');
});
