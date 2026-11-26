import { useCallback, useEffect, useState } from "react";
import axios from "axios";
import { API_URL } from "./config";

const API = API_URL;

// Attendance is stored in two places:
//  - class attendance from face recognition  → /api/periodwise-attendance
//  - manual attendance from the dashboard    → /api/attendance
// Admin pages read both so every recorded attendance shows up everywhere.
export async function fetchAllAttendance() {
  const [periodwise, manual] = await Promise.all([
    axios.get(`${API}/api/periodwise-attendance`),
    axios.get(`${API}/api/attendance`),
  ]);
  const logs = [
    ...periodwise.data.map((l) => ({ ...l, source: "class", subject: l.period })),
    ...manual.data.map((l) => ({ ...l, source: "manual", subject: l.course })),
  ];
  return logs.sort((a, b) => new Date(b.recognizedAt) - new Date(a.recognizedAt));
}

// Same local calendar day (not UTC), so "today" matches the user's clock.
export const isToday = (date) => new Date(date).toDateString() === new Date().toDateString();

/** Student IDs with any attendance recorded today. */
export const presentIdsToday = (logs) => new Set(logs.filter((l) => isToday(l.recognizedAt)).map((l) => l.usn));

/** Loads all attendance and refreshes it every `refreshMs` (and on demand via `reload`). */
export function useAttendance(refreshMs = 15000) {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    try {
      setLogs(await fetchAllAttendance());
    } catch (err) {
      console.error("Error fetching attendance:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();
    const id = setInterval(reload, refreshMs);
    const onFocus = () => reload();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", onFocus);
    };
  }, [reload, refreshMs]);

  return { logs, loading, reload, setLogs };
}
