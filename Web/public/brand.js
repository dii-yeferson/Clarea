(() => {
  const root = document.documentElement;
  const body = document.body;
  const home = document.querySelector('[data-panel="inicio"]');
  const publicHeader = document.getElementById('public-header');
  const publicNav = publicHeader?.querySelector('.main-nav');
  const themeKey = 'clarea-theme';
  const inferenceApiUrl = (window.APP_CONFIG?.inferenceApiUrl || '').replace(/\/$/, '');
  const inferenceFiles = {nails: null, palm: null, fingertip: null};
  const inferenceSourceNotes = {nails: '', palm: '', fingertip: ''};
  const inferencePreviewUrls = {nails: '', palm: '', fingertip: ''};
  let inferenceBusy = false;
  let activeCamera = null;
  let latestInference = null;
  let modelStatus = 'checking';
  const icons = {
    panel: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    capture: '<rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="12" cy="12" r="3"/><path d="M8 5l1-2h6l1 2"/>',
    result: '<path d="M4 19V5m0 14h17M8 15l4-4 3 2 5-6"/>',
    history: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    lab: '<path d="M9 3h6m-5 0v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3M8 15h8"/>',
    export: '<path d="M12 3v12m-5-5 5 5 5-5M5 17v4h14v-4"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8 8 0 0 1-1.7 1l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.7-1l-1.7.7-1.4-2.4L7.3 15a8 8 0 0 1 0-2l-1.4-1.1 1.4-2.4 1.7.7a8 8 0 0 1 1.7-1l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.7 1l1.7-.7 1.4 2.4-1.4 1.1a8 8 0 0 1-.1 2Z"/>',
    arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/>',
    moon: '<path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5 8.5 8.5 0 1 0 20.5 14.2Z"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    close: '<path d="m18 6-12 12M6 6l12 12"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4 4"/>',
  };
  const icon = (name, size = 18) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${icons[name] || ''}</svg>`;
  const items = [
    ['panel', 'Panel'], ['capture', 'Capturas'], ['result', 'Resultados'],
    ['history', 'Historial'], ['lab', 'Laboratorio'], ['export', 'Exportar'], ['settings', 'Configuración'],
  ];
  const viewNames = ['panel', 'capture', 'result', 'history', 'lab', 'export', 'settings'];

  function setTheme(theme, persist = true) {
    const dark = theme === 'dark';
    root.dataset.theme = dark ? 'dark' : 'light';
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) themeColor.content = dark ? '#000000' : '#ffffff';
    document.querySelectorAll('[data-theme-toggle]').forEach(button => {
      button.setAttribute('aria-pressed', String(dark));
      button.setAttribute('aria-label', dark ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro');
      button.innerHTML = icon(dark ? 'sun' : 'moon', 20);
    });
    if (persist) {
      try { localStorage.setItem(themeKey, dark ? 'dark' : 'light'); } catch { /* Storage may be unavailable. */ }
    }
  }

  function makeNav(buttons, workspace = false) {
    if (!buttons) return;
    buttons.innerHTML = items.map(([key, label]) => `<button type="button" class="${workspace ? 'workspace-link' : 'nav-link'} demo-nav-item" data-demo-view="${key}" aria-label="${label}" title="${label}">${icon(key)}<span class="nav-text">${label}</span></button>`).join('');
  }

  function demoPage(view) {
    if (view === 'capture') return `
      <header class="demo-page-heading"><div><span class="demo-eyebrow">Inferencia experimental · sin cuenta</span><h1>Prueba el modelo</h1><p>Selecciona una foto de uñas y un video por cada una de las otras modalidades.</p></div><span class="demo-readonly">${icon('check', 14)} No se guarda historial</span></header>
      <form class="demo-card demo-inference-form" data-public-inference-form>
        <div class="demo-upload-grid">
          <article class="demo-upload-card" data-upload-card="nails"><span class="demo-upload-index">01</span><span class="demo-upload-title">Uñas <small>Foto o video · hasta 80 MB</small></span><span class="demo-upload-copy" data-inference-file-name="nails">Foto nítida o video breve; del video se toma un fotograma</span><div class="demo-inference-preview" data-inference-preview="nails" hidden></div><div class="demo-capture-actions"><button type="button" class="demo-upload-button" data-inference-source="upload" data-modality="nails">Subir foto o video</button><button type="button" class="demo-upload-button secondary" data-camera-open="photo" data-modality="nails">Tomar foto</button><button type="button" class="demo-upload-button secondary" data-camera-open="video" data-modality="nails">Grabar video</button></div><input class="demo-file-input" type="file" data-inference-file="nails" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime"></article>
          <article class="demo-upload-card" data-upload-card="palm"><span class="demo-upload-index">02</span><span class="demo-upload-title">Palma <small>Video · hasta 80 MB</small></span><span class="demo-upload-copy" data-inference-file-name="palm">Mano abierta y estable</span><div class="demo-inference-preview" data-inference-preview="palm" hidden></div><div class="demo-capture-actions"><button type="button" class="demo-upload-button" data-inference-source="upload" data-modality="palm">Subir video</button><button type="button" class="demo-upload-button secondary" data-camera-open="video" data-modality="palm">Grabar video</button></div><input class="demo-file-input" type="file" data-inference-file="palm" accept="video/mp4,video/webm,video/quicktime"></article>
          <article class="demo-upload-card" data-upload-card="fingertip"><span class="demo-upload-index">03</span><span class="demo-upload-title">Yema <small>Video · hasta 80 MB</small></span><span class="demo-upload-copy" data-inference-file-name="fingertip">Yema centrada y estable</span><div class="demo-inference-preview" data-inference-preview="fingertip" hidden></div><div class="demo-capture-actions"><button type="button" class="demo-upload-button" data-inference-source="upload" data-modality="fingertip">Subir video</button><button type="button" class="demo-upload-button secondary" data-camera-open="video" data-modality="fingertip">Grabar video</button></div><input class="demo-file-input" type="file" data-inference-file="fingertip" accept="video/mp4,video/webm,video/quicktime"></article>
        </div>
        <div class="demo-inference-actions"><p>Los archivos se procesan temporalmente para esta inferencia y se eliminan al terminar. El resultado solo vive en esta pestaña.</p><button type="submit" class="demo-primary-button" data-inference-submit disabled>Ejecutar análisis ${icon('arrow', 16)}</button></div>
        <p class="demo-inference-status" data-inference-status role="status" hidden></p><p class="demo-inference-error" data-inference-error role="alert" hidden></p>
      </form>
      <section class="demo-card demo-capture-guide"><h2>Cómo grabar</h2><div><p><strong>Palma:</strong> abre la mano, mantén el encuadre y graba un video estable.</p><p><strong>Yema:</strong> centra la yema y evita moverla durante la grabación.</p><p><strong>Uñas:</strong> usa luz uniforme y muestra la uña completa.</p></div></section>
      <p class="demo-footnote">Resultado de investigación del modelo existente. No es una probabilidad clínica ni un diagnóstico. No se recopilan cuentas ni se conserva historial.</p>`;
    if (view === 'result' && latestInference) return `
      <header class="demo-page-heading"><div><span class="demo-eyebrow">Modelo DINOv3 + fusión 111</span><h1>Resultado experimental</h1><p>Predicción generada ahora; permanece solo en la memoria de esta pestaña.</p></div><button class="demo-outline-button" data-demo-view="capture">Nueva prueba ${icon('arrow', 15)}</button></header>
      <section class="demo-card demo-live-result"><span class="demo-eyebrow">Señal del modelo · no clínica</span><strong class="demo-live-score" data-live-score></strong><h2 data-live-label></h2><p data-live-notice></p><div class="demo-live-meta"><span>Umbral experimental <strong data-live-threshold></strong></span><span>Versión <strong data-live-version></strong></span></div></section>
      <section class="demo-card demo-caveat"><h2>Interpretación</h2><p>Este resultado es una salida experimental del modelo de investigación. No mide hemoglobina, no confirma ni descarta anemia y no debe usarse para tomar decisiones de salud.</p></section>`;
    if (view === 'result') return `
      <header class="demo-page-heading"><div><span class="demo-eyebrow">Evidencia documentada</span><h1>Resultados</h1><p>Métricas del conjunto estudiado, presentadas con sus límites.</p></div><button class="demo-outline-button" data-view="investigacion">Ficha completa ${icon('arrow', 15)}</button></header>
      <div class="demo-metric-grid"><article><span>Validación anidada · desarrollo</span><strong>0,7541</strong><small>AUROC · resultado experimental</small></article><article><span>Test histórico congelado</span><strong>0,7724</strong><small>AUROC · no es validación externa</small></article><article><span>Modalidades combinadas</span><strong>3</strong><small>Uñas, palma y yema</small></article></div>
      <section class="demo-card demo-caveat"><span class="demo-eyebrow">Interpretación</span><h2>No mide hemoglobina ni diagnostica.</h2><p>Las cifras describen una evaluación retrospectiva. Hace falta una validación externa prospectiva con una referencia clínica independiente antes de estudiar cualquier uso asistencial.</p></section>`;
    if (view === 'history') return `
      <header class="demo-page-heading"><div><span class="demo-eyebrow">Privacidad local</span><h1>Historial</h1><p>Las pruebas no se almacenan ni se vinculan a una cuenta.</p></div><span class="demo-readonly">${icon('history', 14)} Sin persistencia</span></header>
      <section class="demo-card demo-empty">${icon('check', 28)}<h2>No guardamos tus pruebas.</h2><p>Al salir o recargar esta pestaña, el resultado temporal desaparece. Si necesitas conservar una salida, descárgala desde Exportar en tu dispositivo.</p><button class="demo-primary-button" data-demo-view="capture">Probar el modelo ${icon('arrow', 16)}</button></section>`;
    if (view === 'lab') return `
      <header class="demo-page-heading"><div><span class="demo-eyebrow">Referencia independiente</span><h1>Laboratorio</h1><p>La referencia clínica se registra por separado del resultado experimental.</p></div></header>
      <section class="demo-card demo-empty">${icon('lab', 28)}<h2>Sin resultados de laboratorio en la demo.</h2><p>Este panel no contiene mediciones reales. Un estudio requiere protocolo aprobado, consentimiento específico y referencia clínica independiente.</p><button class="demo-text-button" data-view="privacidad">Revisar privacidad ${icon('arrow', 15)}</button></section>`;
    if (view === 'export') return `
      <header class="demo-page-heading"><div><span class="demo-eyebrow">Descarga en tu dispositivo</span><h1>Exportar resultado</h1><p>El JSON contiene solo la última respuesta experimental, sin capturas ni datos personales.</p></div></header>
      <section class="demo-card demo-export-card"><div class="demo-export-icon">${icon('export', 22)}</div><div><h2>Resultado actual</h2><p>${latestInference ? 'Descarga la salida que sigue en memoria en esta pestaña.' : 'Primero ejecuta una prueba del modelo.'}</p></div><button type="button" class="demo-primary-button" data-demo-export ${latestInference ? '' : 'disabled'}>Descargar JSON ${icon('arrow', 16)}</button></section>`;
    if (view === 'settings') return `
      <header class="demo-page-heading"><div><span class="demo-eyebrow">Preferencias</span><h1>Configuración</h1><p>Ajusta la apariencia de esta demo local.</p></div></header>
      <section class="demo-card demo-setting-row"><div><h2>Apariencia</h2><p>La preferencia se guarda solo en este navegador.</p></div><button type="button" class="demo-outline-button" data-theme-toggle>${icon('moon', 16)} Cambiar tema</button></section>
      <section class="demo-card demo-setting-row"><div><h2>Modo de datos</h2><p>Modelo real conectado cuando la API está configurada. Sin cuentas ni persistencia de capturas o resultados.</p></div><span class="demo-readonly">${icon('check', 14)} Solo temporal</span></section>`;
    return `
      <div class="demo-toolbar"><div><span class="demo-eyebrow">Área de investigación · Perú</span><h1>Panel</h1></div><div class="demo-toolbar-actions"><span class="demo-period">Prototipo experimental</span><button type="button" class="demo-primary-button" data-demo-view="capture">Iniciar análisis ${icon('arrow', 16)}</button></div></div>
      <div class="demo-dashboard-grid">
        <section class="demo-hero-card"><img src="/assets/captura-portada.webp" alt="Captura ilustrativa de una mano" class="demo-hero-image"><div class="demo-hero-overlay"></div><div class="demo-hero-copy"><span class="demo-badge">PROTOTIPO DE INVESTIGACIÓN</span><h2>Señales visuales.<br><em>Con límites claros.</em></h2><p>Explora cómo se organiza un flujo multimodal de captura, revisión e inferencia experimental.</p><button class="demo-light-button" data-demo-view="capture">Ver modalidades ${icon('arrow', 16)}</button></div></section>
        <div class="demo-stat-grid"><article class="demo-stat-card"><span>Registros de origen</span><strong>909</strong><small>Conjunto estudiado</small><div class="demo-stat-mark">${icon('history', 20)}</div></article><article class="demo-stat-card"><span>Participantes elegibles</span><strong>831</strong><small>Tras filtros documentados</small><div class="demo-stat-mark">${icon('result', 20)}</div></article><article class="demo-stat-card"><span>Tres modalidades</span><strong>701</strong><small>Uñas, palma y yema</small><div class="demo-stat-mark">${icon('capture', 20)}</div></article><article class="demo-stat-card"><span>AUROC · desarrollo</span><strong>0,7541</strong><small>Experimental · no clínica</small><div class="demo-stat-mark">${icon('lab', 20)}</div></article></div>
        <section class="demo-card demo-guide-card"><div class="demo-section-head"><div><span class="demo-eyebrow">Flujo de trabajo</span><h2>Guía de captura</h2></div><button class="demo-text-button" data-demo-view="capture">Ver todo ${icon('arrow', 15)}</button></div><div class="demo-guide-grid">${[
          ['01', 'Uñas', 'Fotografía clara', 'guia-unas.png'], ['02', 'Palma', 'Video estable', 'guia-palma.png'], ['03', 'Yema', 'Encuadre completo', 'guia-yema.png'],
        ].map(([n, title, copy, image]) => `<button class="demo-guide-item" data-demo-view="capture"><img src="/assets/${image}" alt=""><span class="demo-guide-number">${n}</span><span class="demo-guide-text"><strong>${title}</strong><small>${copy}</small></span>${icon('arrow', 15)}</button>`).join('')}</div><div class="demo-process-strip"><span><b>1</b> Captura</span>${icon('arrow', 15)}<span><b>2</b> Modelo</span>${icon('arrow', 15)}<span><b>3</b> Resultado temporal</span></div></section>
        <section class="demo-card demo-evidence-card"><div class="demo-section-head"><div><span class="demo-eyebrow">Modelo experimental</span><h2>Evidencia, sin promesas clínicas.</h2></div>${icon('lab', 21)}</div><div class="demo-evidence-value"><strong>0,7541</strong><span>AUROC media · validación anidada de desarrollo</span></div><div class="demo-evidence-line"><span></span></div><p>El test histórico reportó 0,7724. Ninguna cifra representa validación clínica externa o precisión diagnóstica.</p><button class="demo-text-button" data-demo-view="result">Leer resultados y límites ${icon('arrow', 15)}</button></section>
        <aside class="demo-status-card"><div class="demo-status-icon">${icon('check', 18)}</div><div><strong>Motor de análisis</strong><span data-model-status>${modelStatus==='checking'?'Comprobando conexión…':modelStatus==='ready'?'Modelo disponible · sin historial':'Configura la API de inferencia para activar el modelo'}</span></div><span class="demo-status-pill">${inferenceApiUrl?'API':'Local'}</span></aside>
      </div>
      <p class="demo-footnote">Las capturas se procesan temporalmente en la API y se eliminan al terminar. El modelo no mide hemoglobina ni diagnostica anemia.</p>`;
  }

  if (publicNav) makeNav(publicNav);
  if (publicHeader && !publicHeader.querySelector('.demo-account-chip')) {
    const account = publicHeader.querySelector('.header-cta');
    account?.remove();
    publicHeader.querySelector('.menu-toggle')?.remove();
    const install = document.createElement('div');
    install.className = 'demo-side-note';
    install.innerHTML = `<span class="demo-live-dot"></span><span>Prueba del modelo<small data-side-model-status>Comprobando API…</small></span>`;
    publicHeader.append(install);
  }
  body.classList.add('demo-shell');

  const menuToggle = document.createElement('button');
  menuToggle.type = 'button';
  menuToggle.className = 'demo-menu-toggle';
  menuToggle.setAttribute('aria-label', 'Abrir menú');
  menuToggle.setAttribute('aria-expanded', 'false');
  menuToggle.innerHTML = icon('menu', 20);
  body.append(menuToggle);
  const menuBackdrop = document.createElement('button');
  menuBackdrop.type = 'button';
  menuBackdrop.className = 'demo-menu-backdrop';
  menuBackdrop.setAttribute('aria-label', 'Cerrar menú');
  body.append(menuBackdrop);

  function setMenuOpen(open) {
    body.classList.toggle('demo-menu-open', open);
    menuToggle.setAttribute('aria-expanded', String(open));
    menuToggle.setAttribute('aria-label', open ? 'Cerrar menú' : 'Abrir menú');
    menuToggle.innerHTML = icon(open ? 'close' : 'menu', 20);
  }
  menuToggle.addEventListener('click', () => setMenuOpen(!body.classList.contains('demo-menu-open')));
  menuBackdrop.addEventListener('click', () => setMenuOpen(false));
  document.addEventListener('keydown', event => { if (event.key === 'Escape') setMenuOpen(false); });
  publicNav?.addEventListener('click', event => {
    if (event.target.closest('[data-demo-view]')) setMenuOpen(false);
  });

  let theme = 'light';
  try { theme = localStorage.getItem(themeKey) || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); } catch { /* Use the default theme. */ }
  setTheme(theme, false);

  if (home) {
    home.classList.add('demo-home');
    home.innerHTML = '<div class="demo-content" id="demo-content" aria-live="polite"></div>';
  }

  function showDemo(view) {
    if (!home) return;
    if (view !== 'capture') cancelCamera();
    home.hidden = false;
    for (const panel of document.querySelectorAll('[data-panel]')) if (panel !== home) panel.hidden = true;
    const content = document.getElementById('demo-content');
    content.innerHTML = demoPage(view);
    content.dataset.currentDemoView = view;
    if (view === 'capture') renderCaptureState();
    if (view === 'result' && latestInference) renderLiveResult();
    document.querySelectorAll('[data-demo-view]').forEach(button => {
      const active = button.dataset.demoView === view;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-current', active ? 'page' : 'false');
    });
    if (publicNav) publicNav.querySelectorAll('[data-demo-view]').forEach(button => {
      const active = button.dataset.demoView === view;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-current', active ? 'page' : 'false');
    });
  }

  function renderCaptureState() {
    const button = document.querySelector('[data-inference-submit]');
    if (!button) return;
    for (const [key, file] of Object.entries(inferenceFiles)) {
      const label = document.querySelector(`[data-inference-file-name="${key}"]`);
      if (label) label.textContent = file ? `${inferenceSourceNotes[key] || file.name} · ${(file.size / 1048576).toFixed(1)} MB` : ({nails:'Foto nítida o video breve; del video se toma un fotograma',palm:'Mano abierta y estable',fingertip:'Yema centrada y estable'}[key]);
      const preview = document.querySelector(`[data-inference-preview="${key}"]`);
      if (preview) {
        if (inferencePreviewUrls[key]) URL.revokeObjectURL(inferencePreviewUrls[key]);
        preview.replaceChildren();
        preview.hidden = !file;
        inferencePreviewUrls[key] = file ? URL.createObjectURL(file) : '';
        if (file) {
          const media = document.createElement(key === 'nails' ? 'img' : 'video');
          media.src = inferencePreviewUrls[key]; media.alt = key === 'nails' ? 'Vista previa del fotograma de uñas' : '';
          if (key !== 'nails') { media.controls = true; media.muted = true; media.playsInline = true; media.preload = 'metadata'; }
          preview.append(media);
        }
      }
    }
    button.disabled = inferenceBusy || !inferenceApiUrl || Object.values(inferenceFiles).some(file => !file);
    const error = document.querySelector('[data-inference-error]');
    if (error && !inferenceApiUrl) {
      error.hidden = false;
      error.textContent = 'El modelo está en el proyecto, pero falta configurar la URL de su API para esta vista.';
    }
  }

  function releaseCamera(session) {
    session?.stream?.getTracks().forEach(track => track.stop());
    session?.stage?.remove();
    if (activeCamera === session) activeCamera = null;
  }

  function cancelCamera() {
    if (!activeCamera) return;
    const session = activeCamera;
    activeCamera = null;
    session.discard = true;
    if (session.recorder?.state === 'recording') { session.recorder.stop(); session.stream?.getTracks().forEach(track=>track.stop()); }
    else releaseCamera(session);
  }

  function setCapturedFile(key, file, note = '') {
    inferenceFiles[key] = file;
    inferenceSourceNotes[key] = note;
    const error = document.querySelector('[data-inference-error]');
    if (error) error.hidden = true;
    renderCaptureState();
  }

  function canvasPhoto(video, filename = 'clarea-unas.jpg') {
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(new File([blob], filename, {type:'image/jpeg'})) : reject(new Error('No se pudo crear la foto.')), 'image/jpeg', .92));
  }

  async function videoToNailFrame(file) {
    const url = URL.createObjectURL(file), video = document.createElement('video');
    video.preload = 'auto'; video.muted = true; video.playsInline = true; video.src = url;
    try {
      await new Promise((resolve,reject) => { video.onloadedmetadata=resolve; video.onerror=()=>reject(new Error('No se pudo leer el video de uñas.')); });
      if (Number.isFinite(video.duration) && video.duration > 1) {
        video.currentTime = Math.min(video.duration - .1, video.duration / 2);
        await new Promise((resolve,reject) => { video.onseeked=resolve; video.onerror=()=>reject(new Error('No se pudo extraer el fotograma del video.')); });
      }
      return await canvasPhoto(video, 'clarea-unas-fotograma.jpg');
    } finally { video.pause(); video.removeAttribute('src'); URL.revokeObjectURL(url); }
  }

  async function openCamera(key, mode) {
    cancelCamera();
    const error = document.querySelector('[data-inference-error]');
    if (!navigator.mediaDevices?.getUserMedia) {
      if (error) { error.hidden=false; error.textContent='Este navegador no permite abrir la cámara aquí. Sube un archivo o abre la demo por HTTPS.'; }
      return;
    }
    const card = document.querySelector(`[data-upload-card="${key}"]`);
    const stage = document.createElement('div'); stage.className='demo-camera-stage';
    stage.innerHTML = `<video autoplay muted playsinline aria-label="Vista previa de cámara"></video><div class="demo-camera-actions"><button type="button" class="demo-primary-button" data-camera-capture>${mode==='photo'?'Tomar foto':'Empezar a grabar'}</button><button type="button" class="demo-outline-button" data-camera-cancel>Cancelar</button></div><p class="demo-camera-status" role="status">Solicitando acceso a la cámara…</p>`;
    card.append(stage);
    const session = {key,mode,stream:null,stage,video:null,recorder:null,chunks:[],discard:false}; activeCamera=session;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}},audio:false});
      if (session.discard) { stream.getTracks().forEach(track=>track.stop()); return; }
      session.stream=stream;
      const video = stage.querySelector('video'); session.video=video; video.srcObject=stream; await video.play();
      const status=stage.querySelector('.demo-camera-status'), button=stage.querySelector('[data-camera-capture]');
      stage.querySelector('[data-camera-cancel]').addEventListener('click', cancelCamera);
      if (mode === 'photo') {
        status.textContent='Encuadra la uña completa y mantén la cámara quieta.';
        button.addEventListener('click', async () => {
          button.disabled=true;
          try { const file=await canvasPhoto(video); setCapturedFile(key,file,'Foto capturada'); releaseCamera(session); }
          catch(problem) { status.textContent=problem.message; button.disabled=false; }
        });
        return;
      }
      const supported=window.MediaRecorder?['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm','video/mp4'].find(type=>MediaRecorder.isTypeSupported(type)):null;
      if (!supported) throw new Error('Este navegador no permite grabar video. Usa «Subir video».');
      session.recorder=new MediaRecorder(stream,{mimeType:supported});
      session.recorder.ondataavailable=event=>{if(event.data.size)session.chunks.push(event.data);};
      session.recorder.onstop=async()=>{
        if(session.discard){releaseCamera(session);return;}
        try {
          const blob=new Blob(session.chunks,{type:session.recorder.mimeType||supported});
          const extension=blob.type.includes('mp4')?'mp4':'webm';
          const videoFile=new File([blob],`clarea-${key}-${Date.now()}.${extension}`,{type:blob.type});
          if(key==='nails') setCapturedFile(key,await videoToNailFrame(videoFile),'Fotograma extraído del video grabado');
          else setCapturedFile(key,videoFile,'Video grabado');
        } catch(problem) { if(error){error.hidden=false;error.textContent=problem.message||'No se pudo preparar la grabación.';} }
        finally {releaseCamera(session);}
      };
      status.textContent=key==='nails'?'Graba unos segundos con la uña completa; se usará un fotograma central.':'Mantén la modalidad centrada y estable durante la grabación.';
      button.addEventListener('click',()=>{
        if(session.recorder.state==='recording'){button.disabled=true;button.textContent='Preparando video…';session.recorder.stop();return;}
        session.chunks=[];session.recorder.start();button.textContent='Detener y usar video';status.textContent='Grabando…';
      });
    } catch(problem) {
      if (activeCamera?.stage===stage) releaseCamera(activeCamera); else releaseCamera({stream,stage});
      if(error){error.hidden=false;error.textContent=problem.name==='NotAllowedError'?'Permite el acceso a la cámara para grabar. También puedes subir un archivo.':problem.message||'No se pudo abrir la cámara.';}
    }
  }

  function renderLiveResult() {
    if (!latestInference) return;
    const score = document.querySelector('[data-live-score]');
    if (!score) return;
    score.textContent = Number(latestInference.score).toFixed(4);
    document.querySelector('[data-live-label]').textContent = latestInference.label;
    document.querySelector('[data-live-notice]').textContent = latestInference.notice;
    document.querySelector('[data-live-threshold]').textContent = Number(latestInference.threshold).toFixed(4);
    document.querySelector('[data-live-version]').textContent = latestInference.version;
  }

  async function checkModel() {
    const status = document.querySelector('[data-model-status]');
    const sideStatus = document.querySelector('[data-side-model-status]');
    if (!inferenceApiUrl) { modelStatus = 'disconnected'; if (status) status.textContent = 'Configura la API de inferencia para activar el modelo'; if (sideStatus) sideStatus.textContent = 'API no conectada'; return; }
    try {
      const response = await fetch(`${inferenceApiUrl}/api/v1/model`, {cache:'no-store',credentials:'omit'});
      if (!response.ok) throw new Error('API no disponible');
      const info = await response.json();
      modelStatus = info.status === 'available' ? 'ready' : 'unavailable';
      if (status) status.textContent = modelStatus === 'ready' ? `${info.model} · ${info.version} · no guarda historial` : 'API conectada; modelo no disponible';
      if (sideStatus) sideStatus.textContent = modelStatus === 'ready' ? 'API conectada · sin historial' : 'Modelo no disponible';
    } catch {
      modelStatus = 'disconnected';
      if (status) status.textContent = 'No se pudo conectar con la API de inferencia';
      if (sideStatus) sideStatus.textContent = 'API no conectada';
    }
  }

  async function submitInference(event) {
    event.preventDefault();
    const error = document.querySelector('[data-inference-error]');
    const status = document.querySelector('[data-inference-status]');
    const button = document.querySelector('[data-inference-submit]');
    if (!inferenceApiUrl || Object.values(inferenceFiles).some(file => !file)) return;
    inferenceBusy = true; error.hidden = true; status.hidden = false; status.textContent = 'Enviando archivos temporalmente al modelo…'; renderCaptureState();
    try {
      const form = new FormData();
      for (const [key,file] of Object.entries(inferenceFiles)) form.append(key,file,file.name);
      const response = await fetch(`${inferenceApiUrl}/api/v1/public-inference`, {method:'POST',body:form,cache:'no-store',credentials:'omit'});
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error?.message || 'El modelo no pudo procesar las capturas. Revisa los archivos e inténtalo otra vez.');
      latestInference = payload;
      for (const key of Object.keys(inferenceFiles)) {
        inferenceFiles[key] = null; inferenceSourceNotes[key] = '';
        if (inferencePreviewUrls[key]) URL.revokeObjectURL(inferencePreviewUrls[key]);
        inferencePreviewUrls[key] = '';
      }
      status.hidden = true; inferenceBusy = false; showDemo('result');
    } catch (problem) {
      error.hidden = false; error.textContent = problem.message || 'No se pudo conectar con el modelo.';
      status.hidden = true;
    } finally {
      inferenceBusy = false;
      if (button?.isConnected) renderCaptureState();
    }
  }

  document.addEventListener('click', event => {
    const themeButton = event.target.closest('[data-theme-toggle]');
    if (themeButton) {
      setTheme(root.dataset.theme === 'dark' ? 'light' : 'dark');
      return;
    }
    const sourceButton = event.target.closest('[data-inference-source]');
    if (sourceButton) {
      cancelCamera();
      const input=document.querySelector(`[data-inference-file="${sourceButton.dataset.modality}"]`);
      if (input) { input.removeAttribute('capture'); input.value=''; input.click(); }
      return;
    }
    const cameraButton = event.target.closest('[data-camera-open]');
    if (cameraButton) { void openCamera(cameraButton.dataset.modality,cameraButton.dataset.cameraOpen); return; }
    const navButton = event.target.closest('[data-demo-view]');
    if (navButton) {
      event.preventDefault();
      showDemo(navButton.dataset.demoView);
      return;
    }
    if (event.target.closest('[data-demo-export]')) {
      if (!latestInference) return;
      const exportData = {model:latestInference.model,version:latestInference.version,score:latestInference.score,threshold:latestInference.threshold,label:latestInference.label,quality:latestInference.quality,notice:latestInference.notice,retention:'not_stored'};
      const url = URL.createObjectURL(new Blob([JSON.stringify(exportData,null,2)], {type: 'application/json'}));
      const link = document.createElement('a'); link.href = url; link.download = 'clarea-resultado-experimental.json'; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    if (event.target.closest('[data-demo-search]')) return;
    if (event.target.matches('[data-demo-search]')) return;
  });

  document.addEventListener('input', event => {
    if (!event.target.matches('[data-demo-search]')) return;
    const query = event.target.value.toLocaleLowerCase('es');
    document.querySelectorAll('.demo-table tbody tr').forEach(row => {
      row.hidden = !row.textContent.toLocaleLowerCase('es').includes(query);
    });
  });

  document.addEventListener('change', async event => {
    const input = event.target.closest('[data-inference-file]');
    if (!input) return;
    const key = input.dataset.inferenceFile, file = input.files?.[0] || null;
    cancelCamera(); inferenceFiles[key]=null; inferenceSourceNotes[key]='';
    const imageTypes=['image/jpeg','image/png','image/webp'];
    const videoTypes=['video/mp4','video/webm','video/quicktime'];
    const isNailVideo=key==='nails'&&file&&videoTypes.includes(file.type);
    const limit=key==='nails'&&!isNailVideo?12*1024*1024:80*1024*1024;
    const validType=file&&(key==='nails'?[...imageTypes,...videoTypes]:videoTypes).includes(file.type);
    const error=document.querySelector('[data-inference-error]'),status=document.querySelector('[data-inference-status]');
    if (file && file.size > limit) { input.value=''; error.hidden=false; error.textContent=`El archivo supera el límite de ${(limit/1048576).toFixed(0)} MB.`; }
    else if (file && !validType) { input.value=''; error.hidden=false; error.textContent=key==='nails'?'Para uñas, selecciona una foto o video compatible.':'Para esta modalidad, selecciona un video MP4, WebM o MOV.'; }
    else if (file && isNailVideo) {
      error.hidden=true; status.hidden=false; status.textContent='Extrayendo un fotograma central del video de uñas…';
      try { const frame=await videoToNailFrame(file); setCapturedFile(key,frame,`Fotograma extraído de ${file.name}`); }
      catch(problem) { error.hidden=false; error.textContent=problem.message||'No se pudo extraer un fotograma del video.'; }
      finally { status.hidden=true; status.textContent=''; }
    }
    else if (file) { setCapturedFile(key,file); }
    else { inferenceFiles[key]=null; renderCaptureState(); }
    if (file && !isNailVideo && validType) { if (error) error.hidden=true; }
    renderCaptureState();
  });
  document.addEventListener('submit', event => { if (event.target.matches('[data-public-inference-form]')) submitInference(event); });

  document.addEventListener('anemia:authchange', event => {
    const signedIn = Boolean(event.detail?.user);
    body.classList.toggle('demo-authenticated', signedIn);
    if (!signedIn) showDemo('panel');
  });

  window.addEventListener('pagehide', () => {
    cancelCamera();
    for (const url of Object.values(inferencePreviewUrls)) if (url) URL.revokeObjectURL(url);
  });

  showDemo('panel');
  checkModel();
})();
