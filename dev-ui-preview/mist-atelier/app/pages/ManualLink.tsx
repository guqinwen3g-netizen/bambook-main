import React, { useEffect, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { Icon } from '../../../../components/mist';
import { uiText } from '../../../../services/interfaceLanguage';
import { getAuthApiBase, getAuthState, subscribe } from '../../../../services/authService';
import { manualUrl, resolveManualRole, type ManualRoleKey } from '../runtime/manual';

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
  const [detectedRole, setDetectedRole] = useState<ManualRoleKey | null>(() => currentManualRole());
  useEffect(() => {
    setDetectedRole(currentManualRole());
    return subscribe(state => setDetectedRole(resolveManualRole(state.user)));
  }, []);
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
