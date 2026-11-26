import { FaArrowLeft, FaArrowRight, FaUserCircle, FaShieldAlt } from "react-icons/fa";

// Instructions shown on top of the camera while the server checks for a live face.
// The preview is mirrored (selfie view), so "your left" is the left side of the screen.
const ICONS = {
  center: FaUserCircle,
  center_final: FaUserCircle,
  left: FaArrowLeft,
  right: FaArrowRight,
};

const LivenessOverlay = ({ step, stepIndex = 0, total = 4, instruction, hint }) => {
  const Icon = ICONS[step] || FaUserCircle;
  const turning = step === "left" || step === "right";

  return (
    <div className="pointer-events-none absolute inset-0 flex flex-col justify-between p-4" aria-live="polite">
      <div className="flex items-center justify-center gap-2 self-center rounded-full bg-slate-950/80 px-4 py-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-300 ring-1 ring-emerald-400/30">
        <FaShieldAlt /> Liveness check
      </div>

      <div className={`flex ${step === "left" ? "justify-start" : step === "right" ? "justify-end" : "justify-center"}`}>
        <Icon className={`text-6xl text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)] ${turning ? "animate-pulse" : "opacity-70"}`} />
      </div>

      <div className="rounded-2xl bg-slate-950/85 px-5 py-3 text-center ring-1 ring-white/10">
        <p className="text-lg font-bold text-white sm:text-xl">{instruction}</p>
        {hint && <p className="mt-1 text-sm text-amber-300">{hint}</p>}
        <div className="mt-3 flex justify-center gap-2" aria-label={`Step ${stepIndex + 1} of ${total}`}>
          {Array.from({ length: total }, (_, i) => (
            <span
              key={i}
              className={`h-2 w-8 rounded-full ${i < stepIndex ? "bg-emerald-400" : i === stepIndex ? "bg-indigo-400" : "bg-slate-600"}`}
            />
          ))}
        </div>
      </div>
    </div>
  );
};

export default LivenessOverlay;
