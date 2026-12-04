// Task #50: one Socket.IO connection per browser tab. The server says
// "data changed" (never the data itself); screens re-fetch through the API.
// #38: the socket signs in with a 2-minute ticket fetched with the login
// cookie, re-fetched on every (re)connect. No token is ever stored.
import { io } from 'socket.io-client';
import { API_BASE_URL } from './api';

// Same server as the API, without the /api suffix. When the API is reached
// through a relative /api proxy, set VITE_SOCKET_URL to the backend address.
const SOCKET_URL =
  import.meta.env.VITE_SOCKET_URL ||
  (/^https?:\/\//.test(API_BASE_URL) ? API_BASE_URL.replace(/\/api\/?$/, '') : undefined);

let socket = null;
let connecting = null;
let generation = 0; // bumped on disconnect, so a slow connect can't revive a logged-out socket
const listeners = new Set();

// Plain fetch (not the api instance): a 401 here just means "no live updates",
// e.g. on public pages, and must not redirect to the login page.
const fetchTicket = async () => {
  try {
    const res = await fetch(`${API_BASE_URL}/auth/socket-ticket`, {
      credentials: 'include',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    if (!res.ok) return null;
    const body = await res.json();
    return body?.data?.ticket || null;
  } catch {
    return null;
  }
};

export const disconnectRealtime = () => {
  generation += 1;
  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
  }
  socket = null;
};

// Connects if logged in (safe to call often: it does nothing when connected).
export const connectRealtime = () => {
  if (socket || connecting) return connecting || Promise.resolve();

  const myGeneration = generation;
  connecting = (async () => {
    const firstTicket = await fetchTicket();
    if (!firstTicket) return; // not logged in: screens keep polling
    if (myGeneration !== generation) return; // logged out meanwhile
    let ticket = firstTicket;

    socket = io(SOCKET_URL, {
      // Called before each connection attempt: first use the ticket we have,
      // then fetch a fresh one for every reconnect.
      auth: (cb) => {
        if (ticket) {
          const t = ticket;
          ticket = null;
          cb({ ticket: t });
          return;
        }
        fetchTicket().then((fresh) => cb({ ticket: fresh }));
      },
      transports: ['websocket', 'polling'],
      reconnectionDelayMax: 10000,
    });
    socket.on('data:changed', (payload) => {
      listeners.forEach((listener) => listener(payload));
    });
    socket.on('connect_error', (error) => {
      // Logged out or session ended: stop retrying; polling keeps screens fresh.
      if (error?.message === 'unauthorized') disconnectRealtime();
    });
  })().finally(() => {
    connecting = null;
  });

  return connecting;
};

export const onDataChanged = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const isRealtimeConnected = () => Boolean(socket?.connected);
