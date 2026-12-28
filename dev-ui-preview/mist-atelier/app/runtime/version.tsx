import { interfaceLocale, uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import React from 'react';
import { Button, KeyValue } from '../../../../components/mist';
import { loadMistVersion, type MistVersion } from './versionData';

export type { MistVersion } from './versionData';
const time = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? uiText('未知') : d.toLocaleString(interfaceLocale(), {timeZone:'Asia/Shanghai',  hour12: false }); };

/** 账号面板：开发时实时读取 Git；构建版本随应用打包，数据类型来自公司设置。 */
export function MistVersionInfo({ demoSeed }: { demoSeed?: { version: number; seededAt: string } }) {
  useInterfaceLanguage();
  const [version, setVersion] = React.useState<MistVersion | null>(null), [failed, setFailed] = React.useState(false), [loading, setLoading] = React.useState(false);
  const mountedRef = React.useRef(true), seqRef = React.useRef(0);
  React.useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; seqRef.current += 1; }; }, []);
  const load = React.useCallback(() => {
    const seq = ++seqRef.current;
    setLoading(true);
    loadMistVersion()
      .then((v: MistVersion) => { if (mountedRef.current && seqRef.current === seq) { setVersion(v); setFailed(false); } })
      .catch(() => { if (mountedRef.current && seqRef.current === seq) setFailed(true); })
      .finally(() => { if (mountedRef.current && seqRef.current === seq) setLoading(false); });
  }, []);
  React.useEffect(() => { load(); }, [load]);
  const code = version ? version.commit ? `${version.commit} · ${version.subject}` : uiText('构建版本未知（未提供 Git 元数据）') : failed ? uiText('无法读取版本信息') : uiText('读取中');
  return <>
    <KeyValue items={[
      { label: '代码版本', value: <span>{code}</span>, mono: !!version?.commit },
      { label: '分支', value: version?.branch ? <span>{version.branch}</span> : '—', mono: true },
      { label: '提交时间', value: version?.committedAt ? time(version.committedAt) : '—' },
      { label: '服务启动 / 构建时间', value: version?.startedAt ? time(version.startedAt) : '—' },
      { label: '本地未提交改动', value: version ? (version.localChanges ? ui`${version.localChanges} 个文件` : uiText('无')) : '—' },
      { label: '数据类型', value: demoSeed ? ui`演示公司 · 示例数据第 ${demoSeed.version} 版（${time(demoSeed.seededAt)} 生成）` : uiText('正式公司（无示例数据）') },
    ]} />
    <Button variant="quiet" loading={loading} onClick={load}>{uiText("重新读取版本")}</Button>
  </>;
}
