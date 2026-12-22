import {randomUUID} from 'node:crypto';
import {test as base, expect, type APIRequestContext, type APIResponse} from '@playwright/test';

export async function json(response: APIResponse, status=200) {
  expect(response.status(), await response.text()).toBe(status);
  return response.json();
}

export async function register(request: APIRequestContext) {
  const slug = 'release-' + randomUUID().slice(0,8);
  const password = randomUUID()+'Aa1!';
  const email = 'operator@example.test';
  const response = await request.post('/v1/auth/register',{data:{
    tenantSlug:slug, tenantName:'Acceptance workspace', adminName:'Test operator', adminEmail:email,adminPassword:password,
  }});
  const account = await json(response,201);
  expect(response.headers()['set-cookie']).toMatch(/refreshToken=.*HttpOnly/i);
  expect(account).not.toHaveProperty('refreshToken');
  return {slug,email,password,userId:account.user.id,headers:{Authorization:'Bearer '+account.accessToken}};
}

export const test = base.extend<{operator: Awaited<ReturnType<typeof register>>}>({
  operator:async ({request},use) => use(await register(request)),
});
export {expect};
