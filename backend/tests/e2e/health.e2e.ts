import {test,expect} from '@playwright/test';
test('liveness responds',async({request})=>{
  const response=await request.get('/health');
  expect(response.status()).toBe(200);
  expect((await response.json()).status).toBe('ok');
});
for (const dependency of ['database','redis']) {
  test(dependency+' reports healthy in readiness',async({request})=>{
    const response=await request.get('/ready');
    expect(response.status()).toBe(200);
    expect((await response.json()).checks[dependency].status).toBe('healthy');
  });
}
