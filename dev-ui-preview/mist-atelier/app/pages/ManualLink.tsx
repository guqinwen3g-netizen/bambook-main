import React from 'react';
import { BookOpen } from 'lucide-react';
import { Icon } from '../../../../components/mist';
import { uiText } from '../../../../services/interfaceLanguage';
import { getAuthApiBase } from '../../../../services/authService';
import { manualUrl } from '../runtime/manual';

export function currentManualUrl() {
  return manualUrl(window.location.href, import.meta.env.BASE_URL, getAuthApiBase());
}

export function openManualWindow() {
  window.open(currentManualUrl(), '_blank', 'noopener,noreferrer');
}

export function ManualLink({
  variant = 'icon',
  buttonVariant,
  label,
  guideKey = 'topbar.manual',
  guideLabel,
}: {
  variant?: 'icon' | 'button';
  buttonVariant?: 'white' | 'quiet';
  label?: string;
  guideKey?: string;
  guideLabel?: string;
}) {
  const accessibleLabel = label || '使用手册';
  const buttonText = label || '打开手册';
  return <a
    className={variant === 'icon' ? 'mist-icon-btn' : 'mist-btn'}
    data-variant={variant === 'button' ? buttonVariant : undefined}
    data-ai-guide={guideKey}
    data-ai-guide-label={uiText(guideLabel || accessibleLabel)}
    href={currentManualUrl()}
    target="_blank"
    rel="noopener noreferrer"
    aria-label={uiText(accessibleLabel)}
    title={uiText(accessibleLabel)}
  >
    <Icon icon={BookOpen} size={variant === 'icon' ? 'md' : 'sm'} />
    {variant === 'button' && <span className="mist-btn-t">{uiText(buttonText)}</span>}
  </a>;
}
