import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { checkAdminSession } from "./auth";

// Wraps every Admin Panel page: only a signed-in administrator gets in.
const RequireAdmin = ({ children }) => {
  const [state, setState] = useState("checking"); // checking | allowed | denied

  useEffect(() => {
    let active = true;
    checkAdminSession().then((ok) => active && setState(ok ? "allowed" : "denied"));
    return () => { active = false; };
  }, []);

  if (state === "checking") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-400">
        Checking your session…
      </div>
    );
  }
  return state === "allowed" ? children : <Navigate to="/admin" replace />;
};

export default RequireAdmin;
