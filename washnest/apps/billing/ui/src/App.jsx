import { useContext, useState } from 'react';
import { Routes, Route, NavLink, Navigate, useLocation } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import {
  BarChart3,
  ClipboardList,
  FileX2,
  LayoutDashboard,
  Menu,
  ReceiptText,
  Settings as SettingsIcon,
  ShieldCheck,
  Tags,
  Users,
  WalletCards,
  X,
} from 'lucide-react';
import Dashboard from './pages/Dashboard';
import Orders from './pages/Orders';
import InvoiceDesk from './pages/InvoiceDesk';
import OrderDetail from './pages/OrderDetail';
import Customers from './pages/Customers';
import CustomerDetail from './pages/CustomerDetail';
import PriceListPage from './pages/PriceListPage';
import Expenses from './pages/Expenses';
import Reports from './pages/Reports';
import Settings from './pages/Settings';
import AdminBills from './pages/AdminBills';
import { BillingAuthContext } from './components/BillingAuthGate';

const NAV_GROUPS = [
  {
    label: 'Workspace',
    items: [
      { to: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
      { to: '/orders/new', icon: ReceiptText, label: 'New bill', primary: true },
      { to: '/orders', icon: ClipboardList, label: 'Orders' },
      { to: '/customers', icon: Users, label: 'Customers' },
    ],
  },
  {
    label: 'Business',
    items: [
      { to: '/expenses', icon: WalletCards, label: 'Expenses' },
      { to: '/reports', icon: BarChart3, label: 'Reports' },
    ],
  },
  {
    label: 'Administration',
    items: [
      { to: '/admin/bills', icon: FileX2, label: 'Manage bills' },
      { to: '/prices', icon: Tags, label: 'Price list' },
      { to: '/settings', icon: SettingsIcon, label: 'Admin settings' },
    ],
  },
];

export default function App() {
  const location = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  const auth = useContext(BillingAuthContext);
  const role = auth?.role || auth?.profile?.role;
  const canManage = role === 'owner' || role === 'manager';
  const isOwner = role === 'owner';
  const navGroups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      if (role === 'staff' && !['/orders'].includes(item.to)) return false;
      if (role === 'staff' && item.to === '/orders/new') return false;
      if (item.to === '/dashboard' || item.to === '/reports') return canManage;
      if (item.to === '/expenses') return canManage;
      if (item.to === '/admin/bills' || item.to === '/prices') return canManage;
      if (item.to === '/settings') return isOwner;
      return true;
    }),
  })).filter((group) => group.items.length > 0);
  return (
    <>
      <Toaster
        position="top-right"
        toastOptions={{
          duration: 3500,
          style: { borderRadius: '8px', color: '#172554', fontWeight: 600 },
        }}
      />
      <div className="layout">
        <header className="mobile-header">
          <div className="brand brand--mobile">
            <span className="brand__mark"><img src="/favicon.png" alt="" /></span>
            <span>Wash Nest</span>
          </div>
          <button className="icon-button" type="button" onClick={() => setNavOpen(true)} aria-label="Open navigation">
            <Menu size={22} aria-hidden="true" />
          </button>
        </header>

        <aside className={`sidebar${navOpen ? ' sidebar--open' : ''}`}>
          <div className="sidebar__top">
            <div className="brand">
              <span className="brand__mark"><img src="/favicon.png" alt="" /></span>
              <span className="brand__copy">
                <strong>Wash Nest</strong>
                <small>Billing desk</small>
              </span>
            </div>
            {/* <button className="icon-button sidebar__close" type="button" onClick={() => setNavOpen(false)} aria-label="Close navigation">
              <X size={21} aria-hidden="true" />
            </button> */}
          </div>

          <nav className="sidebar__nav" aria-label="Main navigation">
            {navGroups.map((group) => (
              <div className="nav-group" key={group.label}>
                <p className="nav-group__label">{group.label}</p>
                <ul>
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    return (
                      <li key={item.to}>
                        <NavLink
                          to={item.to}
                          end={item.to === '/orders' && location.pathname === '/orders/new'}
                          onClick={() => setNavOpen(false)}
                          className={({ isActive }) => [
                            'sidebar__link',
                            item.primary ? 'sidebar__link--primary' : '',
                            isActive ? 'sidebar__link--active' : '',
                          ].filter(Boolean).join(' ')}
                        >
                          <Icon size={18} strokeWidth={2} aria-hidden="true" />
                          <span>{item.label}</span>
                        </NavLink>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </nav>

          <div className="sidebar__footer">
            <ShieldCheck size={17} aria-hidden="true" />
            <span><strong>Cloud workspace</strong><small>Data syncs with Supabase</small></span>
          </div>
        </aside>

        {navOpen && <button className="nav-scrim" type="button" onClick={() => setNavOpen(false)} aria-label="Close navigation" />}

        <main className="main" id="main-content">
          <Routes>
            <Route path="/" element={<Navigate to="/orders" replace />} />
            <Route path="/dashboard" element={canManage ? <Dashboard /> : <Navigate to="/orders" replace />} />
            <Route path="/orders" element={<Orders />} />
            <Route path="/orders/new" element={role !== 'staff' ? <InvoiceDesk /> : <Navigate to="/orders" replace />} />
            <Route path="/orders/:id" element={<OrderDetail />} />
            <Route path="/customers" element={role !== 'staff' ? <Customers /> : <Navigate to="/orders" replace />} />
            <Route path="/customers/:id" element={role !== 'staff' ? <CustomerDetail /> : <Navigate to="/orders" replace />} />
            <Route path="/admin/bills" element={canManage ? <AdminBills /> : <Navigate to="/orders" replace />} />
            <Route path="/prices" element={canManage ? <PriceListPage /> : <Navigate to="/orders" replace />} />
            <Route path="/expenses" element={canManage ? <Expenses /> : <Navigate to="/orders" replace />} />
            <Route path="/reports" element={canManage ? <Reports /> : <Navigate to="/orders" replace />} />
            <Route path="/settings" element={isOwner ? <Settings /> : <Navigate to="/orders" replace />} />
          </Routes>
        </main>
      </div>
    </>
  );
}
