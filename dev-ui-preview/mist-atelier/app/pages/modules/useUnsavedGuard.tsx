import React from 'react';
import { Button, Dialog } from '../../../../../components/mist';
import { usePageNavigationGuard } from '../../../../../components/mist/pageNavigation';
import { uiText } from '../../../../../services/interfaceLanguage';

export type UnsavedGuardOptions = {
  dirty: boolean;
  title?: string;
  body?: string;
};

/**
 * 长表单未保存防丢草稿守卫：
 * - 通过 usePageNavigationGuard 拦截站内导航 / 返回；
 * - 监听 window beforeunload 拦截浏览器刷新 / 关闭标签页；
 * - 通过 guard(fn) 拦截表单局部退出按钮（BackLink / 取消）；
 * - 提交成功后调用 release() 立即释放，绝不误拦后续跳转。
 */
export function useUnsavedGuard({
  dirty,
  title = '离开此页面？',
  body = '当前未保存的填写内容将会丢失',
}: UnsavedGuardOptions) {
  const [open, setOpen] = React.useState(false);
  const dirtyRef = React.useRef(dirty);
  const suppressedRef = React.useRef(false);
  const pendingRef = React.useRef<(() => void) | undefined>(undefined);
  const cancelRef = React.useRef<(() => void) | undefined>(undefined);

  dirtyRef.current = dirty;
  React.useLayoutEffect(() => {
    if (!dirty) {
      suppressedRef.current = false;
      pendingRef.current = undefined;
      cancelRef.current = undefined;
      setOpen(false);
    }
  }, [dirty]);

  const requestLeave = React.useMemo(() => {
    const fn = ((proceed: () => void, onCancel?: () => void) => {
      if (dirtyRef.current && !suppressedRef.current) {
        pendingRef.current = proceed;
        cancelRef.current = onCancel;
        setOpen(true);
      } else {
        proceed();
      }
    }) as ((proceed: () => void, onCancel?: () => void) => void) & { isActive?: () => boolean; restore?: () => void };
    fn.isActive = () => dirtyRef.current && !suppressedRef.current;
    fn.restore = () => { suppressedRef.current = false; };
    return fn;
  }, []);

  usePageNavigationGuard(requestLeave, dirty);

  React.useEffect(() => {
    if (!dirty) return;
    const prevent = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current && !suppressedRef.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [dirty]);

  const stay = React.useCallback(() => {
    const onCancel = cancelRef.current;
    pendingRef.current = undefined;
    cancelRef.current = undefined;
    setOpen(false);
    onCancel?.();
  }, []);

  const confirmLeave = React.useCallback(() => {
    const proceed = pendingRef.current;
    pendingRef.current = undefined;
    cancelRef.current = undefined;
    suppressedRef.current = true;
    setOpen(false);
    proceed?.();
  }, []);

  const release = React.useCallback(() => {
    suppressedRef.current = true;
    pendingRef.current = undefined;
    cancelRef.current = undefined;
    setOpen(false);
  }, []);

  const restore = React.useCallback(() => {
    suppressedRef.current = false;
  }, []);

  const dialog = (
    <Dialog
      open={open}
      onClose={stay}
      title={uiText(title)}
      description={uiText(body)}
      footer={
        <>
          <Button variant="quiet" data-ai-guide="unsaved.stay" data-ai-guide-label={uiText('继续编辑')} onClick={stay}>{uiText('继续编辑')}</Button>
          <Button variant="danger" data-ai-guide="unsaved.discard" data-ai-guide-label={uiText('放弃更改离开')} onClick={confirmLeave}>{uiText('放弃更改离开')}</Button>
        </>
      }
    />
  );

  return { guard: requestLeave, release, restore, dialog, open };
}
