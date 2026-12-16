(() => {
  const dialog = document.getElementById('camera-dialog');
  const live = document.getElementById('camera-live');
  const photo = document.getElementById('camera-photo');
  const clip = document.getElementById('camera-clip');
  const stage = document.getElementById('camera-stage');
  const status = document.getElementById('camera-status');
  const clock = document.getElementById('camera-time');
  const start = document.getElementById('camera-start');
  const take = document.getElementById('camera-take');
  const retry = document.getElementById('camera-retry');
  const accept = document.getElementById('camera-accept');
  const instructions = {
    nails: 'Apoya la mano sobre un fondo liso. Deja las uñas naturales visibles y centra la uña del dedo medio con los dedos hacia arriba.',
    palm: 'Mantén la palma completa de frente, con los dedos arriba y la muñeca abajo. Coloca el centro de la palma en el área marcada y mantén la posición.',
    fingertip: 'Cubre suavemente la lente trasera con la yema y conserva la posición durante toda la grabación. Pide apoyo si necesitas accionar el botón mientras cubres la lente.'
  };
  const videoSeconds = {palm: 6, fingertip: 10};
  const videoTypes = [
    'video/mp4;codecs=avc1.42001f', 'video/mp4', 'video/webm;codecs=vp8', 'video/webm'
  ];
  let session = null;

  function showStatus(message, error = false) {
    status.textContent = message;
    status.classList.toggle('error', error);
  }

  function showPhase(phase) {
    start.hidden = phase !== 'idle';
    take.hidden = phase !== 'live';
    retry.hidden = phase !== 'preview' && phase !== 'error';
    accept.hidden = phase !== 'preview';
    stage.hidden = !['live', 'working', 'recording', 'preview'].includes(phase);
    live.hidden = phase === 'preview';
    photo.hidden = phase !== 'preview' || session.key !== 'nails';
    clip.hidden = phase !== 'preview' || session.key === 'nails';
    clock.hidden = phase !== 'recording';
    stage.dataset.phase = phase;
  }

  function stopStream(run) {
    run.stream?.getTracks().forEach(track => track.stop());
    run.stream = null;
    live.srcObject = null;
  }

  function discardTemporary(run) {
    run.operation++;
    clearTimeout(run.feedTimer);
    clearInterval(run.timer);
    if (run.recorder?.state === 'recording') run.recorder.stop();
    run.recorder = null;
    stopStream(run);
    if (run.previewUrl) URL.revokeObjectURL(run.previewUrl);
    run.previewUrl = null;
    run.file = null;
    photo.removeAttribute('src');
    clip.removeAttribute('src');
    clip.load();
  }

  function close() {
    if (!session) return;
    const run = session;
    session = null;
    discardTemporary(run);
    dialog.close();
  }

  function fail(run, message) {
    if (session !== run) return;
    discardTemporary(run);
    showPhase('error');
    showStatus(message, true);
    retry.focus();
  }

  function cameraError(error) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      return 'El navegador bloqueó el acceso. Habilita la cámara en los permisos del sitio o selecciona un archivo.';
    }
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') {
      return 'No se encontró una cámara disponible. Puedes seleccionar un archivo desde tu dispositivo.';
    }
    return 'No se pudo abrir la cámara. Cierra otras aplicaciones que puedan estar usándola o selecciona un archivo.';
  }

  async function openStream() {
    const run = session;
    if (!run) return;
    if (!window.isSecureContext) {
      fail(run, 'Abre Clarea con HTTPS para usar la cámara en el navegador o selecciona un archivo.');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || (run.key !== 'nails' && !window.MediaRecorder)) {
      fail(run, 'Este navegador no admite esta captura directa. Usa la cámara del teléfono y selecciona el archivo generado.');
      return;
    }
    const operation = ++run.operation;
    showPhase('requesting');
    showStatus('Esperando el permiso de la cámara…');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {facingMode: {ideal: 'environment'}, width: {ideal: 1280}, height: {ideal: 720}, frameRate: {ideal: 30}}
      });
      if (session !== run || operation !== run.operation) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      run.stream = stream;
      stream.getVideoTracks().forEach(track => track.addEventListener('ended', () => {
        if (run.stream === stream) fail(run, 'La cámara se desconectó. Vuelve a abrirla o selecciona un archivo.');
      }, {once: true}));
      live.srcObject = stream;
      showPhase('working');
      const feedTimer = setTimeout(() => fail(run, 'La cámara no entregó una imagen. Vuelve a abrirla o selecciona un archivo.'), 8000);
      run.feedTimer = feedTimer;
      await live.play();
      clearTimeout(feedTimer);
      if (session !== run || operation !== run.operation) return;
      showPhase('live');
      showStatus(run.key === 'nails' ? 'Ajusta el encuadre antes de tomar la foto.' : 'Ajusta el encuadre antes de comenzar la grabación.');
      take.focus();
    } catch (error) {
      if (session === run && operation === run.operation) fail(run, cameraError(error));
    }
  }

  function preview(run, file) {
    stopStream(run);
    run.file = file;
    run.previewUrl = URL.createObjectURL(file);
    (run.key === 'nails' ? photo : clip).src = run.previewUrl;
    showPhase('preview');
    showStatus('Revisa la captura. Puedes usarla en esta evaluación o repetirla.');
    accept.focus();
  }

  function snapshot(run) {
    if (!live.videoWidth || !live.videoHeight || live.readyState < 2) {
      showStatus('La imagen de la cámara todavía se está preparando. Intenta otra vez.', true);
      return;
    }
    const canvas = document.createElement('canvas');
    const ratio = Math.min(1, 1920 / Math.max(live.videoWidth, live.videoHeight));
    canvas.width = Math.round(live.videoWidth * ratio);
    canvas.height = Math.round(live.videoHeight * ratio);
    const context = canvas.getContext('2d');
    if (!context) return fail(run, 'No se pudo preparar la foto. Intenta otra vez o selecciona un archivo.');
    context.drawImage(live, 0, 0, canvas.width, canvas.height);
    const operation = run.operation;
    showPhase('working');
    stopStream(run);
    canvas.toBlob(blob => {
      if (session !== run || operation !== run.operation) return;
      if (!blob) return fail(run, 'No se pudo guardar la foto. Tómala de nuevo o selecciona un archivo.');
      preview(run, new File([blob], 'unas-camara.jpg', {type: 'image/jpeg'}));
    }, 'image/jpeg', 0.94);
  }

  function createRecorder(stream) {
    for (const mimeType of videoTypes) {
      if (!MediaRecorder.isTypeSupported?.(mimeType)) continue;
      try {
        return new MediaRecorder(stream, {mimeType, videoBitsPerSecond: 2_000_000});
      } catch {
        // Some devices advertise formats they cannot encode on the current track.
      }
    }
    return new MediaRecorder(stream);
  }

  function record(run) {
    const operation = run.operation;
    try {
      const recorder = createRecorder(run.stream);
      const framesPerSecond = run.stream.getVideoTracks()[0]?.getSettings().frameRate || 30;
      run.recorder = recorder;
      const parts = [];
      let elapsed = 0;
      recorder.addEventListener('dataavailable', event => {
        if (event.data.size) parts.push(event.data);
      });
      recorder.addEventListener('error', () => {
        if (operation === run.operation) fail(run, 'Se interrumpió la grabación. Intenta otra vez o selecciona un archivo.');
      }, {once: true});
      recorder.addEventListener('stop', async () => {
        if (session !== run || operation !== run.operation) return;
        run.recorder = null;
        clearInterval(run.timer);
        stopStream(run);
        const mime = (parts[0]?.type || recorder.mimeType).split(';')[0].toLowerCase();
        const extension = {'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov'}[mime];
        if (!parts.length || !extension || !elapsed) {
          fail(run, 'No se pudo finalizar el video en un formato compatible. Grábalo con la cámara del dispositivo y selecciónalo.');
          return;
        }
        const label = run.key === 'palm' ? 'palma' : 'yema';
        try {
          const video = new Blob(parts, {type: mime});
          const content = mime === 'video/webm' ? await window.finalizeRecordedWebM(video, elapsed, framesPerSecond) : video;
          if (session === run && operation === run.operation) preview(run, new File([content], `${label}-camara.${extension}`, {type: mime}));
        } catch {
          if (operation === run.operation) fail(run, 'El video generado no se pudo preparar. Intenta otra vez o selecciona un archivo.');
        }
      }, {once: true});
      recorder.start();
      const started = performance.now();
      const duration = videoSeconds[run.key];
      showPhase('recording');
      showStatus('Grabando sin micrófono. Mantén la posición hasta que termine.');
      clock.textContent = `0:00 / 0:${String(duration).padStart(2, '0')}`;
      run.timer = setInterval(() => {
        elapsed = performance.now() - started;
        const seconds = Math.min(duration, Math.floor(elapsed / 1000));
        clock.textContent = `0:${String(seconds).padStart(2, '0')} / 0:${String(duration).padStart(2, '0')}`;
        if (elapsed >= duration * 1000) {
          clearInterval(run.timer);
          showPhase('working');
          recorder.stop();
        }
      }, 100);
    } catch {
      fail(run, 'El navegador no pudo iniciar el video. Grábalo con la cámara del dispositivo y selecciónalo.');
    }
  }

  start.addEventListener('click', openStream);
  retry.addEventListener('click', () => {
    discardTemporary(session);
    openStream();
  });
  take.addEventListener('click', () => {
    if (session.key === 'nails') snapshot(session);
    else record(session);
  });
  accept.addEventListener('click', () => {
    const {key, file, onAccept} = session;
    close();
    onAccept(key, file);
  });
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  document.getElementById('camera-close').addEventListener('click', close);
  document.getElementById('camera-file').addEventListener('click', () => {
    const key = session.key;
    close();
    document.getElementById(`file-${key}`).click();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && session && !session.file) close();
  });
  window.addEventListener('pagehide', close);

  window.MobileCapture = Object.freeze({
    close,
    open(key, label, onAccept) {
      if (!instructions[key] || session) return;
      session = {key, onAccept, operation: 0};
      document.getElementById('camera-title').textContent = `Capturar ${label.toLowerCase()}`;
      document.getElementById('camera-guide').textContent = instructions[key];
      document.getElementById('camera-duration').textContent = videoSeconds[key]
        ? `La grabación termina automáticamente a los ${videoSeconds[key]} segundos.`
        : '';
      take.textContent = key === 'nails' ? 'Tomar foto' : 'Iniciar grabación';
      stage.dataset.modality = key;
      showStatus('');
      showPhase('idle');
      dialog.showModal();
    }
  });
})();
