import { describe, expect, it } from 'vitest';
import { DESKTOP_DEFAULT_ORIGIN, desktopAppOrigin, isTrustedOrigin, trustedOrigins } from './appOrigin';

describe('desktop app origin', () => {
  it('defaults to the company HTTPS site and accepts only a bare https override', () => {
    expect(DESKTOP_DEFAULT_ORIGIN).toBe('https://bambook.sylway.cloud');
    expect(desktopAppOrigin({})).toBe(DESKTOP_DEFAULT_ORIGIN);
    expect(desktopAppOrigin({ BAMBOOK_DESKTOP_ORIGIN: 'https://bambook-dev.sylway.cloud' })).toBe('https://bambook-dev.sylway.cloud');
    expect(desktopAppOrigin({ BAMBOOK_DESKTOP_ORIGIN: 'https://bambook-dev.sylway.cloud/' })).toBe('https://bambook-dev.sylway.cloud');
    for (const bad of ['http://bambook.sylway.cloud', 'https://u:p@evil.example', 'https://evil.example/path', 'https://evil.example/?x=1', 'file:///tmp/index.html', 'not a url'])
      expect(desktopAppOrigin({ BAMBOOK_DESKTOP_ORIGIN: bad })).toBe(DESKTOP_DEFAULT_ORIGIN);
    // Packaged mode restricts overrides to sylway.cloud subdomains
    expect(desktopAppOrigin({ BAMBOOK_DESKTOP_ORIGIN: 'https://bambook-dev.sylway.cloud' }, true)).toBe('https://bambook-dev.sylway.cloud');
    expect(desktopAppOrigin({ BAMBOOK_DESKTOP_ORIGIN: 'https://evil.example' }, true)).toBe(DESKTOP_DEFAULT_ORIGIN);
    expect(desktopAppOrigin({ BAMBOOK_DESKTOP_ORIGIN: 'https://evil-sylway.cloud' }, true)).toBe(DESKTOP_DEFAULT_ORIGIN);
  });

  it('trusts only exact origins, never file:// or look-alike hosts', () => {
    const allowed = trustedOrigins('https://bambook.sylway.cloud', 'http://localhost:5173/');
    expect(allowed).toEqual(['https://bambook.sylway.cloud', 'http://localhost:5173']);
    expect(isTrustedOrigin('https://bambook.sylway.cloud/?view=assistant', allowed)).toBe(true);
    expect(isTrustedOrigin('http://localhost:5173/index.html', allowed)).toBe(true);
    for (const url of ['file:///Users/x/out/renderer/index.html', 'https://bambook.sylway.cloud.evil.example/', 'http://bambook.sylway.cloud/', 'https://bambook.sylway.cloud:8443/', 'https://u:p@bambook.sylway.cloud/', 'about:blank', 'garbage'])
      expect(isTrustedOrigin(url, allowed)).toBe(false);
  });

  it('without a dev server only the company origin is trusted and non-http(s) or userinfo origins are rejected', () => {
    expect(trustedOrigins('https://bambook.sylway.cloud')).toEqual(['https://bambook.sylway.cloud']);
    expect(trustedOrigins('https://bambook.sylway.cloud', 'not a url')).toEqual(['https://bambook.sylway.cloud']);
    expect(trustedOrigins('file:///etc/passwd', 'javascript:alert(1)')).toEqual([]);
    expect(trustedOrigins('https://user:pass@bambook.sylway.cloud', 'http://u:p@localhost:3000')).toEqual([]);
    expect(trustedOrigins('https://bambook.sylway.cloud', 'https://bambook.sylway.cloud/')).toEqual(['https://bambook.sylway.cloud']);
  });
});
