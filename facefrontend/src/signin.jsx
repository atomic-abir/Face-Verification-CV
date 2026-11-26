import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { FaUserShield, FaEnvelope, FaLock } from "react-icons/fa";
import { useToast } from "./toast";
import { authEnabled, signInAdmin } from "./auth";
import { API_URL } from "./config";

const Signin = () => {
    const toast = useToast();
    const navigate = useNavigate();
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [submitting, setSubmitting] = useState(false);

    const handleSignin = async (e) => {
        e.preventDefault();
        if (!email.trim() || !password) {
            toast.warning("Missing details", "Enter your email and password.");
            return;
        }

        setSubmitting(true);
        try {
            if (authEnabled) {
                await signInAdmin(email.trim(), password);
                toast.success("Signed in", "Welcome to the Admin Panel.");
                navigate("/dashboard");
                return;
            }
            const response = await fetch(`${API_URL}/signin`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email: email.trim(), password }),
            });

            const data = await response.json();
            if (response.ok) {
                toast.success("Signed in", "Welcome to the Admin Panel.");
                navigate("/dashboard");
            } else {
                toast.error("Sign in failed", data.message);
            }
        } catch (err) {
            toast.error("Sign in failed", authEnabled ? err.message : "Could not reach the server. Please try again.");
            console.error(err);
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="min-h-screen flex flex-col md:flex-row bg-slate-950">
            {/* Banner */}
            <div className="relative overflow-hidden md:w-1/2 lg:w-[45%] bg-gradient-to-br from-slate-950 via-slate-900 to-slate-800 text-white px-8 py-12 sm:px-12 md:m-4 md:rounded-3xl flex flex-col justify-center">
                <div className="pointer-events-none absolute -top-24 -right-24 h-72 w-72 rounded-full bg-indigo-500/20 blur-3xl" />
                <div className="pointer-events-none absolute -bottom-24 -left-24 h-72 w-72 rounded-full bg-emerald-500/10 blur-3xl" />
                <div className="relative">
                    <div className="mb-8 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-white/10 ring-1 ring-white/15">
                        <FaUserShield className="text-2xl text-indigo-300" />
                    </div>
                    <h1 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold leading-snug tracking-wide uppercase">
                        Welcome to Daffodil International University Attendance Portal
                        <span className="mt-3 block text-indigo-300">– Admin Panel</span>
                    </h1>
                    <div className="mt-8 h-1 w-16 rounded-full bg-indigo-400" />
                </div>
            </div>

            {/* Login form */}
            <div className="flex flex-1 items-center justify-center px-4 py-12">
                <form onSubmit={handleSignin} className="w-full max-w-md rounded-3xl bg-slate-900 p-8 sm:p-10 shadow-2xl shadow-black/40 ring-1 ring-white/10">
                    <h2 className="mb-8 text-3xl font-bold text-white">Admin Login</h2>

                    <label htmlFor="signin-email" className="mb-1 block text-sm font-medium text-slate-300">Email</label>
                    <div className="relative mb-5">
                        <FaEnvelope className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input
                            type="email"
                            id="signin-email"
                            autoComplete="username"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            className="w-full rounded-xl border border-slate-700 bg-slate-800 py-3 pl-11 pr-4 text-slate-100 placeholder:text-slate-500 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/40"
                            placeholder="Email address"
                            required
                        />
                    </div>

                    <label htmlFor="signin-password" className="mb-1 block text-sm font-medium text-slate-300">Password</label>
                    <div className="relative mb-8">
                        <FaLock className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input
                            type="password"
                            id="signin-password"
                            autoComplete="current-password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className="w-full rounded-xl border border-slate-700 bg-slate-800 py-3 pl-11 pr-4 text-slate-100 placeholder:text-slate-500 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/40"
                            placeholder="Password"
                            required
                        />
                    </div>

                    <button
                        type="submit"
                        disabled={submitting}
                        className="w-full rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-500 px-8 py-3 font-bold text-white shadow-lg shadow-indigo-900/40 transition-all hover:from-indigo-500 hover:to-indigo-400 hover:shadow-lg disabled:opacity-60"
                    >
                        {submitting ? "Signing in…" : "Sign In"}
                    </button>
                </form>
            </div>
        </div>
    );
};

export default Signin;
