import React, { useEffect, useState } from 'react';
import { Smartphone, X } from 'lucide-react';
import {
  canPromptInstall,
  isIos,
  isStandalone,
  onInstallAvailabilityChange,
  promptInstall,
} from '../../pwa';

const DISMISS_KEY = 'autoresolve-install-dismissed';

const wasDismissed = () => {
  try {
    return localStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    return false;
  }
};

// #60: offers "Add to home screen" on phones, unless the app is already installed.
export default function InstallAppBanner() {
  const [canInstall, setCanInstall] = useState(canPromptInstall());
  const [dismissed, setDismissed] = useState(wasDismissed());

  useEffect(() => onInstallAvailabilityChange(() => setCanInstall(canPromptInstall())), []);

  const ios = isIos();
  if (dismissed || isStandalone() || (!canInstall && !ios)) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // Private mode: hide for this visit only.
    }
    setDismissed(true);
  };

  return (
    <div className="flex items-center gap-3 rounded-xl border border-blue-500/30 bg-blue-500/10 p-4 md:hidden">
      <Smartphone className="h-6 w-6 shrink-0 text-blue-400" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-white">Put My Jobs on your home screen</p>
        <p className="mt-0.5 text-xs text-slate-400">
          {canInstall
            ? 'Opens full screen, like an app.'
            : 'Tap the Share button, then “Add to Home Screen”.'}
        </p>
      </div>
      {canInstall && (
        <button
          onClick={promptInstall}
          className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-500"
        >
          Install
        </button>
      )}
      <button onClick={dismiss} aria-label="Dismiss" className="p-1 text-slate-400 hover:text-white">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
