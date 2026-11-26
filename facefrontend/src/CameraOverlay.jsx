const CameraOverlay = ({ status, error, warning, devices = [], deviceId, selectDevice, retry }) => {
  const picker =
    devices.length > 1 && selectDevice ? (
      <select
        aria-label="Camera"
        value={deviceId}
        onChange={(e) => selectDevice(e.target.value)}
        className="max-w-[90%] rounded-lg bg-black/70 px-3 py-1 text-sm text-white border border-white/30"
      >
        {!deviceId && <option value="">Choose a camera…</option>}
        {devices.map((d) => (
          <option key={d.id} value={d.id} className="text-black">
            {d.label}
          </option>
        ))}
      </select>
    ) : null;

  if (status === "live") {
    return (
      <>
        {warning && (
          <div className="absolute inset-x-0 top-0 bg-amber-500/90 px-4 py-2 text-center text-sm font-medium text-black">
            {warning}
          </div>
        )}
        {picker && <div className="absolute bottom-3 inset-x-0 flex justify-center">{picker}</div>}
      </>
    );
  }

  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6 text-center text-white bg-black/80">
      {status === "starting" ? (
        <p className="text-lg">Starting camera… allow access if your browser asks.</p>
      ) : (
        <>
          <p className="text-lg max-w-md">{error}</p>
          <button
            type="button"
            onClick={retry}
            className="rounded-xl bg-blue-600 px-6 py-2 font-semibold hover:bg-blue-500"
          >
            Retry
          </button>
          {picker}
        </>
      )}
    </div>
  );
};

export default CameraOverlay;
