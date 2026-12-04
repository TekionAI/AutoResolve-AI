// Task #50: one Socket.IO connection per browser tab. The server says
// "data changed" (never the data itself); screens re-fetch through the API.
import { io } from 'socket.io-client';

// Same server as the API, without the /api suffix
const SOCKET_URL = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000/api')
  .replace(/\/api\/?$/, '');

let socket = null;
let currentToken = null;
const listeners = new Set();

export const disconnectRealtime = () => {
  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
  }
  socket = null;
  currentToken = null;
};

// Connects with the logged-in user's token (or reconnects if it changed).
export const connectRealtime = () => {
  const token = localStorage.getItem('token');
  if (!token) {
    disconnectRealtime();
    return;
  }
  if (socket && currentToken === token) return;

  disconnectRealtime();
  currentToken = token;
  socket = io(SOCKET_URL, {
    auth: { token },
    transports: ['websocket', 'polling'],
    reconnectionDelayMax: 10000,
  });
  socket.on('data:changed', (payload) => {
    listeners.forEach((listener) => listener(payload));
  });
  socket.on('connect_error', (error) => {
    // Expired/invalid token: stop retrying; polling keeps the screen fresh.
    if (error?.message === 'unauthorized') disconnectRealtime();
  });
};

export const onDataChanged = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const isRealtimeConnected = () => Boolean(socket?.connected);
