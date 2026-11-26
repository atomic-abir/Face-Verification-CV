import React, { useEffect, useRef, useState } from "react";
import axios from "axios";
import useWebcam from "./useWebcam";
import CameraOverlay from "./CameraOverlay";
import { useTimetable, formatSlot } from "./timetable";
import { useToast } from "./toast";
import LivenessOverlay from "./LivenessOverlay";
import { API_URL, FACE_API_URL } from "./config";

const FACE_API = FACE_API_URL;
const LIVENESS_FAILED = "Liveness Verification Failed – Please show your real face.";

const Front = () => {
  const [recognizedName, setRecognizedName] = useState("Student ID will appear here");
  const [recognizedStudentName, setRecognizedStudentName] = useState("Name will appear here");
  const [attendanceMessage, setAttendanceMessage] = useState("");
  const [notRecognized, setNotRecognized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [alreadyRecorded, setAlreadyRecorded] = useState(false);
  const [liveness, setLiveness] = useState(null); // current liveness step while checking
  const toast = useToast();
  const videoRef = useRef(null);
  const canvasRef = useRef(null);

  // Never show another student's details when there is no confirmed match.
  const showNotRecognized = (title, message) => {
    setNotRecognized(true);
    setAlreadyRecorded(false);
    toast.error(title, message);
    setRecognizedName(title);
    setRecognizedStudentName(title);
    setAttendanceMessage(message);
  };

  const camera = useWebcam(videoRef);
  const { timetable } = useTimetable();
  const todaysClasses = timetable?.week.find((d) => d.day === timetable.today)?.classes ?? [];
  const currentClass = timetable?.current?.subject ? timetable.current : null;

  // ── Liveness check → face recognition → attendance ──
  const livenessCancelled = useRef(false);
  useEffect(() => {
    livenessCancelled.current = false; // reset on (re)mount — React StrictMode mounts twice in development
    return () => { livenessCancelled.current = true; };
  }, []);

  // Small frame from the live video for the server-side liveness check.
  const captureFrame = () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const w = 480;
    const h = Math.round((video.videoHeight / video.videoWidth) * w) || 360;
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d").drawImage(video, 0, 0, w, h);
    return canvas.toDataURL("image/jpeg", 0.8);
  };

  const runLiveness = async () => {
    const { data: session } = await axios.post(`${FACE_API}/liveness/start`);
    setLiveness({ step: session.steps[0], stepIndex: 0, total: session.steps.length, instruction: session.instruction, hint: null });
    const deadline = Date.now() + (session.timeout + 5) * 1000;
    while (!livenessCancelled.current && Date.now() < deadline) {
      const started = Date.now();
      const { data: r } = await axios.post(`${FACE_API}/liveness/frame`, { session_id: session.session_id, image: captureFrame() });
      if (r.status === "passed") return { passed: true, sessionId: session.session_id };
      if (r.status === "failed") return { passed: false, reason: r.reason };
      if (r.status === "active") {
        setLiveness({ step: r.step, stepIndex: r.step_index, total: r.total_steps, instruction: r.instruction, hint: r.hint });
      }
      await new Promise((res) => setTimeout(res, Math.max(0, 120 - (Date.now() - started))));
    }
    return { passed: false, reason: "Time ran out. Please try again and follow the instructions." };
  };

  const handleRecognize = async () => {
    if (camera.status !== "live") {
      setAttendanceMessage(camera.error || "Camera is not running yet.");
      return;
    }

    setBusy(true);
    setNotRecognized(false);
    setAlreadyRecorded(false);
    setRecognizedName("Student ID will appear here");
    setRecognizedStudentName("Name will appear here");
    setAttendanceMessage("Liveness check in progress — follow the instructions on the camera.");
    try {
      // 1. Prove a real, live person is in front of the camera.
      const live = await runLiveness();
      setLiveness(null);
      if (livenessCancelled.current) return;
      if (!live.passed) {
        showNotRecognized("Liveness Verification Failed", `${LIVENESS_FAILED} ${live.reason || ""}`.trim());
        setRecognizedName("Not verified");
        setRecognizedStudentName("Not verified");
        return;
      }

      // 2. Recognize the face from the server's own verified frame.
      setAttendanceMessage("Liveness verified ✓ Recognizing…");
      const response = await axios.post(`${FACE_API}/recognize`, { session_id: live.sessionId });
      const { status, usn, message, attendance_token: livenessToken } = response.data;

      if (status === "no_face") {
        showNotRecognized("No face detected", message);
        return;
      }
      if (status === "ambiguous") {
        showNotRecognized("Duplicate enrollment", message);
        return;
      }
      if (status !== "recognized" || !usn) {
        showNotRecognized("Face not recognized", message || "Face not recognized. This student is not enrolled.");
        return;
      }

      // Confirm against the current student list (not a copy loaded when the page opened).
      const matchedStudent = await axios
        .get(`${API_URL}/api/students/lookup/${encodeURIComponent(usn)}`)
        .then((r) => r.data)
        .catch((err) => { if (err.response?.status === 404) return null; throw err; });
      if (!matchedStudent) {
        showNotRecognized("Student not enrolled", "Student not enrolled. Please contact the admin to enroll.");
        return;
      }

      setNotRecognized(false);
      setRecognizedName(usn);
      setRecognizedStudentName(matchedStudent.name);

      // 3. Record attendance. The server checks the signed liveness proof, the timetable,
      //    course enrollment and duplicates.
      try {
        const res = await axios.post(`${API_URL}/api/periodwise-attendance`, { usn, livenessToken });
        setAlreadyRecorded(false);
        toast.success("Attendance recorded", res.data.message);
        setAttendanceMessage(res.data.message);
      } catch (err) {
        const msg = err.response?.data?.message || "Could not reach the server. Please try again.";
        if (err.response?.data?.code === "ALREADY_RECORDED") {
          setAlreadyRecorded(true);
          toast.warning("Attendance Already Recorded", msg);
          setAttendanceMessage("Attendance Already Recorded");
        } else {
          setAlreadyRecorded(false);
          toast.error("Attendance not recorded", msg);
          setAttendanceMessage(msg);
        }
      }
    } catch (err) {
      console.error(err);
      setLiveness(null);
      const msg = err.response?.data?.reason || err.response?.data?.message;
      showNotRecognized(
        err.response?.status === 403 || err.response?.data?.status === "failed" ? "Liveness Verification Failed" : "Recognition failed",
        msg || "Could not reach the face recognition service. Please try again."
      );
    } finally {
      setBusy(false);
    }
  };

  const resultColor = notRecognized ? "text-red-400" : "text-emerald-400";

  return (
    <div className="min-h-screen w-full bg-[radial-gradient(125%_125%_at_50%_10%,#020617_40%,#4338ca_100%)] text-white">
      <div className="mx-auto flex min-h-screen max-w-7xl flex-col px-4 py-8 sm:px-6 lg:px-8">
        {/* Heading */}
        <header className="text-center">
          <p className="text-xs font-semibold uppercase tracking-[0.25em] text-indigo-300 sm:text-sm">
            Daffodil International University
          </p>
          <h1 className="mt-3 text-3xl font-extrabold tracking-tight drop-shadow-md sm:text-4xl lg:text-5xl">
            Welcome to the Smart Attendance System
          </h1>
          <p className="mx-auto mt-3 max-w-2xl text-sm text-slate-300 sm:text-base">
            Look straight at the camera, then press <span className="font-semibold text-white">Record Your Attendance</span>.
          </p>
        </header>

        <main className="mt-8 grid flex-1 items-center gap-8 lg:grid-cols-2">
          {/* Camera */}
          <div className="relative w-full aspect-video overflow-hidden rounded-2xl border-2 border-[#E8E4FF] bg-black shadow-2xl">
            <video ref={videoRef} autoPlay muted playsInline className="h-full w-full object-cover -scale-x-100" />
            {liveness && <LivenessOverlay {...liveness} />}
            <CameraOverlay {...camera} devices={liveness ? [] : camera.devices} />
            <canvas ref={canvasRef} width="640" height="480" className="hidden"></canvas>
          </div>

          {/* Status & result */}
          <section className="rounded-2xl bg-white/5 p-6 text-center ring-1 ring-white/10 backdrop-blur-sm sm:p-8">
            {timetable && (
              <div className="text-slate-300">
                <div className="text-lg sm:text-xl">
                  {currentClass ? (
                    <>Current class: <span className="font-bold text-emerald-400">{currentClass.subject}</span> ({formatSlot(currentClass)})</>
                  ) : (
                    <span className="text-yellow-300">No class is running right now</span>
                  )}
                </div>
                <div className="mt-1 text-sm sm:text-base">
                  {timetable.today}:{" "}
                  {todaysClasses.length
                    ? todaysClasses.map((c) => `${c.subject} ${formatSlot(c)}`).join(" · ")
                    : "no classes today"}
                </div>
              </div>
            )}

            <dl className="mt-6 space-y-3 text-lg sm:text-xl">
              <div>
                <dt className="inline text-slate-300">Recognized Student ID: </dt>
                <dd className={`inline font-bold ${resultColor}`}>{recognizedName}</dd>
              </div>
              <div>
                <dt className="inline text-slate-300">Recognized Student Name: </dt>
                <dd className={`inline font-bold ${resultColor}`}>{recognizedStudentName}</dd>
              </div>
            </dl>

            {attendanceMessage && (
              <div role="status" className={`mt-5 text-base font-medium sm:text-lg ${notRecognized ? "text-red-400" : alreadyRecorded ? "font-semibold text-amber-300" : "text-yellow-300"}`}>
                {attendanceMessage}
              </div>
            )}

            <button
              onClick={handleRecognize}
              disabled={busy}
              className="mt-8 inline-flex h-12 w-full items-center justify-center rounded-xl border border-gray-800 bg-gradient-to-r from-gray-100 via-[#c7d2fe] to-[#8678f9] bg-[length:200%_200%] bg-[0%_0%] px-8 font-semibold text-gray-950 transition-all duration-500 hover:bg-[100%_200%] focus:outline-none focus:ring-2 focus:ring-indigo-300 disabled:opacity-60 sm:w-auto"
            >
              {liveness ? "Verifying…" : busy ? "Recognizing…" : "Record Your Attendance"}
            </button>
          </section>
        </main>
      </div>
    </div>
  );
};

export default Front;
