import axios from 'axios';

// #38: the login token lives in an httpOnly cookie that page scripts can't
// read. Every request sends it automatically (withCredentials).
// VITE_API_BASE_URL may be absolute (https://backend.onrender.com/api) or
// relative (/api) when the frontend proxies /api/* to the backend.
export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000/api';

// Tokens from before #38 were kept in localStorage: remove them for good.
try {
  localStorage.removeItem('token');
} catch {
  // storage unavailable (private mode): nothing to clean
}

const api = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
    // Marks our own calls; the server's CSRF check accepts it when a privacy
    // setting strips the Origin header.
    'X-Requested-With': 'XMLHttpRequest',
  },
});

// Calls whose 401 means "not logged in" or "wrong password", not "session ended"
const NO_REDIRECT = ['/auth/me', '/auth/login', '/auth/logout'];

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const url = error.config?.url || '';
    const quiet = NO_REDIRECT.some((path) => url.includes(path));
    if (error.response?.status === 401 && !quiet) {
      try {
        localStorage.removeItem('user');
      } catch {
        // ignore
      }
      if (window.location.pathname !== '/login') window.location.href = '/login';
    }
    return Promise.reject(error);
  }
);

export default api;
