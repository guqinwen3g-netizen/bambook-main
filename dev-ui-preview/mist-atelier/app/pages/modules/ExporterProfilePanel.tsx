import { LoadingRows } from '../../PageLoading';
import { uiText } from '../../../../../services/interfaceLanguage';
/** 出口方档案：仅未归属公司的旧账号使用；公司账号的出口与收款资料在“公司资料”维护。 */
import React from 'react';
import { RefreshCw } from 'lucide-react';
import { Banner, Button, Card, CardHeader, EmptyState, Field, FormGrid, KeyValue, TextArea, TextInput, Toolbar, useToast } from '../../../../../components/mist';
import type {
  CompanyExporterProfileResponse,
  CompanyExporterProfileUpdateResponse,
  CompanyExporterProfileValue,
} from '../../../../../services/apiService';
import { getAuthHeaders } from '../../../../../services/authHeaders';
import { useMistSession } from '../../runtime/auth';
import { useRouteDraft } from './useRouteDraft';
import { useUnsavedGuard } from './useUnsavedGuard';
import { FailureNotice } from '../../runtime/FailureNotice';

const EXPORTER_PROFILE_ENDPOINT = '/api/v1/config/company.exporterProfile';

function describeForbiddenError(status: number, serverMessage?: string): string | null {
  if (status !== 403 || !serverMessage || /[一-龥]/.test(serverMessage)) return null;
  const isScope = serverMessage.includes('INSUFFICIENT_SCOPE');
  const isLegacyRole = /^insufficient role/i.test(serverMessage.trim());
  if (!isScope && !isLegacyRole) return null;
  const scopes: string[] = [];
  const listed = serverMessage.match(/need one of \[([^\]]+)\]/i);
  if (listed) {
    for (const item of listed[1].split(',')) {
      const trimmed = item.trim();
      if (trimmed) scopes.push(trimmed);
    }
  } else {
    for (const match of serverMessage.matchAll(/[a-z][a-z0-9]*(:[a-z0-9-]+)+/gi)) scopes.push(match[0]);
  }
  const unique = Array.from(new Set(scopes));
  return unique.length
    ? `当前账号没有这一步需要的权限，需要其一：${unique.join('、')}。请找管理员在角色权限里开通后重试。`
    : '当前账号没有这一步需要的权限，请找管理员在角色权限里开通后重试。';
}

async function requestExporterProfile<T>(init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(EXPORTER_PROFILE_ENDPOINT, {
      ...init,
      credentials: 'include',
      headers: {
        ...getAuthHeaders(),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  } catch (e: unknown) {
    if (e instanceof Error && e.name === 'AbortError') throw e;
    throw Object.assign(
      new Error('网络请求失败：无法连接到服务器，请检查网络连接或服务地址配置'),
      { code: 'NETWORK_ERROR', cause: e },
    );
  }
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const errObj = typeof data?.error === 'object' && data.error !== null ? data.error as Record<string, unknown> : undefined;
    const serverMessage =
      (typeof data?.message === 'string' && data.message)
      || (typeof data?.error === 'string' ? data.error : typeof errObj?.message === 'string' ? errObj.message : undefined);
    const approvalRequestId =
      (typeof data?.approvalRequestId === 'string' && data.approvalRequestId)
      || (typeof errObj?.approvalRequestId === 'string' && errObj.approvalRequestId)
      || undefined;
    const baseMessage = serverMessage || `HTTP ${response.status}`;
    const forbiddenCopy = describeForbiddenError(response.status, serverMessage);
    const message = forbiddenCopy
      ? forbiddenCopy
      : approvalRequestId && !baseMessage.includes(approvalRequestId)
        ? `${baseMessage}（已发起审批单 ${approvalRequestId}，请至审批中心处理）`
        : baseMessage;
    throw Object.assign(new Error(message), {
      code:
        (typeof errObj?.code === 'string' && errObj.code)
        || (typeof data?.code === 'string' && data.code)
        || (typeof data?.error === 'string' && /^[A-Z][A-Z0-9_]+$/.test(data.error) ? data.error : undefined),
      approvalRequestId,
      status: response.status,
    });
  }
  return data as T;
}

const exporterFields: Array<{ key: keyof CompanyExporterProfileValue; label: string }> = [
  { key: 'nameEn', label: '出口方英文名' },
  { key: 'beneficiary', label: '受益人' },
  { key: 'addressEn', label: '英文地址' },
  { key: 'bankName', label: '银行名称' },
  { key: 'swiftCode', label: 'SWIFT' },
  { key: 'bankAddress', label: '银行地址' },
  { key: 'usdAccountNumber', label: 'USD收款账号' },
];

const exporterSnapshot = (value: CompanyExporterProfileValue | null, reason: string) =>
  value ? JSON.stringify([exporterFields.map(f => value[f.key] ?? ''), reason]) : '';

export function ExporterProfilePanel() {
  const session = useMistSession();
  const [value, setValue] = React.useState<CompanyExporterProfileValue | null>(null);
  const [baseline, setBaseline] = React.useState<CompanyExporterProfileValue | null>(null);
  const [version, setVersion] = React.useState<number | null>(null);
  const [configured, setConfigured] = React.useState<boolean | null>(null);
  const [reason, setReason] = React.useState('');
  const [error, setError] = useRouteDraft('');
  const [busy, setBusy] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const key = React.useRef(session.sessionKey);
  key.current = session.sessionKey;
  const sequence = React.useRef(0);
  const toast = useToast();
  const canWrite = session.hasPermission('dictionary:write') && session.hasRole('owner', 'admin');
  const dirty =
    canWrite &&
    value !== null &&
    baseline !== null &&
    exporterSnapshot(value, reason) !== exporterSnapshot(baseline, '');
  const unsaved = useUnsavedGuard({ dirty });

  const read = React.useCallback(async () => {
    const serial = ++sequence.current;
    const bound = key.current;
    setLoading(true);
    setError('');
    try {
      const response = await requestExporterProfile<CompanyExporterProfileResponse>({ method: 'GET' });
      if (serial === sequence.current && bound === key.current) {
        setValue(response.value);
        setBaseline(response.value);
        setReason('');
        setVersion(response.version);
        setConfigured(response.configured ?? !response.isDefault);
        unsaved.restore();
      }
    } catch (e) {
      if (serial === sequence.current && bound === key.current) {
        setError(e instanceof Error ? e.message : '配置读取失败');
      }
    } finally {
      if (serial === sequence.current && bound === key.current) {
        setLoading(false);
      }
    }
  }, [unsaved.restore]);

  React.useEffect(() => {
    setValue(null);
    setBaseline(null);
    setVersion(null);
    setConfigured(null);
    setReason('');
    void read();
    return () => {
      sequence.current++;
    };
  }, [session.sessionKey, read]);

  const save = async () => {
    if (!value || !canWrite || busy || loading) return;
    const bound = key.current;
    const wasDirty = dirty;
    setBusy(true);
    setError('');
    unsaved.release();
    try {
      const result = await requestExporterProfile<CompanyExporterProfileUpdateResponse>({
        method: 'PUT',
        body: JSON.stringify({ value, reason }),
      });
      if (bound === key.current) {
        setValue(result.value);
        setBaseline(result.value);
        setVersion(result.version);
        setConfigured(Boolean(result.value?.nameEn?.trim()));
        setReason('');
        if (!wasDirty) unsaved.restore();
        toast('服务器配置已保存');
      }
    } catch (e) {
      if (bound === key.current) {
        unsaved.restore();
        setError(e instanceof Error ? e.message : '配置保存失败');
      }
    } finally {
      if (bound === key.current) setBusy(false);
    }
  };

  return (
    <>
      <Toolbar
        right={
          <Button icon={RefreshCw} disabled={busy} loading={loading} onClick={() => unsaved.guard(() => void read())}>
            {uiText('重新读取')}
          </Button>
        }
      >
        <span className="mist-note">{uiText('维护服务器出口方档案。变更进入系统配置历史，由现有权限核验。')}</span>
      </Toolbar>
      {error && <FailureNotice title={'配置操作未完成'} detail={error} />}
      {configured === false && (
        <Banner tone="warn" title={uiText('尚未配置出口方档案')}>
          {uiText('报价单、合同、商业发票、装箱单等单据在填写前无法生成。请填写公司英文名与地址等信息后保存；首次填写银行信息需同时填写变更原因。')}
        </Banner>
      )}
      <section className="mist-grid">
        <Card className="mist-col-8">
          <CardHeader
            title={uiText('出口方与收款档案')}
            sub={uiText(version === null ? undefined : configured === false ? '未配置' : '服务器版本 ' + version)}
          />
          <div className="mist-card-body">
            {value ? (
              <>
                <FormGrid>
                  {exporterFields.map(f => (
                    <Field key={f.key} label={uiText(f.label)} required={f.key === 'nameEn'}>
                      <TextInput
                        value={value[f.key] ?? ''}
                        disabled={!canWrite || busy}
                        onChange={e => setValue({ ...value, [f.key]: e.target.value })}
                      />
                    </Field>
                  ))}
                  <Field label={uiText('变更原因（银行字段变更必填）')} full>
                    <TextArea value={reason} disabled={!canWrite || busy} onChange={e => setReason(e.target.value)} />
                  </Field>
                </FormGrid>
                <Button variant="primary" disabled={!canWrite || busy || loading} loading={busy} onClick={() => void save()}>
                  {uiText('保存服务器配置')}
                </Button>
              </>
            ) : loading ? (
              <LoadingRows label="正在读取服务器配置" />
            ) : (
              <EmptyState title={uiText('尚未读取配置')} description={uiText('请通过重新读取重试。')} />
            )}
          </div>
        </Card>
        <Card className="mist-col-4">
          <CardHeader title={uiText('当前账号权限')} />
          <KeyValue
            items={[
              { label: '账号', value: session.user?.displayName ?? '—' },
              {
                label: '岗位',
                value:
                  session.user?.roleLabels?.map(r => r.name).join('、') || session.user?.roles.join('、') || '—',
              },
              { label: '配置编辑', value: uiText(canWrite ? '具备编辑条件；保存时服务器复核' : '只读') },
            ]}
          />
        </Card>
      </section>
      {unsaved.dialog}
    </>
  );
}
