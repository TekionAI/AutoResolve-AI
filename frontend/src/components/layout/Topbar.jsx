
import React, { useCallback, useEffect, useState } from 'react';
import {
  Menu,
  Bell,
  User,
  LogOut,
  Check,
  X,
  RefreshCw,
  ShieldOff
} from 'lucide-react';

import { useAuth } from '../../context/AuthContext';
import ThemeMenu from './ThemeMenu';
import api from '../../services/api';

export default function Topbar({ toggleSidebar }) {
  const { user, logout, logoutEverywhere } = useAuth();

  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [showNotifications, setShowNotifications] = useState(false);
  const [loadingNotifications, setLoadingNotifications] = useState(false);
  const [notificationError, setNotificationError] = useState('');

  const fetchNotifications = useCallback(async () => {
    try {
      setLoadingNotifications(true);
      setNotificationError('');

      const response = await api.get('/notifications');
      const data = response.data;

      setNotifications(data.data || []);
      setUnreadCount(data.unreadCount || 0);
    } catch (error) {
      setNotificationError(
        error.response?.data?.message || 'Unable to load notifications'
      );
    } finally {
      setLoadingNotifications(false);
    }
  }, []);

  useEffect(() => {
    fetchNotifications();

    const interval = setInterval(fetchNotifications, 30000);

    return () => clearInterval(interval);
  }, [fetchNotifications]);

  const markAsRead = async (notificationId) => {
    try {
      await api.patch(`/notifications/${notificationId}/read`);
      await fetchNotifications();
    } catch (error) {
      setNotificationError(
        error.response?.data?.message || 'Unable to update notification'
      );
    }
  };

  const markAllAsRead = async () => {
    try {
      await api.patch('/notifications/read-all');
      await fetchNotifications();
    } catch (error) {
      setNotificationError(
        error.response?.data?.message || 'Unable to mark notifications as read'
      );
    }
  };

  return (
    <header className="topbar h-16 bg-dark-900/80 backdrop-blur-md border-b border-dark-700 flex items-center justify-between px-4 lg:px-8 shrink-0 z-20 sticky top-0">

      <div className="flex items-center gap-3">
        <button
          onClick={toggleSidebar}
          className="lg:hidden p-2 -ml-2 rounded-lg text-muted hover:text-ink hover:bg-ink/5 transition-colors"
          aria-label="Open navigation"
        >
          <Menu size={22} />
        </button>

        <div>
          <h2 className="text-sm font-semibold text-ink">
            Service Operations
          </h2>
          <p className="hidden sm:block text-[11px] text-muted mt-0.5">
            Intelligent dealership management
          </p>
        </div>
      </div>

      <div className="flex items-center gap-1 sm:gap-3">

        {/* Light / dark / accent */}
        <ThemeMenu />

        {/* Notifications */}
        <div className="relative">
          <button
            onClick={() => {
              setShowNotifications(!showNotifications);
              if (!showNotifications) fetchNotifications();
            }}
            className="relative p-2.5 text-muted hover:text-brand-500 transition-colors rounded-xl hover:bg-brand-500/10"
            aria-label="Notifications"
          >
            <Bell size={20} />

            {unreadCount > 0 && (
              <span className="badge-pop absolute -top-0.5 -right-0.5 min-w-5 h-5 px-1 bg-error text-on-solid text-xs font-bold rounded-full flex items-center justify-center border-2 border-dark-900">
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            )}
          </button>

          {/* Notification Dropdown */}
          {showNotifications && (
            <div className="pop-in card shadow-pop fixed inset-x-3 top-[4.5rem] z-50 overflow-hidden sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:w-[420px] sm:max-w-[90vw]">

              <div className="flex items-center justify-between px-4 py-4 border-b border-dark-700">
                <div>
                  <h3 className="card-title">
                    Notifications
                  </h3>
                  <p className="text-xs text-muted mt-1">
                    {unreadCount} unread notifications
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  {unreadCount > 0 && (
                    <button
                      onClick={markAllAsRead}
                      className="text-xs text-brand-500 hover:text-brand-300 font-medium"
                    >
                      Mark all read
                    </button>
                  )}

                  <button
                    onClick={() => setShowNotifications(false)}
                    className="text-muted hover:text-ink p-1"
                    aria-label="Close notifications"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>

              <div className="max-h-[60vh] overflow-y-auto sm:max-h-[420px]">

                {loadingNotifications && notifications.length === 0 ? (
                  <div className="p-6 text-center text-muted">
                    <RefreshCw size={20} className="animate-spin mx-auto mb-2 text-brand-500" />
                    Loading notifications…
                  </div>
                ) : notificationError && notifications.length === 0 ? (
                  <div className="p-6 text-center text-error text-sm">
                    {notificationError}
                    <button
                      onClick={fetchNotifications}
                      className="block mx-auto mt-3 text-brand-500 hover:text-brand-300"
                    >
                      Try again
                    </button>
                  </div>
                ) : notifications.length === 0 ? (
                  <div className="p-8 text-center text-muted">
                    <Bell size={28} className="mx-auto mb-2 opacity-40" />
                    <p>No notifications yet</p>
                  </div>
                ) : (
                  notifications.map((notification) => (
                    <div
                      key={notification._id}
                      className={`px-4 py-4 border-b border-ink/5 hover:bg-ink/[0.03] transition-colors ${
                        !notification.isRead ? 'bg-brand-500/[0.04]' : ''
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            {!notification.isRead && (
                              <span className="w-2 h-2 bg-brand-500 rounded-full shrink-0" />
                            )}

                            <h4 className="text-sm font-semibold text-ink">
                              {notification.title}
                            </h4>
                          </div>

                          <p className="text-sm text-muted mt-2">
                            {notification.message}
                          </p>

                          <p className="text-xs text-muted mt-2">
                            {new Date(notification.createdAt).toLocaleString()}
                          </p>
                        </div>

                        {!notification.isRead && (
                          <button
                            onClick={() => markAsRead(notification._id)}
                            className="text-muted hover:text-brand-500 p-1 transition-colors"
                            title="Mark as read"
                          >
                            <Check size={17} />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}

              </div>

              <div className="px-4 py-3 border-t border-dark-700 flex justify-between items-center">
                <span className="text-xs text-muted">
                  Auto-refreshes every 30 seconds
                </span>

                <button
                  onClick={fetchNotifications}
                  className="text-xs text-brand-500 hover:text-brand-300 flex items-center gap-1"
                >
                  <RefreshCw size={12} />
                  Refresh
                </button>
              </div>

            </div>
          )}
        </div>

        <div className="h-7 w-px bg-ink/10"></div>

        {/* User Profile */}
        <div className="flex items-center gap-3">
          <div className="hidden sm:block text-right">
            <p className="text-sm font-semibold text-ink leading-tight">
              {user?.name || 'Authorized User'}
            </p>

            <p className="text-xs text-brand-500 mt-1">
              {user?.role || 'Service Advisor'}
            </p>
          </div>

          <div className="w-9 h-9 rounded-full bg-brand-500/10 border border-brand-500/30 flex items-center justify-center text-brand-500">
            <User size={18} />
          </div>

          <button
            onClick={logout}
            className="p-2 text-muted hover:text-error/90 hover:bg-error/10 rounded-lg transition-colors"
            title="Logout"
            aria-label="Logout"
          >
            <LogOut size={18} />
          </button>

          {/* #38: ends every session of this user (lost phone, shared PC) */}
          <button
            onClick={() => {
              if (window.confirm('Log out on every device, including this one?')) logoutEverywhere();
            }}
            className="p-2 text-muted hover:text-warning/90 hover:bg-warning/10 rounded-lg transition-colors"
            title="Log out on every device"
            aria-label="Log out on every device"
          >
            <ShieldOff size={18} />
          </button>
        </div>

      </div>
    </header>
  );
}
