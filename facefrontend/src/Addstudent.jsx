import "./App.css";
import { Link } from 'react-router-dom';
import AdminSidebar from './AdminSidebar';
import React, { useState, useRef } from 'react';
import useWebcam from './useWebcam';
import CameraOverlay from './CameraOverlay';
import CoursePicker from './CoursePicker';
import { useTimetable } from './timetable';
import { useToast } from './toast';
import { authHeaders } from './auth';
import { API_URL, FACE_API_URL } from "./config";

const Addstudent = () => {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);

  const [student, setStudent] = useState({
    name: '',
    usn: '' // Student ID (kept as "usn": face images, recognition and attendance are keyed on it)
  });
  const toast = useToast();

  const camera = useWebcam(videoRef);
  const { timetable } = useTimetable(60000);
  const [courses, setCourses] = useState([]);

  const handleChange = (e) => {
    setStudent({ ...student, [e.target.name]: e.target.value });
  };

  const captureAndSend = async () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;

    if (!student.name.trim() || !student.usn.trim()) {
      toast.warning("Missing details", "Please enter the student's name and Student ID.");
      return;
    }

    if (courses.length === 0) {
      toast.warning("No course selected", "Select at least one course the student is enrolling in.");
      return;
    }

    if (camera.status !== 'live') {
      toast.warning("Camera not ready", camera.error || "Please wait for the live video to appear.");
      return;
    }

    if (video && canvas) {
      const context = canvas.getContext('2d');
      context.drawImage(video, 0, 0, canvas.width, canvas.height);

      const imageData = canvas.toDataURL('image/jpeg');

      try {
        const response = await fetch(`${FACE_API_URL}/enroll`, {
          method: 'POST',
          headers: await authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ usn: student.usn, image: imageData })
        });

        const result = await response.json();
        if (!response.ok) {
          toast.error("Face not enrolled", result.message);
          return;
        }

        const dataResponse = await fetch(`${API_URL}/api/students`, {
          method: 'POST',
          headers: await authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ ...student, courses })
        });

        const dataResult = await dataResponse.json();
        if (!dataResponse.ok) {
          toast.error("Student details not saved", dataResult.message);
          return;
        }

        toast.success("Student enrolled", `${student.name} (${student.usn}) was enrolled in ${courses.join(', ')}.`);
        setStudent({ name: '', usn: '' });
        setCourses([]);

      } catch (err) {
        console.error('Error sending data to backend:', err);
        toast.error("Enrollment failed", "Could not reach the server. Make sure the face API and server are running.");
      }
    }
  };

  return (
    <div className="min-h-screen p-4 bg-split">
      <div className="flex flex-col lg:flex-row gap-6">


        <AdminSidebar />

        {/* Main Content */}
        <div className="flex-1">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center text-white mt-2 gap-4">

          </div>

          <div className="bg-slate-900 rounded-[1.1rem] shadow-md p-4">
            <h1 className="text-slate-100 font-semibold mb-4 ml-2">Add Students Here</h1>
            <div className="w-full grid gap-5 grid-cols-1 sm:grid-cols-2 mt-5 p-5">
              <input type="text" name="name" aria-label="Student Name" value={student.name} onChange={handleChange} className="placeholder:text-slate-500 rounded-xl bg-slate-800 px-4 py-2" placeholder="Enter the student name" />
              <input type="text" name="usn" aria-label="Student ID" value={student.usn} onChange={handleChange} className="placeholder:text-slate-500 rounded-xl bg-slate-800 px-4 py-2" placeholder="Enter the student ID" />
            </div>

            <div className="px-5">
              <h2 className="text-slate-100 font-semibold mb-1">Enrolled Courses</h2>
              <p className="text-xs text-slate-400 mb-3">The student can record attendance only for these classes, during their scheduled times.</p>
              <CoursePicker subjects={timetable?.subjects} selected={courses} onChange={setCourses} />
            </div>

            {/* Camera & Button */}
            <div className='flex flex-col lg:flex-row w-full gap-4 mt-6'>
              <div className='w-full lg:w-1/2 h-[53vh] bg-slate-800/40 backdrop-blur-lg border border-slate-800 rounded-2xl p-2 flex justify-center items-center overflow-hidden'>
                <div className="relative w-full h-full bg-black rounded-2xl shadow-2xl overflow-hidden">
                  <video ref={videoRef} autoPlay muted playsInline className="w-full h-full object-cover" />
                  <CameraOverlay {...camera} />
                  <canvas ref={canvasRef} width="640" height="480" className="hidden"></canvas>
                </div>
              </div>
              <div className='w-full lg:w-1/2 flex flex-col justify-start mt-5 items-center text-center'>
                <h1 className='text-slate-100 font-bold text-[1.5rem] mb-4'>Please place your face properly</h1>
                <button
                  onClick={captureAndSend}
                  className='w-sm rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-500 px-8 py-3 font-bold text-white transition-all hover:opacity-90 hover:shadow-lg'>
                  Enroll Face
                </button>
              </div>
            </div>
          </div>


        </div>
      </div>
    </div>
  );
};

export default Addstudent;
