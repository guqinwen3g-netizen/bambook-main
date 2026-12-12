import { afterEach, describe, expect, it } from 'vitest';
import { isForbiddenProductionHost, isPrivateOrSpecialIp, normalizeBaseUrl } from './platformProviders';

describe('platformProviders SSRF protection', () => {
  const prevNodeEnv = process.env.NODE_ENV;
  afterEach(() => {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  });

  it.each([
    'http://localhost:11434/v1',
    'https://localhost:8443/v1',
    'https://sub.localhost/v1',
    'http://127.0.0.1:11434/v1',
    'https://127.0.0.1/v1',
    'https://127.1.2.3/v1',
    'https://0.0.0.0/v1',
    'https://10.0.0.1/v1',
    'https://172.16.0.1/v1',
    'https://172.31.255.254/v1',
    'https://192.168.1.1/v1',
    'https://169.254.169.254/latest/meta-data', // AWS/GCP/Tencent metadata
    'https://100.100.100.200/latest/meta-data', // Alibaba CGNAT metadata
    'https://[::1]/v1',
    'http://[::1]:11434/v1',
    'https://[::ffff:127.0.0.1]/v1',
    'https://[::ffff:169.254.169.254]/v1',
    'https://[::ffff:10.0.0.5]/v1',
    'https://[fd00::1]/v1',
    'https://[fe80::1]/v1',
    'https://[::]/v1',
    'https://[0:0:0:0:0:0:0:1]/v1',
    'https://[::0:1]/v1',
    'https://[0::0]/v1',
    'https://[::ffff:0:127.0.0.1]/v1',
    'https://[::ffff:0:8.8.8.8]/v1',
    'https://[64:ff9b::127.0.0.1]/v1',
    'https://[64:ff9b::169.254.169.254]/v1',
    'https://[64:ff9b:1::1]/v1',
    'https://[64:ff9b:1::8.8.8.8]/v1',
    'https://[2002:7f00:1::1]/v1',
    'https://[2002:a9fe:a9fe::1]/v1',
    'https://[2002:0808:0808::1]/v1',
    'https://[2001::1]/v1',
    'https://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/v1',
    'https://[100::1]/v1',
    'https://[2001:db8::1]/v1',
    'https://[ff02::1]/v1',
    'https://0x7f000001/v1',
    'https://2130706433/v1',
    'https://redis/v1',
    'https://metadata.google.internal/v1',
    'https://metadata.goog/computeMetadata/v1',
    'https://sub.metadata.goog/v1',
    'https://metadata.tencentyun.com/latest/meta-data',
    'https://METADATA.TENCENTYUN.COM./latest/meta-data',
    'https://internal.tencentyun.com/v1',
    'https://mirrors.tencentyun.com/v1',
    'https://metadata.azure.com/metadata/instance',
    'https://metadata.nic.google/v1',
    'https://169.254.0.23/latest/meta-data',
    'https://api.default.svc/v1',
    'https://internal-gateway.local/v1',
    'http://api.openai.com/v1',
  ])('blocks private/loopback/internal/non-HTTPS URL in production: %s', (badUrl) => {
    process.env.NODE_ENV = 'production';
    expect(() => normalizeBaseUrl(badUrl)).toThrow();
  });

  it.each([
    'https://ark.cn-beijing.volces.com/api/v3/',
    'https://api.openai.com/v1',
    'https://api.anthropic.com/v1',
    'https://api.hunyuan.cloud.tencent.com/v1',
    'https://dashscope.aliyuncs.com/compatible-mode/v1',
    'https://8.8.8.8/v1',
    'https://[2001:4860:4860::8888]/v1',
    'https://[2606:4700:4700::1111]/v1',
  ])('allows public HTTPS AI endpoints in production: %s', (goodUrl) => {
    process.env.NODE_ENV = 'production';
    expect(normalizeBaseUrl(goodUrl)).toBe(goodUrl.replace(/\/+$/, ''));
  });

  it('still allows localhost/127.0.0.1/[::1] HTTP in non-production for local model debugging', () => {
    process.env.NODE_ENV = 'development';
    expect(normalizeBaseUrl('http://localhost:11434/v1/')).toBe('http://localhost:11434/v1');
    expect(normalizeBaseUrl('http://127.0.0.1:11434/v1')).toBe('http://127.0.0.1:11434/v1');
    expect(normalizeBaseUrl('http://[::1]:11434/v1')).toBe('http://[::1]:11434/v1');
  });

  it('correctly classifies public vs private/special hostnames including IPv6 bypass vectors', () => {
    expect(isForbiddenProductionHost('ark.cn-beijing.volces.com')).toBe(false);
    expect(isForbiddenProductionHost('172.32.0.1')).toBe(false);
    expect(isForbiddenProductionHost('2001:4860:4860::8888')).toBe(false);
    expect(isForbiddenProductionHost('172.16.0.1')).toBe(true);
    expect(isForbiddenProductionHost('::ffff:7f00:1')).toBe(true);
    expect(isForbiddenProductionHost('::ffff:a9fe:a9fe')).toBe(true);
    expect(isForbiddenProductionHost('0:0:0:0:0:0:0:1')).toBe(true);
    expect(isForbiddenProductionHost('::0:1')).toBe(true);
    expect(isForbiddenProductionHost('0::0')).toBe(true);
    expect(isForbiddenProductionHost('fe80::1%eth0')).toBe(true);
    expect(isForbiddenProductionHost('fe80::1%eth0.1')).toBe(true);
    expect(isForbiddenProductionHost('::1%lo0')).toBe(true);
    expect(isForbiddenProductionHost('::ffff:0:127.0.0.1')).toBe(true);
    expect(isForbiddenProductionHost('::ffff:0:8.8.8.8')).toBe(true);
    expect(isForbiddenProductionHost('64:ff9b::10.0.0.1')).toBe(true);
    expect(isForbiddenProductionHost('64:ff9b:1::8.8.8.8')).toBe(true);
    expect(isForbiddenProductionHost('2002:7f00:1::1')).toBe(true);
    expect(isForbiddenProductionHost('2001::1')).toBe(true);
    expect(isForbiddenProductionHost('100::1')).toBe(true);
    expect(isForbiddenProductionHost('2001:db8::1')).toBe(true);
    expect(isForbiddenProductionHost('0177.0.0.1')).toBe(true);
    expect(isForbiddenProductionHost('127.1')).toBe(true);
    expect(isForbiddenProductionHost('metadata.tencentyun.com')).toBe(true);
    expect(isForbiddenProductionHost('sub.tencentyun.com')).toBe(true);
    expect(isForbiddenProductionHost('api.hunyuan.cloud.tencent.com')).toBe(false);
    expect(isPrivateOrSpecialIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrSpecialIp('169.254.0.23')).toBe(true);
    expect(isPrivateOrSpecialIp('100.100.100.200')).toBe(true);
    expect(isPrivateOrSpecialIp('::ffff:169.254.169.254')).toBe(true);
    expect(isPrivateOrSpecialIp('fe80::1%eth0')).toBe(true);
    expect(isPrivateOrSpecialIp('not-an-ip')).toBe(true);
    expect(isPrivateOrSpecialIp('8.8.8.8')).toBe(false);
    expect(isPrivateOrSpecialIp('2001:4860:4860::8888')).toBe(false);
  });
});
