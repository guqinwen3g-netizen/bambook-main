import React from 'react';

/**
 * 为可增删的可编辑表单列表分配稳定的 React key（不污染业务数据对象、不干扰 payload 或脏检快照）。
 * 删除第 index 项前调用 removeAt(index)，整表重置或切换预设时调用 reset(nextCount)。
 */
export function useStableKeys(count: number) {
  const seqRef = React.useRef(0);
  const nextKey = React.useCallback(() => `rk-${++seqRef.current}`, []);
  const keysRef = React.useRef<string[]>([]);
  if (keysRef.current.length < count) {
    while (keysRef.current.length < count) keysRef.current.push(nextKey());
  } else if (keysRef.current.length > count) {
    keysRef.current.length = count;
  }
  const removeAt = React.useCallback((index: number) => {
    if (index >= 0 && index < keysRef.current.length) {
      keysRef.current.splice(index, 1);
    }
  }, []);
  const reset = React.useCallback((nextCount = 0) => {
    keysRef.current = Array.from({ length: nextCount }, () => nextKey());
  }, [nextKey]);
  return { keys: keysRef.current, removeAt, reset };
}
