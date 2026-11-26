import { useCallback, useEffect, useRef, useState } from "react";

const STORAGE_KEY = "preferredCameraId";

// Virtual cameras (phone bridges, streaming tools) are often the system default but send
// black frames when their source app isn't running, so real webcams are tried first.
const VIRTUAL_CAMERA = /droidcam|obs|virtual|snap camera|manycam|xsplit|iriun|epoccam|ivcam|nvidia broadcast|camo|vcam/i;

const describeError = (err) => {
  switch (err?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Camera permission was denied. Click the camera icon in the address bar, allow access, then press Retry.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No camera was found. Connect a webcam and press Retry.";
    case "NotReadableError":
    case "AbortError":
      return "The camera is in use by another app or tab (Zoom, Teams, Camera app, another browser tab). Close it and press Retry.";
    default:
      return `Could not start the camera${err?.message ? `: ${err.message}` : "."}`;
  }
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Returns true if the video shows any non-black pixel within `timeoutMs` (cameras can take a few frames to warm up).
const hasPicture = async (video, isCancelled, timeoutMs = 2500) => {
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 24;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !isCancelled()) {
    if (video.readyState >= 2 && video.videoWidth) {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 0; i < px.length; i += 4) {
        if (px[i] + px[i + 1] + px[i + 2] > 48) return true;
      }
    }
    await wait(150);
  }
  return false;
};

const stopStream = (stream) => stream?.getTracks().forEach((t) => t.stop());

/**
 * Starts the webcam on mount, attaches it to videoRef, and always releases it on unmount.
 * Picks a camera that actually produces a picture (skipping virtual/black cameras),
 * remembers the working one, and lets the user switch cameras.
 * Safe under React StrictMode (double mount) and navigation between camera pages.
 */
export default function useWebcam(videoRef) {
  const streamRef = useRef(null);
  const [status, setStatus] = useState("starting"); // starting | live | error
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");
  const [devices, setDevices] = useState([]);
  const [deviceId, setDeviceId] = useState("");
  const [request, setRequest] = useState({ attempt: 0, deviceId: null });

  const retry = useCallback(() => setRequest((r) => ({ attempt: r.attempt + 1, deviceId: null })), []);
  const selectDevice = useCallback((id) => {
    localStorage.setItem(STORAGE_KEY, id);
    setRequest((r) => ({ attempt: r.attempt + 1, deviceId: id }));
  }, []);

  useEffect(() => {
    let cancelled = false;
    const isCancelled = () => cancelled;
    const videoEl = videoRef.current;
    setStatus("starting");
    setError("");
    setWarning("");

    const open = async (id) => {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          ...(id ? { deviceId: { exact: id } } : {}),
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      });
      if (cancelled) {
        stopStream(stream);
        return null;
      }
      stopStream(streamRef.current);
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        try {
          await video.play();
        } catch (playErr) {
          if (playErr?.name !== "AbortError") throw playErr;
        }
      }
      return stream;
    };

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus("error");
        setError(
          window.isSecureContext
            ? "This browser does not support camera access."
            : "Camera access needs a secure page. Open the app at http://localhost:5173 (not an IP address) or over HTTPS."
        );
        return;
      }

      try {
        // Device labels are only visible after permission is granted, so make sure we have it first.
        let cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
        if (cams.length === 0) throw Object.assign(new Error("No camera found"), { name: "NotFoundError" });
        if (cams.some((d) => !d.label)) {
          const probe = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          stopStream(probe);
          if (cancelled) return;
          cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
        }
        if (cancelled) return;
        setDevices(cams.map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` })));

        // Explicit choice → only that camera. Otherwise: remembered camera, real cameras, then virtual ones.
        const saved = localStorage.getItem(STORAGE_KEY);
        const ordered = request.deviceId
          ? cams.filter((d) => d.deviceId === request.deviceId)
          : [...cams].sort((a, b) => {
              const rank = (d) => (d.deviceId === saved ? 0 : VIRTUAL_CAMERA.test(d.label) ? 2 : 1);
              return rank(a) - rank(b);
            });

        let lastErr = null;
        let blackCam = null;
        for (const cam of ordered) {
          try {
            const stream = await open(cam.deviceId);
            if (!stream) return; // cancelled
            if (await hasPicture(videoRef.current, isCancelled)) {
              if (cancelled) return;
              localStorage.setItem(STORAGE_KEY, cam.deviceId);
              setDeviceId(cam.deviceId);
              setStatus("live");
              return;
            }
            if (cancelled) return;
            blackCam ??= cam;
            if (request.deviceId) break; // user picked it explicitly: keep it, just warn
          } catch (err) {
            if (cancelled) return;
            console.warn(`Camera "${cam.label}" failed:`, err);
            lastErr = err;
          }
        }

        if (blackCam) {
          // Every working camera is black (privacy shutter, lens covered, phone app not running).
          if (streamRef.current?.getVideoTracks()[0]?.getSettings().deviceId !== blackCam.deviceId) {
            if (!(await open(blackCam.deviceId))) return;
          }
          setDeviceId(blackCam.deviceId);
          setStatus("live");
          setWarning(
            `"${blackCam.label}" is only sending a black picture. Open the privacy shutter / uncover the lens, ` +
              `start its companion app (e.g. DroidCam on your phone), or choose another camera.`
          );
          return;
        }
        throw lastErr ?? Object.assign(new Error("No camera found"), { name: "NotFoundError" });
      } catch (err) {
        console.error("Error accessing webcam:", err);
        if (!cancelled) {
          stopStream(streamRef.current);
          streamRef.current = null;
          setStatus("error");
          setError(describeError(err));
        }
      }
    };

    start();

    return () => {
      cancelled = true;
      stopStream(streamRef.current);
      streamRef.current = null;
      if (videoEl) videoEl.srcObject = null;
    };
  }, [videoRef, request]);

  return { status, error, warning, devices, deviceId, selectDevice, retry };
}
