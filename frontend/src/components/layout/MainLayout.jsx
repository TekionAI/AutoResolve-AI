
import React, { useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Sidebar from './Sidebar';
import Topbar from './Topbar';
import AskAutoResolve from '../assistant/AskAutoResolve';

export default function MainLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const toggle = () => setSidebarOpen(prev => !prev);
  // re-keys the page wrapper so each page fades in when you navigate
  const { pathname } = useLocation();

  return (
    <div className="flex h-screen bg-dark-900 overflow-hidden font-sans text-ink">
      <Sidebar isOpen={sidebarOpen} toggle={toggle} />

      {/* app-canvas: the page colour with a faint glow of the accent tone */}
      <div className="app-canvas flex-1 flex flex-col h-full min-w-0 relative">
        <Topbar toggleSidebar={toggle} />

        <main className="flex-1 overflow-y-auto p-4 md:p-6 lg:p-8 custom-scrollbar relative">
          <div key={pathname} className="page-enter max-w-7xl mx-auto space-y-6">
            <Outlet />
          </div>
        </main>
      </div>

      {/* #48: chat available on every page */}
      <AskAutoResolve />
    </div>
  );
}
