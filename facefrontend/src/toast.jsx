import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { FaCheckCircle, FaExclamationCircle, FaExclamationTriangle, FaInfoCircle, FaTimes } from "react-icons/fa";

// In-app notifications that replace the browser's alert() popups.
// Usage: const toast = useToast(); toast.success("Saved", "Optional details");

const ToastContext = createContext(null);

const VARIANTS = {
  success: { icon: FaCheckCircle, accent: "bg-emerald-500", iconColor: "text-emerald-500", duration: 4000 },
  error: { icon: FaExclamationCircle, accent: "bg-red-500", iconColor: "text-red-400", duration: 6500 },
  warning: { icon: FaExclamationTriangle, accent: "bg-amber-500", iconColor: "text-amber-500", duration: 5500 },
  info: { icon: FaInfoCircle, accent: "bg-[#5D5FEF]", iconColor: "text-[#5D5FEF]", duration: 4500 },
};

let nextId = 1;

function Toast({ toast, onClose }) {
  const [visible, setVisible] = useState(false);
  const variant = VARIANTS[toast.type] || VARIANTS.info;
  const Icon = variant.icon;

  useEffect(() => {
    const show = requestAnimationFrame(() => setVisible(true));
    return () => cancelAnimationFrame(show);
  }, []);

  useEffect(() => {
    if (toast.leaving) setVisible(false);
  }, [toast.leaving]);

  return (
    <div
      role={toast.type === "error" || toast.type === "warning" ? "alert" : "status"}
      className={`pointer-events-auto relative flex w-full overflow-hidden rounded-2xl bg-slate-900 shadow-xl ring-1 ring-white/10 transition-all duration-300 ease-out ${
        visible ? "translate-y-0 opacity-100" : "-translate-y-2 opacity-0"
      }`}
    >
      <div className={`w-1.5 shrink-0 ${variant.accent}`} />
      <div className="flex flex-1 items-start gap-3 p-4">
        <Icon className={`mt-0.5 shrink-0 text-xl ${variant.iconColor}`} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-slate-100">{toast.title}</p>
          {toast.message && <p className="mt-0.5 text-sm text-slate-400 break-words">{toast.message}</p>}
        </div>
        <button
          type="button"
          onClick={() => onClose(toast.id)}
          className="shrink-0 rounded-lg p-1 text-slate-500 transition-colors hover:bg-slate-800 hover:text-slate-200"
          aria-label="Dismiss notification"
        >
          <FaTimes className="text-sm" />
        </button>
      </div>
    </div>
  );
}

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const timers = useRef(new Map());

  const remove = useCallback((id) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    // Play the exit animation, then unmount.
    setToasts((list) => list.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), 300);
  }, []);

  const show = useCallback(
    (type, title, message) => {
      const id = nextId++;
      setToasts((list) => [...list.slice(-3), { id, type, title, message }]); // keep at most 4
      timers.current.set(id, setTimeout(() => remove(id), (VARIANTS[type] || VARIANTS.info).duration));
      return id;
    },
    [remove]
  );

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);

  const api = useMemo(
    () => ({
      success: (title, message) => show("success", title, message),
      error: (title, message) => show("error", title, message),
      warning: (title, message) => show("warning", title, message),
      info: (title, message) => show("info", title, message),
      dismiss: remove,
    }),
    [show, remove]
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 top-4 z-[100] flex flex-col items-center gap-3 px-4 sm:inset-x-auto sm:right-4 sm:items-end"
      >
        {toasts.map((t) => (
          <div key={t.id} className="w-full sm:w-96">
            <Toast toast={t} onClose={remove} />
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}
