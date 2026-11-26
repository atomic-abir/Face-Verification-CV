// Checkbox list of the courses (timetable subjects) a student can be enrolled in.
const CoursePicker = ({ subjects = [], selected = [], onChange, disabled = false }) => {
  const toggle = (subject) =>
    onChange(selected.includes(subject) ? selected.filter((s) => s !== subject) : [...selected, subject]);

  if (subjects.length === 0) {
    return <p className="text-sm text-slate-400">Loading courses…</p>;
  }

  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Enrolled courses">
      {subjects.map((subject) => {
        const checked = selected.includes(subject);
        return (
          <label
            key={subject}
            className={`flex items-center gap-2 rounded-xl px-4 py-2 text-sm cursor-pointer select-none transition-all duration-200 border ${
              checked ? "bg-indigo-500/15 border-indigo-400 text-indigo-200" : "bg-slate-800 border-transparent text-slate-100 hover:bg-slate-700"
            } ${disabled ? "opacity-50 cursor-not-allowed" : ""}`}
          >
            <input
              type="checkbox"
              className="accent-blue-600"
              checked={checked}
              disabled={disabled}
              onChange={() => toggle(subject)}
            />
            {subject}
          </label>
        );
      })}
    </div>
  );
};

export default CoursePicker;
