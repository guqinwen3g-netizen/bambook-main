import { afterEach, describe, expect, it } from 'vitest';
import { BAMBOOK_PUBLIC_ORIGINS, loginEntryForHost, publicEntryForHost, publicHostname, publicOriginAllowed, samePublicOrigin } from './bambookPublicOrigins';

const SAVED_COMPANY_HOSTS = process.env.BAMBOOK_PUBLIC_COMPANY_HOSTS;
const SAVED_ADMIN_HOSTS = process.env.BAMBOOK_PUBLIC_ADMIN_HOSTS;

afterEach(() => {
  if (SAVED_COMPANY_HOSTS === undefined) delete process.env.BAMBOOK_PUBLIC_COMPANY_HOSTS;
  else process.env.BAMBOOK_PUBLIC_COMPANY_HOSTS = SAVED_COMPANY_HOSTS;
  if (SAVED_ADMIN_HOSTS === undefined) delete process.env.BAMBOOK_PUBLIC_ADMIN_HOSTS;
  else process.env.BAMBOOK_PUBLIC_ADMIN_HOSTS = SAVED_ADMIN_HOSTS;
});

describe('public Bambook entries', () => {
  it.each([
    ['bambook.sylway.cloud', 'platform-login', 'company'],
    ['bambook-admin.sylway.cloud', 'cockpit', 'platform'],
    ['BAMBOOK-ADMIN.SYLWAY.CLOUD:443', 'register', 'platform'],
    ['bambook-dev.sylway.cloud', 'platform-login', 'company'],
    ['localhost:3002', 'platform-login', 'platform'],
    ['localhost:3002', 'login', 'company'],
  ])('resolves %s at %s to %s', (host, view, expected) => expect(loginEntryForHost(host, view)).toBe(expected));

  it.each([
    'bambook-admin.sylway.cloud.evil.test',
    'jiangsupanda.com',
    'bambook.jiangsupanda.com',
    'jiangsupanda.com.evil.test',
    'evil.test',
    'bambook-customer.sylway.cloud',
    'bambook-supplier.sylway.cloud',
  ])('does not activate a portal for %s', host => expect(publicEntryForHost(host)).toBeNull());

  it.each(['admin@bambook-admin.sylway.cloud', 'bambook-admin.sylway.cloud/path', 'bambook-admin.sylway.cloud?x=1'])('rejects malformed host %s', host => expect(publicHostname(host)).toBe(''));

  it('keeps customer and supplier addresses reserved separately', () => {
    expect(BAMBOOK_PUBLIC_ORIGINS.customer).toBe('https://bambook-customer.sylway.cloud');
    expect(BAMBOOK_PUBLIC_ORIGINS.supplier).toBe('https://bambook-supplier.sylway.cloud');
  });

  it('retains bambook-dev.sylway.cloud as company host and drops retired jiangsupanda.com hosts', () => {
    expect(publicEntryForHost('bambook-dev.sylway.cloud')).toBe('company');
    expect(samePublicOrigin('bambook-dev.sylway.cloud', 'https://bambook-dev.sylway.cloud')).toBe(true);
    expect(publicEntryForHost('jiangsupanda.com')).toBeNull();
    expect(publicEntryForHost('bambook.jiangsupanda.com')).toBeNull();
    expect(samePublicOrigin('jiangsupanda.com', 'https://jiangsupanda.com')).toBe(false);
    expect(publicOriginAllowed('bambook-admin.sylway.cloud', 'https://bambook-dev.sylway.cloud')).toBe(false);
    expect(publicOriginAllowed('bambook-dev.sylway.cloud', 'https://bambook-admin.sylway.cloud')).toBe(false);
  });

  it('supports configuring extra public hosts via BAMBOOK_PUBLIC_COMPANY_HOSTS and BAMBOOK_PUBLIC_ADMIN_HOSTS', () => {
    process.env.BAMBOOK_PUBLIC_COMPANY_HOSTS = 'erp.custom-co.com, https://app.custom-co.com, *.wildcard.test, localhost';
    process.env.BAMBOOK_PUBLIC_ADMIN_HOSTS = 'ops-admin.custom-co.com, https://console.custom-co.com';

    expect(publicEntryForHost('erp.custom-co.com')).toBe('company');
    expect(publicEntryForHost('app.custom-co.com')).toBe('company');
    expect(publicEntryForHost('ops-admin.custom-co.com')).toBe('platform');
    expect(publicEntryForHost('console.custom-co.com')).toBe('platform');
    // 拒绝通配符和 localhost 配置项
    expect(publicEntryForHost('foo.wildcard.test')).toBeNull();
    expect(publicEntryForHost('localhost')).toBeNull();
    // 新增平台域仍然严格禁止来自公司域的跨源凭证请求
    expect(publicOriginAllowed('ops-admin.custom-co.com', 'https://erp.custom-co.com')).toBe(false);
    expect(publicOriginAllowed('ops-admin.custom-co.com', 'https://ops-admin.custom-co.com')).toBe(true);
    expect(publicOriginAllowed('erp.custom-co.com', 'https://ops-admin.custom-co.com')).toBe(false);
  });

  it('does not grant browser access between public company and platform origins', () => {
    expect(publicOriginAllowed('bambook-admin.sylway.cloud', 'https://bambook.sylway.cloud')).toBe(false);
    expect(publicOriginAllowed('bambook.sylway.cloud', 'https://bambook-admin.sylway.cloud')).toBe(false);
    expect(publicOriginAllowed('bambook-admin.sylway.cloud', 'https://evil.test')).toBe(false);
    expect(publicOriginAllowed('bambook-admin.sylway.cloud', 'https://user@bambook-admin.sylway.cloud')).toBe(false);
    expect(publicOriginAllowed('bambook-admin.sylway.cloud', 'https://bambook-admin.sylway.cloud')).toBe(true);
    expect(publicOriginAllowed('bambook-admin.sylway.cloud')).toBe(true);
  });
});
