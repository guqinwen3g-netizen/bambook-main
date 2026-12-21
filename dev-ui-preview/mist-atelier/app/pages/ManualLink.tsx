import React, { useEffect, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { Icon } from '../../../../components/mist';
import { uiText } from '../../../../services/interfaceLanguage';
import { getAuthApiBase, getAuthState, subscribe } from '../../../../services/authService';
import * as mistAuth from '../runtime/auth';
import { manualUrl, resolveManualRole, type ManualRoleKey } from '../runtime/manual';

function readOptionalMistSession() {
  let hook: typeof mistAuth.useOptionalMistSession | undefined;
  try {
    hook = typeof mistAuth.useOptionalMistSession === 'function' ? mistAuth.useOptionalMistSession : undefined;
  } catch {
    hook = undefined;
  }
  return hook ? hook() : null;
}

export function currentManualRole(): ManualRoleKey | null {
  return resolveManualRole(getAuthState().user);
}

export function currentManualUrl(role?: ManualRoleKey | null) {
  const targetRole = role === undefined ? currentManualRole() : role;
  return manualUrl(window.location.href, import.meta.env.BASE_URL, getAuthApiBase(), targetRole);
}

export function openManualWindow(role?: ManualRoleKey | null) {
  window.open(currentManualUrl(role), '_blank', 'noopener,noreferrer');
}

export function ManualLink({
  variant = 'icon',
  buttonVariant,
  size,
  label,
  role,
}: {
  variant?: 'icon' | 'button';
  buttonVariant?: 'white' | 'quiet';
  size?: 'sm' | 'md';
  label?: string;
  role?: ManualRoleKey | null;
}) {
  const session = readOptionalMistSession();
  const [authUser, setAuthUser] = useState(() => getAuthState().user);
  useEffect(() => {
    setAuthUser(getAuthState().user);
    return subscribe(state => setAuthUser(state.user));
  }, []);
  const detectedRole = resolveManualRole(session?.user ?? authUser);
  const effectiveRole = role === undefined ? detectedRole : role;
  const accessibleLabel = label || '使用手册';
  const buttonText = label || '打开手册';
  return <a
    className={variant === 'icon' ? 'mist-icon-btn' : 'mist-btn'}
    data-variant={variant === 'button' ? buttonVariant : undefined}
    data-size={variant === 'button' && size && size !== 'md' ? size : undefined}
    href={currentManualUrl(effectiveRole)}
    target="_blank"
    rel="noopener noreferrer"
    aria-label={uiText(accessibleLabel)}
    title={uiText(accessibleLabel)}
  >
    <Icon icon={BookOpen} size={variant === 'icon' ? 'md' : 'sm'} />
    {variant === 'button' && <span className="mist-btn-t">{uiText(buttonText)}</span>}
  </a>;
}
