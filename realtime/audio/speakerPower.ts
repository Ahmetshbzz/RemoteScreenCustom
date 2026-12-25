// Yalnızca hoparlörün oynatma bağlamını yöneten sessizlik protokolü.
// Mikrofonun ayrı AudioContext'ine dokunmaz.
export function speakerPower(context: AudioContext, port: {postMessage:(data:unknown,transfer?:Transferable[])=>void}, current: () => boolean) {
  let quiet = false, token = 0, pending: Promise<void> | null = null, suspending: Promise<void> | null = null, retryAt = 0;
  let hasRun = context.state === "running";
  function resume(event: Event | null = null, force = false) {
    if (!current() || suspending) return;
    if (context.state === "running") { hasRun = true; return; }
    // İlk Safari dokunuşu sessizlik sırasında da izin kilidini açabilmeli.
    // Daha önce çalmış bir bağlamı sessizken gereksiz uyandırma.
    if (quiet && !(event && !hasRun)) return;
    if (!event && (pending || (!force && performance.now() < retryAt))) return;
    retryAt = performance.now() + 1500;
    let request;
    try { request = context.resume(); } catch { return; }
    pending = request;
    const finish = () => {
      if (context.state === "running") hasRun = true;
      if (pending === request) pending = null;
    };
    request.then(finish, finish);
  }
  function silence() {
    if (!current() || quiet) return;
    quiet = true;
    // İş parçacığı tamponun tamamını oynatmadan bağlamı askıya alma.
    port.postMessage({ quiet: ++token });
  }
  function packet(data: ArrayBuffer) {
    if (!current()) return;
    const waking = quiet;
    if (waking) {
      quiet = false;
      port.postMessage({ wake: ++token });
    }
    port.postMessage(data, [data]);
    resume(null, waking);
  }
  function drained(message: {drained?: number} | null | undefined) {
    if (!current() || !quiet || message?.drained !== token ||
        suspending || context.state !== "running" || !context.suspend) return;
    let request;
    try { request = context.suspend(); } catch { return; }
    suspending = request;
    const finish = () => {
      if (suspending !== request) return;
      suspending = null;
      // İlk ses paketi suspend() sürerken gelmiş olabilir.
      if (current() && !quiet) resume(null, true);
    };
    request.then(finish, finish);
  }
  return { resume, silence, packet, drained };
}
