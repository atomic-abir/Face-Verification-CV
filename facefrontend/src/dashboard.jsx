import "./App.css";
import AdminSidebar from './AdminSidebar';
import { FaUserGraduate, FaClipboardList, FaUsers, FaListAlt, FaChevronLeft, FaChevronRight, FaCalendarAlt } from 'react-icons/fa';
import axios from 'axios';
import React, { useState, useEffect, useCallback } from 'react';
import { useToast } from './toast';
import { API_URL } from "./config";

const API = API_URL;
const PAGE_SIZE = 8;

// Local calendar day as "YYYY-MM-DD" (matches the date stored on each attendance record).
const toDateKey = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayKey = () => toDateKey(new Date());
const shiftDate = (key, days) => {
    const [y, m, d] = key.split('-').map(Number);
    return toDateKey(new Date(y, m - 1, d + days));
};
const formatLongDate = (key) => {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
};
const formatShortDate = (key) => {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

const StatCard = ({ icon, label, value, accent }) => (
    <div className="bg-slate-900 rounded-[1.1rem] p-4 shadow-sm ring-1 ring-white/5 flex items-center justify-between">
        <div className="flex flex-col space-y-1">
            <div className={`w-9 h-9 flex items-center justify-center rounded-md ${accent.bg} ${accent.text}`}>
                {React.createElement(icon, { className: "text-lg" })}
            </div>
            <p className={`text-sm font-semibold pt-1 ${accent.text}`}>{label}</p>
        </div>
        <p className="text-5xl font-bold text-slate-100 px-4">{value}</p>
    </div>
);

const Dashboard = () => {
    const toast = useToast();
    const [selectedDate, setSelectedDate] = useState(todayKey);
    const [daily, setDaily] = useState(null);
    const [loading, setLoading] = useState(true);
    const [dates, setDates] = useState([]);
    const [selectedCourse, setSelectedCourse] = useState("All");
    const [currentPage, setCurrentPage] = useState(1);

    const isToday = selectedDate === todayKey();

    const loadDay = useCallback(async (date, { quiet = false } = {}) => {
        if (!quiet) setLoading(true);
        try {
            const res = await axios.get(`${API}/api/attendance/daily`, { params: { date } });
            setDaily(res.data);
        } catch (err) {
            console.error("Error fetching daily attendance:", err);
            if (!quiet) toast.error("Could not load attendance", err.response?.data?.message || "Is the server running?");
        } finally {
            setLoading(false);
        }
    }, [toast]);

    const loadDates = useCallback(async () => {
        try {
            const res = await axios.get(`${API}/api/attendance/dates`);
            setDates(res.data);
        } catch (err) {
            console.error("Error fetching attendance dates:", err);
        }
    }, []);

    // Load the selected day; keep today's view live while the dashboard is open.
    useEffect(() => {
        loadDay(selectedDate);
        if (!isToday) return undefined;
        const id = setInterval(() => { loadDay(selectedDate, { quiet: true }); loadDates(); }, 15000);
        return () => clearInterval(id);
    }, [selectedDate, isToday, loadDay, loadDates]);

    useEffect(() => { loadDates(); }, [loadDates]);

    const selectDate = (date) => {
        if (!date) return;
        setSelectedDate(date);
        setSelectedCourse("All");
        setCurrentPage(1);
    };

    const handleManualAttendance = async () => {
        const name = document.querySelector('input[name="manual_name"]').value;
        const usn = document.querySelector('input[name="manual_usn"]').value;
        const course = document.querySelector('input[name="manual_course"]').value;
        const recognizedAtInput = document.querySelector('input[name="recognizedAt"]').value;

        try {
            const res = await axios.post(`${API}/api/attendance`, {
                name,
                usn,
                course,
                recognizedAt: recognizedAtInput || undefined
            });
            toast.success("Attendance recorded", res.data.message);
            // Show the day the attendance was recorded for.
            const recordedDay = recognizedAtInput ? recognizedAtInput.slice(0, 10) : todayKey();
            if (recordedDay === selectedDate) loadDay(selectedDate, { quiet: true });
            else selectDate(recordedDay);
            loadDates();
        } catch (err) {
            const message = err.response?.data?.message || "Could not reach the server. Please try again.";
            if (err.response?.data?.code === "ALREADY_RECORDED") toast.warning("Attendance Already Recorded", message);
            else toast.error("Attendance not recorded", message);
        }
    };

    const records = daily?.records ?? [];
    const courseList = ["All", ...new Set(records.map((log) => log.subject).filter(Boolean))];
    const filtered = selectedCourse === "All" ? records : records.filter((log) => log.subject === selectedCourse);
    const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    const page = Math.min(currentPage, pageCount);
    const pageRecords = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

    const navButton = "inline-flex h-10 w-10 items-center justify-center rounded-xl bg-slate-800 text-slate-300 ring-1 ring-white/10 transition hover:bg-slate-700 hover:text-white disabled:opacity-40 disabled:hover:bg-slate-800";

    return (
        <div className="min-h-screen p-4 bg-split">
            <div className="flex flex-col lg:flex-row gap-6">

                <AdminSidebar />

                <div className="flex-1 min-w-0">
                    {/* Header + date selector */}
                    <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center text-white mb-4 gap-4">
                        <div>
                            <p className="text-slate-300">Pages / Dashboard</p>
                            <h1 className="text-lg font-semibold">Dashboard</h1>
                        </div>
                        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Select attendance date">
                            <button type="button" className={navButton} onClick={() => selectDate(shiftDate(selectedDate, -1))} aria-label="Previous day">
                                <FaChevronLeft />
                            </button>
                            <label className="relative">
                                <span className="sr-only">Attendance date</span>
                                <FaCalendarAlt className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-indigo-300" />
                                <input
                                    type="date"
                                    value={selectedDate}
                                    max={todayKey()}
                                    onChange={(e) => selectDate(e.target.value)}
                                    className="h-10 rounded-xl bg-slate-800 pl-9 pr-3 text-sm text-slate-100 ring-1 ring-white/10 outline-none focus:ring-2 focus:ring-indigo-400"
                                />
                            </label>
                            <button type="button" className={navButton} onClick={() => selectDate(shiftDate(selectedDate, 1))} disabled={isToday} aria-label="Next day">
                                <FaChevronRight />
                            </button>
                            <button
                                type="button"
                                onClick={() => selectDate(todayKey())}
                                disabled={isToday}
                                className="h-10 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:bg-slate-800 disabled:text-slate-500"
                            >
                                Today
                            </button>
                        </div>
                    </div>

                    {/* Selected day + recent days that have attendance */}
                    <div className="mb-5 flex flex-col gap-3">
                        <h2 className="text-xl font-bold text-white">
                            {formatLongDate(selectedDate)}
                            {isToday && <span className="ml-2 align-middle rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-300">Today · live</span>}
                        </h2>
                        {dates.length > 0 && (
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">Days with attendance:</span>
                                {dates.slice(0, 10).map(({ date, records: count }) => (
                                    <button
                                        key={date}
                                        type="button"
                                        onClick={() => selectDate(date)}
                                        className={`rounded-full px-3 py-1 text-xs font-medium ring-1 transition ${
                                            date === selectedDate
                                                ? "bg-indigo-500/20 text-indigo-200 ring-indigo-400/40"
                                                : "bg-slate-800 text-slate-300 ring-white/10 hover:bg-slate-700"
                                        }`}
                                    >
                                        {formatShortDate(date)} <span className="text-slate-400">· {count}</span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Stats for the selected day */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-6">
                        <StatCard icon={FaUserGraduate} label="Students in the class" value={daily?.totalStudents ?? '–'} accent={{ bg: 'bg-emerald-500/15', text: 'text-emerald-400' }} />
                        <StatCard icon={FaClipboardList} label="Students Present" value={daily?.presentCount ?? '–'} accent={{ bg: 'bg-blue-500/15', text: 'text-blue-400' }} />
                        <StatCard icon={FaUsers} label="Students Absent" value={daily?.absentCount ?? '–'} accent={{ bg: 'bg-red-500/15', text: 'text-red-400' }} />
                        <StatCard icon={FaListAlt} label="Attendance Records" value={daily?.totalRecords ?? '–'} accent={{ bg: 'bg-indigo-500/15', text: 'text-indigo-300' }} />
                    </div>

                    <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
                        {/* Day's attendance records */}
                        <div className="xl:col-span-2 bg-slate-900 rounded-[1.1rem] shadow-md ring-1 ring-white/5 p-4 min-w-0">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-2">
                                <h3 className="text-slate-100 ml-2 font-bold">
                                    Attendance on {formatShortDate(selectedDate)}
                                    <span className="ml-2 text-sm font-normal text-slate-400">({filtered.length} record{filtered.length === 1 ? '' : 's'})</span>
                                </h3>
                                <div className="flex items-center">
                                    <label htmlFor="filter" className="text-sm text-slate-300 mr-2 font-semibold">Course:</label>
                                    <select
                                        id="filter"
                                        value={selectedCourse}
                                        onChange={(e) => { setSelectedCourse(e.target.value); setCurrentPage(1); }}
                                        className="rounded-lg bg-slate-800 px-3 py-1.5 text-sm text-slate-100 ring-1 ring-white/10"
                                    >
                                        {courseList.map((course) => (
                                            <option key={course} value={course}>
                                                {course}{course !== "All" && daily?.bySubject?.[course] ? ` (${daily.bySubject[course]})` : ''}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            <div className="overflow-x-auto mt-2">
                                <table className="min-w-full table-auto border-separate border-spacing-y-2 text-sm text-slate-100">
                                    <thead>
                                        <tr className="bg-slate-800 text-slate-100">
                                            <th className="text-left px-4 py-3 rounded-l-lg">Name</th>
                                            <th className="text-left px-4 py-3">Student ID</th>
                                            <th className="text-left px-4 py-3">Course / Class</th>
                                            <th className="text-left px-4 py-3">Type</th>
                                            <th className="text-left px-4 py-3 rounded-r-lg">Time</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {loading && !daily ? (
                                            <tr><td colSpan="5" className="text-center py-6 text-slate-500">Loading attendance…</td></tr>
                                        ) : pageRecords.length > 0 ? (
                                            pageRecords.map((log) => (
                                                <tr key={`${log.source}-${log._id}`} className="hover:bg-slate-800/70 transition-colors duration-200">
                                                    <td className="px-4 py-3">{log.name}</td>
                                                    <td className="px-4 py-3">{log.usn}</td>
                                                    <td className="px-4 py-3">{log.subject || '—'}</td>
                                                    <td className="px-4 py-3">
                                                        <span className={`rounded-full px-2 py-0.5 text-xs ${log.source === 'class' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}>
                                                            {log.source === 'class' ? 'Face scan' : 'Manual'}
                                                        </span>
                                                    </td>
                                                    <td className="px-4 py-3 whitespace-nowrap">
                                                        {new Date(log.recognizedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                                                    </td>
                                                </tr>
                                            ))
                                        ) : (
                                            <tr>
                                                <td colSpan="5" className="text-center py-6 text-slate-500">
                                                    No attendance recorded on {formatLongDate(selectedDate)}.
                                                </td>
                                            </tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>

                            {/* Pagination */}
                            {filtered.length > PAGE_SIZE && (
                                <div className="flex items-center justify-center gap-4 text-sm text-slate-400 mt-3">
                                    <button type="button" onClick={() => setCurrentPage(page - 1)} disabled={page === 1} className="hover:text-white disabled:text-slate-600">Prev</button>
                                    <span className="font-semibold text-slate-300">Page {page} of {pageCount}</span>
                                    <button type="button" onClick={() => setCurrentPage(page + 1)} disabled={page === pageCount} className="hover:text-white disabled:text-slate-600">Next</button>
                                </div>
                            )}
                        </div>

                        {/* Manual attendance */}
                        <div className="bg-slate-900 rounded-[1.1rem] shadow-md ring-1 ring-white/5 p-5 h-fit">
                            <h3 className="text-slate-100 font-semibold">Add Attendance Manually</h3>
                            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 gap-2 mt-5">
                                <input type="text" name="manual_name" className="w-full placeholder:text-slate-500 rounded-xl bg-slate-800 px-4 py-2" placeholder="Enter the student's name" />
                                <input type="text" name="manual_usn" className="w-full placeholder:text-slate-500 rounded-xl bg-slate-800 px-4 py-2" placeholder="Enter the student's ID" />
                                <input type="text" name="manual_course" className="w-full placeholder:text-slate-500 rounded-xl bg-slate-800 px-4 py-2" placeholder="Enter the student's Course" />
                                <input type="datetime-local" name="recognizedAt" aria-label="Date and time (optional, defaults to now)" className="w-full rounded-xl bg-slate-800 px-4 py-2" />
                            </div>
                            <button onClick={handleManualAttendance} className="w-full mt-4 rounded-xl p-2.5 bg-gradient-to-r from-indigo-600 to-indigo-500 font-bold text-white transition-all hover:opacity-90 hover:shadow-lg">
                                Mark Attendance
                            </button>
                        </div>
                    </div>

                    {/* Footer */}
                    <div className="text-center text-sm text-slate-400 mt-8">
                        © 2026, Made by <span className="font-semibold text-slate-300">Atomic Abir</span>.
                    </div>
                </div>
            </div>
        </div>
    );
};

export default Dashboard;
