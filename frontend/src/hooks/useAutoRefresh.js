import { useEffect, useRef } from 'react';
import { connectRealtime, isRealtimeConnected, onDataChanged } from '../services/realtime';

const DATA_REFRESH_EVENT = 'autoresolve:data-refresh';
// #50: changes arrive live; polling is only a safety net while connected
const LIVE_POLL_MS = 60000;
// Several screens/records change together: refresh once
const LIVE_DEBOUNCE_MS = 250;

export const notifyDataChanged = () => {
  window.dispatchEvent(new Event(DATA_REFRESH_EVENT));
};

export default function useAutoRefresh(callback, interval = 15000) {
  const callbackRef = useRef(callback);

  useEffect(() => {
    callbackRef.current = callback;
  }, [callback]);

  useEffect(() => {
    let lastRefresh = Date.now();
    let debounce = null;

    const refresh = () => {
      lastRefresh = Date.now();
      callbackRef.current();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh();
      }
    };

    // #50: live update from the server (another screen or the agent changed data)
    connectRealtime();
    const stopListening = onDataChanged(() => {
      window.clearTimeout(debounce);
      debounce = window.setTimeout(refresh, LIVE_DEBOUNCE_MS);
    });

    const timer = window.setInterval(() => {
      // Live updates on: poll only once a minute as a safety net
      if (isRealtimeConnected() && Date.now() - lastRefresh < LIVE_POLL_MS) return;
      refresh();
    }, interval);

    window.addEventListener(DATA_REFRESH_EVENT, refresh);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearInterval(timer);
      window.clearTimeout(debounce);
      stopListening();
      window.removeEventListener(DATA_REFRESH_EVENT, refresh);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [interval]);
}
