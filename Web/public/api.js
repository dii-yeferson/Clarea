(() => {
  const base = (window.APP_CONFIG?.apiBaseUrl || '').replace(/\/$/, '');
  const fileTypes = {
    csv: 'text/csv',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  };
  async function request(path, { method = 'GET', body, format } = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 90000);
    try {
      const response = await fetch(`${base}/api/v1${path}`, {
        method, signal: controller.signal, credentials: 'include', cache: 'no-store',
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? {'X-CSRF-Token':window.Account?.csrf() || ''} : {}) },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      if(path==='/model'&&response.status===404)return {status:'unavailable'};
      if (!response.ok) {
        if(response.status===401)window.Account?.sessionLost();
        const messages = {401:'Vuelve a iniciar sesión para acceder a tus evaluaciones.',403:'No se pudo comprobar tu sesión. Actualiza la página y vuelve a intentarlo.',404:'La evaluación ya no está disponible.',409:'Revisa las tres capturas antes de continuar.',422:'Verifica que los datos ingresados cumplan los requisitos.',429:'Hay varias solicitudes en curso. Intenta de nuevo en un minuto.',503:'No pudimos conectar con el servicio de evaluaciones. Intenta nuevamente.'};
        const fallback = method === 'GET' ? 'No se pudieron consultar las evaluaciones. Intenta nuevamente.' : 'No se pudo guardar la evaluación. Intenta nuevamente.';
        const result = await response.json().catch(() => null);
        const serverMessage = result?.error?.message;
        const hasSpecificMessage = response.status === 409 || result?.error?.code === 'PERMISSION_DENIED';
        const error = new Error((hasSpecificMessage ? serverMessage : null) || messages[response.status] || fallback);
        error.code = result?.error?.code;
        throw error;
      }
      if (format) {
        const contentType = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
        if (contentType !== fileTypes[format]) {
          throw new Error(`El servicio no devolvió un archivo ${format.toUpperCase()}. Intenta nuevamente.`);
        }
        return await response.blob();
      }
      return response.status === 204 ? null : await response.json();
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('El servicio está tardando en responder. Intenta nuevamente.');
      if (error instanceof TypeError) throw new Error('No pudimos conectar. Comprueba tu conexión e intenta nuevamente.');
      throw error;
    } finally { clearTimeout(timeout); }
  }
  function uploadWithProgress(url, form, headers, report) {
    return new Promise((resolve,reject) => {
      const xhr=new XMLHttpRequest();
      xhr.open('POST',url);
      xhr.timeout=240000;
      Object.entries(headers).forEach(([key,value])=>xhr.setRequestHeader(key,value));
      let lastPercent=-1;
      report('Enviando los archivos seleccionados…');
      xhr.upload.onprogress=event=>{
        if(!event.lengthComputable || !event.total) return;
        const percent=Math.floor(100*event.loaded/event.total);
        if(percent!==lastPercent) report(`Enviando los archivos seleccionados: ${percent} %.`);
        lastPercent=percent;
      };
      xhr.upload.onload=()=>report('Archivos enviados. Esperando los recortes del servidor…');
      xhr.onload=()=>{
        if(!xhr.status) return reject(new TypeError('Network error'));
        resolve(new Response(xhr.responseText || null,{status:xhr.status}));
      };
      xhr.onerror=()=>reject(new TypeError('Network error'));
      xhr.ontimeout=()=>reject(new DOMException('Upload timed out','AbortError'));
      xhr.send(form);
    });
  }
  async function publicInfer(files) {
    const base=(window.APP_CONFIG?.inferenceApiUrl||'').replace(/\/$/,'');
    if(!base)throw new Error('El análisis experimental no está conectado.');
    const form=new FormData();
    for(const [name,file] of Object.entries(files))form.append(name,file);
    let response;
    try {response=await fetch(`${base}/api/v1/public-inference`,{method:'POST',body:form,credentials:'omit',cache:'no-store'});}
    catch {throw new Error('No pudimos conectar con el modelo. Comprueba tu conexión e inténtalo otra vez.');}
    const result=await response.json().catch(()=>null);
    if(!response.ok){const error=new Error(result?.error?.message||'El modelo no pudo procesar estas capturas. Inténtalo de nuevo.');error.code=result?.error?.code;error.status=response.status;throw error;}
    if(!result||result.status!=='completed')throw new Error('El modelo devolvió una respuesta inesperada.');
    return result;
  }
  async function upload(id,action,files,{reviewToken,confirmed=false,report}={}) {
      const ticket = await request(`/evaluations/${encodeURIComponent(id)}/upload-ticket`,{method:'POST'});
      const uploadBase = (window.APP_CONFIG?.uploadBaseUrl || base).replace(/\/$/,'');
      const form=new FormData();for(const [name,file] of Object.entries(files))form.append(name,file);
      const attempt=window.crypto?.randomUUID?.();
      const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),240000);
      try {
        const url=`${uploadBase}/api/v1/evaluations/${encodeURIComponent(id)}/${action}`;
        const headers={Authorization:`Bearer ${ticket.upload_token}`,...(attempt?{'X-Upload-Attempt':attempt}:{}),...(reviewToken?{'X-Capture-Review':reviewToken,'X-Review-Confirmed':String(confirmed)}:{})};
        const response=report
          ? await uploadWithProgress(url,form,headers,report)
          : await fetch(url,{method:'POST',body:form,headers,signal:controller.signal,credentials:'omit',cache:'no-store'});
        const result=await response.json().catch(error=>{
          if(error instanceof SyntaxError)return null;
          throw error;
        });
        if(!response.ok){
          const messages={
            401:'El permiso para enviar las capturas venció o ya fue usado. Vuelve a intentarlo.',
            413:'La carga supera el límite del servicio. Graba videos más cortos, sin reducir la duración indicada en la guía.',
            429:'Hay otra solicitud en curso. Espera un momento y vuelve a intentarlo.',
            502:'El servicio no terminó de responder. Espera un momento y vuelve a intentarlo.',
            503:'El servicio no está disponible en este momento. Vuelve a intentarlo en un minuto.',
            504:'El servicio tardó demasiado en responder. Vuelve a intentarlo.'
          };
          const error=new Error(result?.error?.message||messages[response.status]||'El servidor no pudo procesar las capturas. Vuelve a intentarlo.');
          error.code=result?.error?.code;error.status=response.status;throw error;
        }
        if(!result)throw new Error('El servidor devolvió una respuesta inesperada. Vuelve a intentarlo.');
        return result;
      } catch(error){
        if(error.name==='AbortError')error=new Error('El envío o procesamiento tardó demasiado. Puedes reintentar sin volver a elegir las capturas.');
        if(error instanceof TypeError)error=new Error('No se completó el envío de los archivos. Reintenta con una conexión estable. Si sigue fallando, guarda los archivos en el dispositivo y selecciónalos de nuevo.');
        if(attempt)error.message+=` Código de intento: ${attempt}.`;
        throw error;
      }
      finally{clearTimeout(timeout);}
  }
  function monitoringExport(days, simulated, format) {
    return request(`/monitoring${simulated ? '/simulation' : ''}/export.${format}?days=${encodeURIComponent(days)}`, {format});
  }
  window.EvaluationAPI = Object.freeze({
    list: ({ limit, offset }) => request(`/evaluations?${new URLSearchParams({limit, offset})}`),
    monitoring: (days, simulated) => request(`/monitoring${simulated ? '/simulation' : ''}?days=${encodeURIComponent(days)}`),
    monitoringCsv: (days, simulated) => monitoringExport(days, simulated, 'csv'),
    monitoringXlsx: (days, simulated) => monitoringExport(days, simulated, 'xlsx'),
    exportCsv: () => request('/evaluations/export.csv', {format: 'csv'}),
    exportXlsx: () => request('/evaluations/export.xlsx', {format: 'xlsx'}),
    confirmLab: (id, body) => request(`/evaluations/${encodeURIComponent(id)}/lab-confirmation`, {method:'PATCH',body}),
    model: () => request('/model'),
    publicInfer,
    preview: (id,files,report) => upload(id,'preview',files,{report}),
    infer: (id,token,files,reviewToken) => upload(id,'infer',files,{reviewToken,confirmed:true}),
    create: (code, metadata) => request('/evaluations', {method:'POST', body:{...metadata,code,consent:true}}),
    saveCapture: (id, token, modality, metadata) => request(`/evaluations/${encodeURIComponent(id)}/captures/${modality}`, {method:'PUT',token,body:metadata}),
    removeCapture: (id, token, modality) => request(`/evaluations/${encodeURIComponent(id)}/captures/${modality}`, {method:'DELETE',token}),
    complete: (id, token) => request(`/evaluations/${encodeURIComponent(id)}/complete`, {method:'POST',token}),
    read: (id, token) => request(`/evaluations/${encodeURIComponent(id)}`, {token})
  });
})();
