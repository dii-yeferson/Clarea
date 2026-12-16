(() => {
  const install = document.getElementById('pwa-install');
  const dialog = document.getElementById('pwa-dialog');
  const connection = document.getElementById('connection-note');
  const standalone = matchMedia('(display-mode: standalone)');
  let installPrompt = null;
  let installed = false;

  function updateInstall() {
    install.hidden = !window.isSecureContext || standalone.matches || navigator.standalone === true || installed;
  }

  function updateConnection() {
    connection.hidden = navigator.onLine;
  }

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installPrompt = event;
    updateInstall();
  });
  window.addEventListener('appinstalled', () => {
    installed = true;
    installPrompt = null;
    updateInstall();
  });
  standalone.addEventListener?.('change', updateInstall);
  install.addEventListener('click', async () => {
    if (remote.saving) return;
    if (!installPrompt) return dialog.showModal();
    const prompt = installPrompt;
    installPrompt = null;
    try {
      await prompt.prompt();
    } catch {
      dialog.showModal();
    }
  });
  window.addEventListener('offline', updateConnection);
  window.addEventListener('online', updateConnection);
  updateInstall();
  updateConnection();

  if (window.isSecureContext && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(error => {
      console.warn('No se pudo activar la página sin conexión de Clarea.', error.name);
    });
  }
})();
