import { Link, useNavigate } from 'react-router-dom';
import { LogOut, Menu, X } from 'lucide-react';

import { useAuthStore } from '../../store/authStore.js';
import { SIGNED_OUT_LOGIN_PATH } from '../../api/client.js';
import { useUiStore } from '../../store/uiStore.js';
import HostStatsBar from './HostStatsBar.jsx';
import BackgroundJobsIndicator from './BackgroundJobsIndicator.jsx';
import ServerSwitcher from './ServerSwitcher.jsx';
import ThemeToggle from './ThemeToggle.jsx';
import WispGlyph from '../shared/WispGlyph.jsx';
import IconButton from '../shared/IconButton.jsx';

export default function TopBar() {
  const logout = useAuthStore((s) => s.logout);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const sidebarOpen = useUiStore((s) => s.sidebarOpen);
  const navigate = useNavigate();

  const handleLogout = async () => {
    await logout();
    navigate(SIGNED_OUT_LOGIN_PATH);
  };

  return (
    /* Grid so the single HostStatsBar instance (it owns the stats SSE
       subscription) moves to its own full-width second row below lg
       instead of being squeezed between the topbar clusters.
       `sticky top-0` moves nothing (the shell never scrolls): an installed
       web app on iOS 26+ blurs and dims the top of the page unless a sticky
       or fixed, full-width, opaque box sits at the top edge. */
    <header className="sticky top-0 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 border-b border-surface-border bg-surface-card px-4 pt-safe">
      <div className="flex h-12 shrink-0 items-center gap-3">
        <IconButton
          icon={sidebarOpen ? X : Menu}
          label={sidebarOpen ? 'Close workload list' : 'Open workload list'}
          variant="neutral"
          size="lg"
          className="lg:hidden"
          aria-expanded={sidebarOpen}
          onClick={toggleSidebar}
        />
        <Link
          to="/host/home"
          className="flex items-center gap-3 rounded-md transition-opacity duration-150 hover:opacity-75 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          title="Home"
          aria-label="Go to Home"
        >
          <WispGlyph size={22} className="wisp-brand-glow shrink-0" />
          <span className="font-display text-base font-semibold text-text-primary tracking-tight">Wisp</span>
        </Link>
        <ServerSwitcher />
      </div>

      <div className="col-span-3 row-start-2 flex min-w-0 items-center pb-2 lg:col-span-1 lg:col-start-2 lg:row-start-1 lg:pb-0">
        <HostStatsBar embedded />
      </div>

      <div className="col-start-3 row-start-1 flex shrink-0 items-center gap-1.5">
        <BackgroundJobsIndicator />
        <ThemeToggle />
        <IconButton icon={LogOut} label="Sign out" variant="neutral" size="lg" onClick={handleLogout} />
      </div>
    </header>
  );
}
