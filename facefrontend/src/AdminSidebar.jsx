import { createElement } from "react";
import { NavLink, Link } from "react-router-dom";
import { signOutAdmin } from "./auth";
import { FaThLarge, FaUserPlus, FaUsers, FaClock, FaSignOutAlt, FaUserShield, FaCamera } from "react-icons/fa";

// Shared dark sidebar for every Admin Panel page. The current page is highlighted automatically.
const LINKS = [
  { to: "/dashboard", label: "Dashboard", icon: FaThLarge },
  { to: "/Addstudent", label: "Add Students", icon: FaUserPlus },
  { to: "/Enrolled", label: "Enrolled", icon: FaUsers },
  { to: "/Period", label: "Period Wise", icon: FaClock },
];

const AdminSidebar = () => (
  <aside className="w-full lg:w-64 shrink-0 rounded-2xl bg-gradient-to-b from-slate-900 to-slate-950 p-4 text-slate-300 shadow-xl ring-1 ring-white/5 flex flex-col justify-between lg:min-h-[90vh]">
    <div>
      <div className="mb-8 mt-2 flex items-center gap-3 px-2">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/20 ring-1 ring-indigo-400/30">
          <FaUserShield className="text-indigo-300" />
        </div>
        <div>
          <p className="text-sm font-bold leading-tight text-white">DIU Attendance</p>
          <p className="text-xs text-slate-400">Admin Panel</p>
        </div>
      </div>

      {/* Separate, prominent shortcut to the student attendance page */}
      <Link
        to="/"
        className="mb-6 flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 px-4 py-3 text-sm font-bold text-slate-950 shadow-lg shadow-emerald-900/40 transition-all duration-200 hover:from-emerald-400 hover:to-teal-400 focus:outline-none focus:ring-2 focus:ring-emerald-300"
      >
        <FaCamera />
        <span>Record Attendance</span>
      </Link>

      <p className="mb-2 px-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Manage</p>
      <nav className="flex flex-row flex-wrap gap-2 lg:flex-col lg:gap-1" aria-label="Admin navigation">
        {LINKS.map(({ to, label, icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              `flex items-center gap-3 rounded-xl px-4 py-2.5 text-sm font-medium transition-all duration-200 ${
                isActive
                  ? "bg-indigo-500/15 text-white ring-1 ring-indigo-400/30"
                  : "text-slate-300 hover:bg-white/5 hover:text-white"
              }`
            }
          >
            {({ isActive }) => (
              <>
                {createElement(icon, { className: isActive ? "text-indigo-300" : "text-slate-400" })}
                <span>{label}</span>
              </>
            )}
          </NavLink>
        ))}
      </nav>
    </div>
    <Link
      to="/admin"
      onClick={() => { signOutAdmin(); }}
      className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-white/5 py-2.5 text-sm font-semibold text-slate-200 ring-1 ring-white/10 transition-all duration-200 hover:bg-red-500/15 hover:text-red-200 hover:ring-red-400/30"
    >
      <FaSignOutAlt />
      <span>Log Out</span>
    </Link>
  </aside>
);

export default AdminSidebar;
