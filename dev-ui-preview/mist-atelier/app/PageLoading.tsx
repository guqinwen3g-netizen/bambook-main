import React from 'react';
import { MistMark } from '../../../components/mist/MistMark';
import { Skeleton } from '../../../components/mist/primitives';
import { MistPage } from '../../../components/mist/shell';
import { uiText } from '../../../services/interfaceLanguage';
import { isChunkLoadError, tryRecoverFromChunkError } from './runtime/chunkRecovery';

export function PageLoading() {
  return <MistPage>
    <div className="mist-col" style={{ gap: 12, padding: '20px 0', maxWidth: 680 }} role="status" aria-busy="true" aria-label={uiText('正在加载…')}>
      <Skeleton height={18} width="40%" />
      <Skeleton height={12} />
      <Skeleton height={12} width="70%" />
    </div>
  </MistPage>;
}

/** Full-viewport calm brand transition while the workspace shell chunk loads from login/onboarding. */
export function WorkspaceLoading() {
  return <div className="mist-workspace-loading" role="status" aria-busy="true" aria-label={uiText('正在进入工作区…')}><MistMark /></div>;
}

/** An inline loading placeholder for content whose surrounding page is already visible. */
export function LoadingRows({ label, rows = 3 }: { label: string; rows?: 1 | 2 | 3 | 4 }) {
  return <div className="mist-col" style={{ width: '100%' }} role="status" aria-busy="true" aria-label={uiText(label)}>
    {['66%', '92%', '79%', '86%'].slice(0, rows).map(width => <Skeleton key={width} width={width} height={14} />)}
  </div>;
}

type PageLoadBoundaryProps = {
  resetKey: string;
  fallback: (retry: () => void) => React.ReactNode;
  children: React.ReactNode;
  /** 遇到发布替换导致的旧分包失效时，在无未保存草稿且未触发防循环冷却时静默自动重载一次。 */
  autoRecoverChunkError?: boolean;
  hasUnsavedChanges?: () => boolean;
  onChunkReload?: () => void;
};

/** 页面代码下载失败（断网或发布后旧标签页）时优先无感自动恢复，无法恢复时给出重新加载，不让整个外壳白屏。 */
export class PageLoadBoundary extends React.Component<PageLoadBoundaryProps, { failed: boolean; recovering: boolean; isChunk: boolean }> {
  state = { failed: false, recovering: false, isChunk: false };
  private recoverFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  static getDerivedStateFromError(error: unknown) { return { failed: true, isChunk: isChunkLoadError(error) }; }
  private clearRecoverTimer() {
    if (this.recoverFallbackTimer !== null) {
      clearTimeout(this.recoverFallbackTimer);
      this.recoverFallbackTimer = null;
    }
  }
  componentDidCatch(error: unknown) {
    if (!this.props.autoRecoverChunkError || !isChunkLoadError(error)) return;
    if (tryRecoverFromChunkError({ hasUnsavedChanges: this.props.hasUnsavedChanges, reload: this.props.onChunkReload })) {
      this.setState({ recovering: true });
      this.clearRecoverTimer();
      // 若浏览器 beforeunload 被用户取消导致未真实刷新，4 秒后自动回退展示手动「重新加载」按钮，绝不永久卡在骨架屏。
      this.recoverFallbackTimer = setTimeout(() => {
        this.recoverFallbackTimer = null;
        if (this.state.recovering) this.setState({ recovering: false });
      }, 4000);
    }
  }
  componentDidUpdate(previous: PageLoadBoundaryProps) {
    if (previous.resetKey !== this.props.resetKey && (this.state.failed || this.state.recovering)) {
      this.clearRecoverTimer();
      this.setState({ failed: false, recovering: false, isChunk: false });
    }
  }
  componentWillUnmount() {
    this.clearRecoverTimer();
  }
  render() {
    if (this.state.recovering) return <PageLoading />;
    const retry = () => {
      if (this.state.isChunk) {
        location.reload();
      } else {
        this.clearRecoverTimer();
        this.setState({ failed: false, recovering: false, isChunk: false });
      }
    };
    return this.state.failed ? this.props.fallback(retry) : this.props.children;
  }
}
