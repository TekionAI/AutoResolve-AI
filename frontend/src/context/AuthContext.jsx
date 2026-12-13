import React, { createContext, useContext, useState, useEffect } from 'react';
import { authService } from '../services/authService';
import { toast } from 'react-toastify';
import { disconnectRealtime } from '../services/realtime';

const AuthContext = createContext(null);

// #38: the session is an httpOnly cookie the page can't read. On load we ask
// the server who is logged in (/auth/me) instead of trusting localStorage.
export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    try {
      localStorage.removeItem('user'); // kept by versions before #38
    } catch {
      // ignore
    }
    authService
      .me()
      .then((res) => {
        if (cancelled) return;
        setUser(res.data.data);
        setIsAuthenticated(true);
      })
      .catch(() => {
        // 401: not logged in (or the session ended)
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const login = async (email, password) => {
    try {
      const res = await authService.login(email, password);
      const userData = res.data.data;

      if (!userData) {
        throw new Error('Invalid login response from server');
      }

      setUser(userData);
      setIsAuthenticated(true);

      toast.success('Logged in successfully!');
      return true;
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Login failed');
      return false;
    }
  };

  const clearSession = () => {
    disconnectRealtime(); // #50: stop live updates for this user
    setUser(null);
    setIsAuthenticated(false);
  };

  // Revokes this session on the server and clears the cookie
  const logout = async () => {
    try {
      await authService.logout();
    } catch {
      // offline or already logged out: still clear the screen
    }
    clearSession();
    toast.info('Logged out');
  };

  // Ends every session of this user, on every device
  const logoutEverywhere = async () => {
    try {
      await authService.logoutAll();
      clearSession();
      toast.info('Logged out on every device');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not log out everywhere');
    }
  };

  return (
    <AuthContext.Provider
      value={{ user, isAuthenticated, loading, login, logout, logoutEverywhere }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
