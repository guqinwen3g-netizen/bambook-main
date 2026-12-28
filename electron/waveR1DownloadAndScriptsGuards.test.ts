import { describe, expect, it } from 'vitest';
import { isAllowedDownloadUrlChain } from './mainSecurity';
import { resolveInside } from '../scripts/wiki-lib.mjs';
import { renderManualFigure } from '../scripts/manual-media.mjs';
import { polish } from '../scripts/wiki-build.mjs';

describe('Wave R1 Electron 下载拦截与文档脚本安全防护', () => {
  const ORIGINS = ['https://bambook.sylway.cloud', 'https://bambook-admin.sylway.cloud'];

  it('R1 P1-7: isAllowedDownloadUrlChain 放行同源与同源 blob: 链，拦截外链/data:/重定向链', () => {
    expect(isAllowedDownloadUrlChain(['https://bambook.sylway.cloud/api/export/1.xlsx'], ORIGINS)).toBe(true);
    expect(isAllowedDownloadUrlChain(['blob:https://bambook.sylway.cloud/123e4567-e89b-12d3-a456-426614174000'], ORIGINS)).toBe(true);
    expect(isAllowedDownloadUrlChain([], ORIGINS)).toBe(false);
    expect(isAllowedDownloadUrlChain(['data:text/html,<script>alert(1)</script>'], ORIGINS)).toBe(false);
    expect(isAllowedDownloadUrlChain(['https://evil.example/dropper.dmg'], ORIGINS)).toBe(false);
    expect(isAllowedDownloadUrlChain(['https://bambook.sylway.cloud/ok', 'https://evil.example/redirect.dmg'], ORIGINS)).toBe(false);
    expect(isAllowedDownloadUrlChain(['blob:https://evil.example/123e4567-e89b-12d3-a456-426614174000'], ORIGINS)).toBe(false);
  });

  it('R1 P1-8 & P2-6: resolveInside 阻断路径穿越，renderManualFigure 与 polish 转义恶意属性', () => {
    expect(resolveInside('/tmp/base', 'assets/a.png')).toBe('/tmp/base/assets/a.png');
    expect(resolveInside('/tmp/base', 'assets/../../etc/passwd.gif')).toBeNull();
    expect(resolveInside('/tmp/base', '/etc/passwd')).toBeNull();

    // 路径穿越 .gif 不渲染成 demo 动画，且 alt 中 HTML 标签被安全转义
    const badGif = renderManualFigure(' src="assets/../../etc/passwd.gif" alt="<img src=x onerror=alert(1)>"');
    expect(badGif).not.toContain('data-animation');
    expect(badGif).not.toContain('<img src=x onerror=alert(1)>');
    expect(badGif).toContain('&lt;img src=x onerror=alert(1)&gt;');

    const safeHeading = polish('<h2>标题</h2>', 'x" onclick="alert(1)-');
    expect(safeHeading).not.toContain('" onclick="');
    expect(safeHeading).toContain('&quot;');
  });
});
