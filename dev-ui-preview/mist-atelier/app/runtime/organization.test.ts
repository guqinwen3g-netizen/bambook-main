import { afterEach, describe, expect, it, vi } from 'vitest';
import { departmentOptions, organizationApi } from './organization';

describe('assignable department hierarchy', () => {
  it('keeps nested business departments available with their parent path', () => {
    expect(departmentOptions([
      { id: 'root', name: '雾织', parentId: null },
      { id: 'business', name: '业务中心', parentId: 'root' },
      { id: 'fabric', name: '面料事业部', parentId: 'business' },
      { id: 'garment', name: '成衣事业部', parentId: 'business' },
    ])).toEqual([
      { value: 'business', label: '业务中心', preserveLabel: true },
      { value: 'garment', label: '业务中心 / 成衣事业部', preserveLabel: true },
      { value: 'fabric', label: '业务中心 / 面料事业部', preserveLabel: true },
    ]);
  });
  it('distinguishes departments under separate company roots and excludes inactive branches', () => {
    expect(departmentOptions([
      { id: 'a', name: '雾织', parentId: null },
      { id: 'b', name: '兰川', parentId: null },
      { id: 'a-finance', name: '财务部', parentId: 'a' },
      { id: 'b-finance', name: '财务部', parentId: 'b' },
      { id: 'old', name: '旧部门', parentId: 'a', status: 'inactive' },
      { id: 'old-child', name: '旧分部', parentId: 'old' },
    ])).toEqual([{ value: 'a-finance', label: '雾织 / 财务部', preserveLabel: true }, { value: 'b-finance', label: '兰川 / 财务部', preserveLabel: true }]);
  });
});

describe('W58 organizationApi error sanitization', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('maps raw network failure and scrubs leaked scope strings on 403/401', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')));
    await expect(organizationApi.listRoles()).rejects.toThrow('无法连接到服务器，请检查网络后重试');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      error: 'FORBIDDEN',
      message: '缺少权限 [users:admin]',
    }), { status: 403, headers: { 'Content-Type': 'application/json' } })));
    await expect(organizationApi.listRoles()).rejects.toThrow('当前账号没有这项操作的权限');

    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')));
    await expect(organizationApi.exportAuditLogs({})).rejects.toThrow('无法连接到服务器，审计日志导出失败');
  });

  it('preserves Chinese business errors from HTTP responses and non-network rejections while handling AbortError and 401', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new DOMException('aborted', 'AbortError')));
    await expect(organizationApi.listRoles()).rejects.toThrow('请求超时，请检查网络后重试');

    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('请在人事管理中办理复职或返聘。')));
    await expect(organizationApi.updateAccount('u1', { status: 'active' })).rejects.toThrow('请在人事管理中办理复职或返聘。');

    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('缺少权限 [users:admin]')));
    await expect(organizationApi.listRoles()).rejects.toThrow('请求未完成，请重试');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      error: 'EMPLOYMENT_RESTORATION_REQUIRED',
      message: '请在人事管理中办理复职或返聘。',
    }), { status: 409, headers: { 'Content-Type': 'application/json' } })));
    await expect(organizationApi.updateAccount('u1', { status: 'active' })).rejects.toThrow('请在人事管理中办理复职或返聘。');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      error: 'UNAUTHORIZED',
      message: 'Token expired',
    }), { status: 401, headers: { 'Content-Type': 'application/json' } })));
    await expect(organizationApi.listRoles()).rejects.toThrow('登录已失效，请重新登录');
  });
});
