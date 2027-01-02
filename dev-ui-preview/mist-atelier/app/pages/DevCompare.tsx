import { uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
/** BB-DEV-11：同一开发案多版本并排对比（QC、需求方意见、关键规格），每列标明版本 / 轮次 / 工厂来源；缺失如实显示。 */
import React from 'react';
import { ArrowRight, X } from 'lucide-react';
import { Banner, Button, Card, CardHeader, Mono, TextLink } from '../../../../components/mist';
import type { MistDev, MistState } from '../../../../server/src/shared/mistWorkspace';
import { COMPARISON_MISSING, developmentVersionComparison, versionSource } from '../../../../server/src/shared/mistDevelopmentCompare';
import { useOptionalMistSession } from '../runtime/auth';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';
import { developmentInitiator } from '../../../../server/src/shared/mistDevelopmentDomain';

function formatRoundLabel(label: string): string {
  const match = /^第\s*(\d+)\s*轮$/.exec(label);
  return match ? ui`第 ${match[1]} 轮` : uiText(label);
}

function normalizeScope(scope: string | null | undefined): string {
  if (typeof scope !== 'string') return '';
  const trimmed = scope.trim();
  const sep = trimmed.indexOf(':');
  if (sep <= 0 || sep >= trimmed.length - 1) return '';
  const userPart = trimmed.slice(0, sep).trim();
  const workspacePart = trimmed.slice(sep + 1).trim();
  return userPart && workspacePart ? `${userPart}:${workspacePart}` : '';
}

/** 对比选择按账号、公司与开发案分开保存，切换账号/公司/开发案或刷新后不串案。 */
export const compareStorageKey = (devId: string, scope: string): string | null => {
  const valid = normalizeScope(scope);
  return valid && devId ? `mist.dev.compare.${valid}.${devId}` : null;
};
export function readCompareIds(dev: MistDev, scope: string): string[] {
  const key = compareStorageKey(dev.id, scope);
  if (!key) return [];
  try { const saved = JSON.parse(sessionStorage.getItem(key) || '[]'); return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string' && dev.versionIds.includes(id)) : []; }
  catch { return []; }
}
export function writeCompareIds(devId: string, ids: string[], scope: string) {
  const key = compareStorageKey(devId, scope);
  if (!key) return;
  try { if (ids.length) sessionStorage.setItem(key, JSON.stringify(ids)); else sessionStorage.removeItem(key); } catch { /* 存储不可用时只保留页面内选择 */ }
}

export function DevCompareCard({ state, dev, versionIds, currentId, canReadSuppliers = true, onOpen, onClose }: { state: MistState; dev: MistDev; versionIds: string[]; currentId?: string; canReadSuppliers?: boolean; onOpen: (id: string) => void; onClose: () => void }) {
  useInterfaceLanguage();
  const session = useOptionalMistSession();
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const hiddenCompareNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskCompareText = (raw: string) => (hiddenCompareNames.length ? replaceHiddenCounterpartyNames(raw, hiddenCompareNames) : raw);
  const comparison = developmentVersionComparison(state, dev, versionIds);
  let group = '';
  return <Card id="mist-dev-compare" clip>
    <CardHeader title={uiText("版本对比")} sub={ui`${dev.code} · 仅本开发案版本 · 规格为开发目标，QC 实测以报告为准`} tools={<Button size="sm" variant="quiet" icon={X} onClick={onClose}>{uiText("收起对比")}</Button>} />
    {!!comparison.rejected.length && <div className="mist-section"><Banner tone="warn" title={uiText("部分版本未加入对比")}>{comparison.rejected.length}{uiText(" 个所选版本不属于本开发案或已不可见，未显示。")}</Banner></div>}
    {comparison.versions.length < 2 ? <p className="mist-note" style={{ padding: '10px 22px 18px' }}>{uiText("至少选择本开发案的 2 个版本才能并排对比。")}</p>
      : <div className="mist-cmp" style={{ '--mist-cmp-n': comparison.versions.length } as React.CSSProperties}><table aria-label={ui`${dev.code} 版本对比`}>
        <thead><tr><th scope="col">{uiText("对比项")}</th>{comparison.versions.map(version => { const source = versionSource(state, dev, version); return <th key={version.id} scope="col" data-version={version.label} aria-current={version.id === currentId || undefined}>
          <Mono>{uiText(version.label)}</Mono> · {source.factory === '待安排工厂' ? uiText(source.factory) : (canReadSuppliers ? maskCompareText(source.factory) : uiText('已隐藏'))}<span className="mist-cmp-src">{formatRoundLabel(source.roundLabel)}{uiText(version.id === currentId ? ' · 当前查看' : '')}</span>
          <TextLink iconRight={ArrowRight} onClick={() => onOpen(version.id)}>{uiText("打开详情")}</TextLink></th>; })}</tr></thead>
        <tbody>{comparison.rows.flatMap(row => {
          const out: React.ReactNode[] = [];
          if (row.group !== group) { group = row.group; out.push(<tr key={`g-${row.group}`} data-group={row.group}><th scope="row" colSpan={comparison.versions.length + 1}>{uiText(row.group)}</th></tr>); }
          out.push(<tr key={row.key} data-row={row.key}><th scope="row">{uiText(row.label)}</th>{row.values.map((value, index) => {
            const hideConfirmIdentity = row.key === 'confirmResult' && developmentInitiator(dev.values) !== 'internal' && !canReadCustomers;
            const safeVal = value === COMPARISON_MISSING
              ? uiText(value)
              : row.key === 'round'
                ? formatRoundLabel(value)
                : (!canReadSuppliers && (row.key === 'factory' || row.label === '工厂')
                    ? (value === '待安排工厂' ? uiText(value) : uiText('已隐藏'))
                    : hideConfirmIdentity
                      ? maskCompareText(value.replace(/·[^·]*（[^）]*）/g, `· ${uiText('已隐藏')}`).replace(/[^·\s]+（[^）]+）/g, uiText('已隐藏')))
                      : maskCompareText(value));
            return <td key={comparison.versions[index].id} data-missing={value === COMPARISON_MISSING || undefined}>{safeVal}</td>;
          })}</tr>);
          return out;
        })}</tbody>
      </table></div>}
  </Card>;
}
