import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import AdminSidebar from './AdminSidebar';
import { FaChalkboardTeacher } from 'react-icons/fa';
import { useTimetable, formatSlot, formatTime } from "./timetable";
import { authHeaders } from "./auth";
import { API_URL } from "./config";

const Period = () => {
  const [attendanceData, setAttendanceData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("");
  const [dayFilter, setDayFilter] = useState("");
  const { timetable, error: timetableError } = useTimetable();

  useEffect(() => {
    const fetchAttendanceData = async () => {
      try {
        const response = await fetch(`${API_URL}/api/periodwise-attendance`, { headers: await authHeaders() });
        const data = await response.json();
        setAttendanceData(data);
      } catch (error) {
        console.error("Error fetching attendance data:", error);
      } finally {
        setLoading(false);
      }
    };

    fetchAttendanceData();
  }, []);

  const classDays = timetable?.week.filter((d) => d.classes.length > 0) ?? [];

  // Every subject in the timetable, with the days/times it is taught.
  const subjects = [];
  classDays.forEach(({ day, classes }) =>
    classes.forEach((c) => {
      let s = subjects.find((x) => x.name === c.subject);
      if (!s) subjects.push((s = { name: c.subject, slots: [] }));
      s.slots.push(`${day.slice(0, 3)} ${formatTime(c.start)}`);
    })
  );

  const logDay = (log) => log.day || new Date(log.recognizedAt).toLocaleDateString("en-US", { weekday: "long" });

  const filteredData = attendanceData.filter(
    (log) => (!filter || log.period === filter) && (!dayFilter || logDay(log) === dayFilter)
  );

  const isCurrent = (day, c) =>
    timetable?.current?.subject && timetable.current.day === day && timetable.current.start === c.start;

  return (
    <div className="min-h-screen p-4 bg-split relative">
      <div className="flex flex-col lg:flex-row gap-6">
        {/* Sidebar */}
        <AdminSidebar />

        {/* Main Content */}
        <div className="flex-1">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center text-white mb-6 gap-4">
            <div>
              <p>Pages / Period Wise</p>
              <h1 className="text-lg font-semibold">Student Attendance Period Wise</h1>
            </div>
          </div>

          <div className="bg-slate-900 rounded-[1.1rem] shadow-md p-4">
            <h1 className="text-slate-100 ml-2 font-bold">Weekly Timetable</h1>
            {timetableError && <p className="ml-2 mt-2 text-sm text-red-400">{timetableError}</p>}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-5">
              {classDays.map(({ day, classes }) => (
                <div
                  key={day}
                  className={`p-4 rounded-2xl bg-slate-800/70 ${day === timetable.today ? "ring-2 ring-blue-500" : ""}`}
                >
                  <h2 className="font-semibold text-lg mb-2">
                    {day} {day === timetable.today && <span className="text-xs text-blue-400">(Today)</span>}
                  </h2>
                  <ul className="space-y-2 text-sm">
                    {classes.map((c) => (
                      <li
                        key={c.start}
                        className={`rounded-lg px-3 py-2 ${isCurrent(day, c) ? "bg-emerald-500/15 font-semibold" : "bg-slate-900"}`}
                      >
                        <div>{c.subject}</div>
                        <div className="text-slate-400">
                          {formatSlot(c)} {isCurrent(day, c) && <span className="text-emerald-300">• Now</span>}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>

            <h1 className="text-slate-100 ml-2 mt-6 font-bold">Attendance by Subject</h1>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-5">
              {subjects.map((subject) => {
                const count = attendanceData.filter((log) => log.period === subject.name).length;
                return (
                  <div key={subject.name} className="p-5 rounded-2xl bg-slate-800/70 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FaChalkboardTeacher className="text-3xl text-indigo-400 shrink-0" />
                      <div>
                        <h2 className="font-semibold text-xl">{subject.name}</h2>
                        <p className="text-xs text-slate-400">{subject.slots.join(" · ")}</p>
                      </div>
                    </div>
                    <h2 className="text-5xl font-bold">{count}</h2>
                  </div>
                );
              })}
            </div>

            {/* Filter Dropdown */}
            <div className="mt-5 space-y-4">
              <div className="flex items-center space-x-2">
                <label htmlFor="courseFilter" className="text-sm font-medium text-slate-300">
                  Filter by Subject:
                </label>
                <select
                  id="courseFilter"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  className="border border-slate-700 rounded px-3 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  <option value="">All</option>
                  {subjects.map((s) => (
                    <option key={s.name} value={s.name}>{s.name}</option>
                  ))}
                </select>
                <label htmlFor="dayFilter" className="text-sm font-medium text-slate-300 ml-4">
                  Day:
                </label>
                <select
                  id="dayFilter"
                  value={dayFilter}
                  onChange={(e) => setDayFilter(e.target.value)}
                  className="border border-slate-700 rounded px-3 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  <option value="">All</option>
                  {classDays.map(({ day }) => (
                    <option key={day} value={day}>{day}</option>
                  ))}
                </select>
              </div>

              {/* Attendance Table */}
              <table className="min-w-full table-auto border-separate border-spacing-y-2 text-sm text-slate-100">
                <thead>
                  <tr className="bg-slate-800 text-slate-100">
                    <th className="text-left px-4 py-3 rounded-l-lg">Name</th>
                    <th className="text-left px-4 py-3">Student ID</th>
                    <th className="text-left px-4 py-3">Subject</th>
                    <th className="text-left px-4 py-3">Day</th>
                    <th className="text-left px-4 py-3">Class Time</th>
                    <th className="text-left px-4 py-3 rounded-r-lg">Recorded At</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan="6" className="text-center py-4 text-slate-400">Loading attendance data...</td>
                    </tr>
                  ) : filteredData.length > 0 ? (
                    filteredData.map((log) => (
                      <tr key={log._id} className="hover:bg-slate-800 rounded-xl">
                        <td className="px-4 py-2 rounded-l-xl">{log.name}</td>
                        <td className="px-4 py-2">{log.usn}</td>
                        <td className="px-4 py-2">{log.period}</td>
                        <td className="px-4 py-2">{logDay(log)}</td>
                        <td className="px-4 py-2">{log.startTime ? formatSlot({ start: log.startTime, end: log.endTime }) : "—"}</td>
                        <td className="px-4 py-2">{new Date(log.recognizedAt).toLocaleString()}</td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan="6" className="text-center py-4 text-slate-400">No attendance records found.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Period;
