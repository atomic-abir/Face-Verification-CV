import { useEffect, useState } from "react";
import { API_URL } from "./config";

// The weekly timetable lives on the server (server/server.js → WEEKLY_TIMETABLE).
// Pages read it from here so the frontend never keeps its own copy of class times.
export const TIMETABLE_URL = `${API_URL}/api/timetable`;

export const formatTime = (hhmm) => {
  if (!hhmm) return "";
  const [h, m] = hhmm.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

export const formatSlot = (c) => `${formatTime(c.start)} – ${formatTime(c.end)}`;

/** Fetches { week: [{day, classes}], today, current } and refreshes it every `refreshMs`. */
export function useTimetable(refreshMs = 30000) {
  const [timetable, setTimetable] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(TIMETABLE_URL);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!cancelled) {
          setTimetable(data);
          setError("");
        }
      } catch (err) {
        console.error("Error fetching timetable:", err);
        if (!cancelled) setError("Could not load the class timetable.");
      }
    };
    load();
    const id = setInterval(load, refreshMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [refreshMs]);

  return { timetable, error };
}
