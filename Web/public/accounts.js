(() => {
  const $ = s => document.querySelector(s);
  const form = $('#login-form'), error = $('#login-error'), password = $('#login-password');
  const base = (window.APP_CONFIG?.apiBaseUrl || '').replace(/\/$/, '');
  const uploadBase = (window.APP_CONFIG?.uploadBaseUrl || base).replace(/\/$/, '');
  const publicDemoOnly = window.APP_CONFIG?.publicDemoOnly === true;
  let session = null, busy = false, mode = 'login';
  const params = new URLSearchParams(location.hash.slice(1));
  const refreshToken = params.get('refresh_token');
  const recovery = params.get('type') === 'recovery';
  if (refreshToken || params.has('access_token') || params.has('error')) history.replaceState(null, '', location.pathname + location.search);

  async function warm() {
    if (!uploadBase) return;
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 90000);
    try {await fetch(`${uploadBase}/healthz`, {credentials:'omit',cache:'no-store',signal:controller.signal});}
    catch {throw new Error('No pudimos conectar con el servicio de acceso. Intenta nuevamente.');}
    finally {clearTimeout(timer);}
  }
  async function request(path, {body, method = 'POST'} = {}) {
    if (publicDemoOnly || !base) throw new Error('El acceso de investigación no está conectado en esta demo pública. El panel se puede explorar sin iniciar sesión.');
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 90000);
    try {
      const response = await fetch(`${base}/api/v1/auth/${path}`, {
        method, credentials:'include', cache:'no-store', signal:controller.signal,
        headers:{...(body ? {'Content-Type':'application/json'} : {}), ...(session?.csrf_token ? {'X-CSRF-Token':session.csrf_token} : {})},
        ...(body ? {body:JSON.stringify(body)} : {})
      });
      const result = response.status === 204 ? null : await response.json();
      if (!response.ok) {const e = new Error(result?.detail || result?.error?.message || 'No pudimos completar la solicitud. Intenta nuevamente.'); e.status = response.status; throw e;}
      return result;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('El servicio está tardando en iniciar. Espera un momento y vuelve a intentarlo.');
      if (e instanceof TypeError || e instanceof SyntaxError) throw new Error('No pudimos conectar con el servicio de acceso. Intenta nuevamente.');
      throw e;
    } finally {clearTimeout(timer);}
  }
  const activeUser = () => mode === 'password' ? null : session?.user || null;
  const hasPermission = permission => activeUser()?.permissions?.includes(permission) === true;
  const roleLabels = {
    personal: 'Cuenta personal', admin: 'Administrador', operador: 'Operador',
    analista: 'Analista', supervisor: 'Supervisor', sin_acceso: 'Sin acceso asignado'
  };
  function setSession(value) {
    const previous = activeUser();
    session = value;
    const user = activeUser();
    render();
    if (previous?.id !== user?.id || previous?.role !== user?.role ||
        previous?.permissions?.join() !== user?.permissions?.join()) {
      window.dispatchEvent(new CustomEvent('anemia:authchange', {
        detail: {previous: previous?.id || null, user}
      }));
    }
  }
  function render() {
    const user = activeUser();
    $('#account-layout').hidden = Boolean(user);
    $('#account-signed-in').hidden = !user;
    $('#account-email').textContent = user?.email || '';
    $('#account-role').textContent = user ? roleLabels[user.role] ?? roleLabels.sin_acceso : '';
    document.querySelectorAll('[data-account-label]').forEach(el => el.textContent = publicDemoOnly ? 'Demo pública' : user ? 'Área de trabajo' : 'Iniciar sesión');
    const copy = {login:['Iniciar sesión.','Usa tu correo y contraseña.','Iniciar sesión'],signup:['Crear una cuenta.','Confirma tu correo para activar el acceso.','Crear cuenta'],recover:['Recuperar tu acceso.','Te enviaremos un enlace si el correo tiene una cuenta.','Enviar enlace'],password:['Nueva contraseña.','Elige una contraseña de 12 a 128 caracteres.','Guardar contraseña']}[mode];
    $('#account-form-title').textContent = copy[0]; $('#account-form-intro').textContent = copy[1]; form.querySelector('[type="submit"]').textContent = copy[2];
    $('#email-group').hidden = mode === 'password'; $('#login-email').required = mode !== 'password';
    $('#password-group').hidden = mode === 'recover'; password.required = mode !== 'recover';
    password.minLength = ['signup','password'].includes(mode) ? 12 : 1;
    password.maxLength = ['signup','password'].includes(mode) ? 128 : 1024;
    password.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    $('#confirm-group').hidden = !['signup','password'].includes(mode); $('#confirm-password').required = ['signup','password'].includes(mode);
    $('#account-switches').hidden = mode === 'password';
    if (publicDemoOnly || !base) {
      $('#login-form').hidden = true;
      $('#account-switches').hidden = true;
      $('#account-form-intro').textContent = 'La demo pública es de solo lectura y no requiere una cuenta.';
    }
  }
  function selectMode(value) {mode = value; error.hidden = true; $('#login-message').hidden = true; password.value = ''; $('#confirm-password').value = ''; render();}
  document.querySelectorAll('[data-auth-mode]').forEach(button => button.addEventListener('click', () => selectMode(button.dataset.authMode)));
  form.addEventListener('input', () => {error.hidden = true; $('#login-message').hidden = true;});
  form.addEventListener('submit', async event => {
    event.preventDefault(); if (busy) return; busy = true; error.hidden = true; $('#login-message').hidden = true;
    const button = form.querySelector('[type="submit"]'); button.disabled = true; button.textContent = 'Conectando…';
    try {
      await ready;
      if (['signup','password'].includes(mode) && password.value !== $('#confirm-password').value) throw new Error('Las contraseñas no coinciden.');
      const body = mode === 'password' ? {password:password.value} : {email:$('#login-email').value.trim(), ...(mode !== 'recover' ? {password:password.value} : {})};
      const result = await request(mode, {body});
      password.value = ''; $('#confirm-password').value = '';
      if (mode === 'password') {setSession(null); selectMode('login');}
      if (result?.user) {mode = 'login'; setSession(result); window.AnemiaNavigation.openWorkspace();}
      if (result?.message) {$('#login-message').textContent = result.message; $('#login-message').hidden = false;}
    } catch(e) {error.textContent = e.message; error.hidden = false;}
    finally {busy = false; button.disabled = false; render();}
  });
  $('#toggle-password').addEventListener('click', event => {const visible=password.type==='password'; password.type=visible?'text':'password';event.currentTarget.textContent=visible?'Ocultar':'Mostrar';event.currentTarget.setAttribute('aria-pressed',String(visible));});
  $('#sign-out').addEventListener('click', async event => {
    if (!session || busy) return; const button=event.currentTarget; button.disabled=true;
    $('#account-session-error').hidden=true;
    try {await request('logout'); setSession(null); selectMode('login');}
    catch(e) {$('#account-session-error').textContent=e.message; $('#account-session-error').hidden=false;}
    finally {button.disabled=false;}
  });
  const ready = (async () => {
    if (publicDemoOnly || !base) {
      setSession(null);
      $('#login-message').textContent = 'No se conecta Supabase ni se guardan cuentas en la demo pública.';
      $('#login-message').hidden = false;
      return;
    }
    try {
      await warm();
      if (refreshToken) {if(recovery)mode='password';setSession(await request('exchange',{body:{refresh_token:refreshToken}}));window.AnemiaNavigation.showView('cuenta');}
      else setSession(await request('session',{method:'GET'}));
    } catch(e) {if(e.status!==401) {$('#login-message').textContent=e.message; $('#login-message').hidden=false;}}
  })();
  window.Account = Object.freeze({
    ready, csrf:() => session?.csrf_token || '', user:activeUser, can:hasPermission,
    sessionLost:() => {
      setSession(null);
      error.textContent='Tu sesión venció. Vuelve a iniciar sesión.';
      error.hidden=false;
    },
    ensure:async () => {
      await ready;
      try {setSession(await request('session',{method:'GET'})); return true;}
      catch(e) {
        if(e.status!==401) throw e;
        setSession(null);
        error.textContent='Inicia sesión para guardar la evaluación y generar la vista previa.';
        error.hidden=false;
        return false;
      }
    }
  });
  render();
})();
