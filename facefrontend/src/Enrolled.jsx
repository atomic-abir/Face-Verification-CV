import "./App.css";
import { Link } from 'react-router-dom';
import AdminSidebar from './AdminSidebar';
import { FaTrash, FaPen } from 'react-icons/fa';
import axios from 'axios';
import React, { useState, useEffect } from 'react';
import { useAttendance, presentIdsToday } from './attendance';
import { useTimetable } from './timetable';
import CoursePicker from './CoursePicker';
import { useToast } from './toast';
import { API_URL } from "./config";

const Enrolled = () => {
  const [students, setStudents] = useState([]);
  // Class (face recognition) + manual attendance, refreshed automatically.
  const { logs: attendanceLogs, reload: reloadAttendance } = useAttendance();
  const { timetable } = useTimetable(60000);
  const [studentToEdit, setStudentToEdit] = useState(null);
  const [editCourses, setEditCourses] = useState([]);
  const [savingCourses, setSavingCourses] = useState(false);
  const [editError, setEditError] = useState('');
  const [search, setSearch] = useState('');
  const [filteredSuggestions, setFilteredSuggestions] = useState([]);
  const [selectedStudent, setSelectedStudent] = useState(null);
  const [studentToDelete, setStudentToDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const toast = useToast();

  useEffect(() => {
    const fetchStudents = async () => {
      try {
        const studentsRes = await axios.get(`${API_URL}/api/students`);
        setStudents(studentsRes.data);
      } catch (err) {
        console.error("Error fetching data:", err);
      }
    };

    fetchStudents();
  }, []);

  const presentIds = presentIdsToday(attendanceLogs);
  const getAttendanceStatus = (usn) => (presentIds.has(usn) ? "Present" : "Absent");

  const openEditCourses = (student) => {
    setEditError('');
    setEditCourses(student.courses || []);
    setStudentToEdit(student);
  };

  const closeEditCourses = () => {
    if (savingCourses) return;
    setStudentToEdit(null);
    setEditError('');
  };

  const saveCourses = async () => {
    if (editCourses.length === 0) {
      setEditError('Select at least one course.');
      return;
    }
    setSavingCourses(true);
    setEditError('');
    try {
      const res = await axios.put(`${API_URL}/api/students/${studentToEdit._id}/courses`, { courses: editCourses });
      const updated = res.data.student;
      setStudents((prev) => prev.map((s) => (s._id === updated._id ? updated : s)));
      if (selectedStudent?._id === updated._id) setSelectedStudent(updated);
      setStudentToEdit(null);
      toast.success("Courses updated", res.data.message);
    } catch (err) {
      setEditError(err.response?.data?.message || "Failed to update courses. Is the server running?");
    } finally {
      setSavingCourses(false);
    }
  };

  const handleSearchChange = (e) => {
    const query = e.target.value.toLowerCase();
    setSearch(query);

    if (!query) {
      setFilteredSuggestions([]);
    } else {
      const suggestions = students.filter((student) => {
        const nameMatch = student.name?.toLowerCase().includes(query);
        const usnMatch = student.usn?.toLowerCase().includes(query);
        return nameMatch || usnMatch;
      });
      setFilteredSuggestions(suggestions);
    }
  };

  const handleSuggestionClick = (student) => {
    setSelectedStudent(student);
    setSearch('');
    setFilteredSuggestions([]);
  };

  const closeModal = () => setSelectedStudent(null);

  // Other records using the same Student ID share its face images and attendance.
  const sharesStudentId = (student) =>
    students.some((s) => s._id !== student._id && s.usn === student.usn);

  const askDelete = (student) => {
    setDeleteError('');
    setStudentToDelete(student);
  };

  const cancelDelete = () => {
    if (deleting) return;
    setStudentToDelete(null);
    setDeleteError('');
  };

  const confirmDelete = async () => {
    const student = studentToDelete;
    setDeleting(true);
    setDeleteError('');
    try {
      const res = await axios.delete(`${API_URL}/api/students/${student._id}`);
      setStudents((prev) => prev.filter((s) => s._id !== student._id));
      if (res.data.deleted?.attendance > 0) {
        reloadAttendance();
      }
      if (selectedStudent?._id === student._id) setSelectedStudent(null);
      setStudentToDelete(null);
      toast.success("Student deleted", res.data.message);
    } catch (err) {
      if (err.response?.status === 404) {
        // Already gone on the server: drop it from the list too.
        setStudents((prev) => prev.filter((s) => s._id !== student._id));
        setStudentToDelete(null);
        toast.info("Already deleted", err.response.data.message);
      } else {
        setDeleteError(err.response?.data?.message || "Failed to delete student. Is the server running?");
      }
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="min-h-screen p-4 bg-split relative">
      {selectedStudent && (
        <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center">
          <div className="bg-slate-900 rounded-xl p-6 w-96 shadow-lg relative">
            <button onClick={closeModal} className="absolute top-2 right-3 text-xl text-slate-400 hover:text-white">
              &times;
            </button>
            <h2 className="text-lg font-semibold mb-4">Student Details</h2>
            <div className="space-y-2 text-sm text-slate-100">
              <p><strong>Name:</strong> {selectedStudent.name}</p>
              <p><strong>Student ID:</strong> {selectedStudent.usn}</p>
              <p><strong>Enrolled Courses:</strong> {selectedStudent.courses?.length ? selectedStudent.courses.join(', ') : 'None'}</p>
              <p><strong>Enrolled At:</strong> {new Date(selectedStudent.enrolledAt).toLocaleDateString()}</p>
            </div>
          </div>
        </div>
      )}

      {studentToEdit && (
        <div
          className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-courses-title"
        >
          <div className="bg-slate-900 rounded-xl p-6 w-[32rem] max-w-[92vw] shadow-lg relative">
            <h2 id="edit-courses-title" className="text-lg font-semibold mb-1">Edit Enrolled Courses</h2>
            <p className="text-sm text-slate-300 mb-4">
              <strong>{studentToEdit.name}</strong> (Student ID: <strong>{studentToEdit.usn}</strong>) can record attendance only
              for the selected courses, during their scheduled class times.
            </p>
            <CoursePicker subjects={timetable?.subjects} selected={editCourses} onChange={setEditCourses} disabled={savingCourses} />
            {editError && <p className="mt-3 text-sm text-red-400">{editError}</p>}
            <div className="mt-5 flex justify-end gap-3">
              <button
                onClick={closeEditCourses}
                disabled={savingCourses}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={saveCourses}
                disabled={savingCourses}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-500 text-white font-semibold hover:opacity-90 disabled:opacity-50"
              >
                {savingCourses ? 'Saving…' : 'Save Courses'}
              </button>
            </div>
          </div>
        </div>
      )}

      {studentToDelete && (
        <div
          className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-title"
        >
          <div className="bg-slate-900 rounded-xl p-6 w-[28rem] max-w-[92vw] shadow-lg relative">
            <h2 id="delete-title" className="text-lg font-semibold mb-3 text-red-400">Delete student?</h2>
            <p className="text-sm text-slate-100">
              <strong>{studentToDelete.name}</strong> (Student ID: <strong>{studentToDelete.usn}</strong>) will be permanently deleted.
            </p>
            {sharesStudentId(studentToDelete) ? (
              <p className="mt-3 text-sm text-amber-300 bg-amber-500/10 rounded-lg p-3">
                Another enrolled student uses the same Student ID, so its face images and attendance records are shared
                and will be <strong>kept</strong>. Only this student record will be removed.
              </p>
            ) : (
              <ul className="mt-3 text-sm text-slate-300 list-disc ml-5 space-y-1">
                <li>The student record</li>
                <li>All enrolled face images (they will no longer be recognized)</li>
                <li>All daily and period-wise attendance records</li>
              </ul>
            )}
            <p className="mt-3 text-sm font-semibold text-slate-100">This cannot be undone.</p>
            {deleteError && <p className="mt-3 text-sm text-red-400">{deleteError}</p>}
            <div className="mt-5 flex justify-end gap-3">
              <button
                onClick={cancelDelete}
                disabled={deleting}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={confirmDelete}
                disabled={deleting}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-semibold disabled:opacity-50"
              >
                {deleting ? 'Deleting…' : 'Delete permanently'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-col lg:flex-row gap-6">
        {/* Sidebar */}
        <AdminSidebar />

        {/* Main content */}
        <div className="flex-1">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center text-white mb-6 gap-4">
            <div>
              <p>Pages / Enrolled</p>
              <h1 className="text-lg font-semibold">Enrolled Students</h1>
            </div>
            <div className="relative">
              <input
                type="text"
                placeholder="Search Student Here"
                value={search}
                onChange={handleSearchChange}
                className="text-slate-100 placeholder:text-slate-500 rounded-xl bg-slate-800 px-4 py-2 focus:ring-2 focus:ring-blue-500 w-80"
              />
              {filteredSuggestions.length > 0 && (
                <div className="absolute w-full mt-1 bg-slate-900 shadow-lg rounded-lg max-h-60 overflow-auto z-10">
                  <ul className="text-sm text-slate-100">
                    {filteredSuggestions.map((student) => (
                      <li
                        key={student._id}
                        className="py-2 px-4 hover:bg-slate-800 cursor-pointer"
                        onClick={() => handleSuggestionClick(student)}
                      >
                        {student.name} ({student.usn})
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>

          {/* Students Table */}
          <div className="bg-slate-900 rounded-[1.1rem] shadow-md p-4">
            <h1 className="text-slate-100 ml-2 font-bold">List of Enrolled Students</h1>
            <div className="overflow-x-auto mt-5">
              <table className="min-w-full table-auto border-separate border-spacing-y-2 text-sm text-slate-100">
                <thead>
                  <tr className="bg-slate-800 text-slate-100">
                    <th className="text-left px-4 py-3 rounded-l-lg">Name</th>
                    <th className="text-left px-4 py-3">Student ID</th>
                    <th className="text-left px-4 py-3">Enrolled Courses</th>
                    <th className="text-left px-4 py-3">Enrolled At</th>
                    <th className="text-left px-4 py-3">Status</th>
                    <th className="text-left px-4 py-3 rounded-r-lg">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {students.length > 0 ? (
                    students.map((student) => (
                      <tr key={student._id} className="hover:bg-slate-800/70 transition duration-200">
                        <td className="px-4 py-3">{student.name}</td>
                        <td className="px-4 py-3">{student.usn}</td>
                        <td className="px-4 py-3">
                          {student.courses?.length ? (
                            <div className="flex flex-wrap gap-1">
                              {student.courses.map((c) => (
                                <span key={c} className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-xs text-indigo-200">{c}</span>
                              ))}
                            </div>
                          ) : (
                            <span className="text-xs text-amber-400">None assigned</span>
                          )}
                        </td>
                        <td className="px-4 py-3">{new Date(student.enrolledAt).toLocaleDateString()}</td>
                        <td className="px-4 py-3 font-semibold">
                          <span className={getAttendanceStatus(student.usn) === "Present" ? "text-emerald-400" : "text-red-400"}>
                            {getAttendanceStatus(student.usn)}
                          </span>
                        </td>
                        <td className="px-4 py-3 rounded-r-lg">
                          <div className="flex flex-wrap gap-2">
                          <button
                            onClick={() => openEditCourses(student)}
                            aria-label={`Edit courses for ${student.name}`}
                            className="inline-flex items-center gap-1 rounded-lg bg-indigo-500/15 px-3 py-1 text-indigo-300 hover:bg-indigo-500/25 active:bg-indigo-500/35 transition-all duration-200"
                          >
                            <FaPen className="text-xs" />
                            <span>Edit Courses</span>
                          </button>
                          <button
                            onClick={() => askDelete(student)}
                            aria-label={`Delete ${student.name}`}
                            className="inline-flex items-center gap-1 rounded-lg bg-red-500/10 px-3 py-1 text-red-400 hover:bg-red-500/20 active:bg-red-500/30 transition-all duration-200"
                          >
                            <FaTrash className="text-xs" />
                            <span>Delete Student</span>
                          </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan="6" className="text-center py-4 text-slate-400">No students enrolled.</td>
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

export default Enrolled;
