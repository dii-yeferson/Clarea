const SPECS = {
  nails: {label:'Uñas',kind:'image',icon:'scan',accept:['image/jpeg','image/png','image/webp'],formats:'JPEG, PNG o WebP',maxBytes:12*1024*1024,maxLabel:'12 MB',hint:'Una fotografía de las uñas, con iluminación uniforme.'},
  palm: {label:'Palma',kind:'video',icon:'hand-palm',accept:['video/mp4','video/webm','video/quicktime'],formats:'MP4, WebM o MOV',maxBytes:80*1024*1024,maxLabel:'80 MB',hint:'Un video con la palma completa dentro del encuadre.'},
  fingertip: {label:'Yema',kind:'video',icon:'fingerprint',accept:['video/mp4','video/webm','video/quicktime'],formats:'MP4, WebM o MOV',maxBytes:80*1024*1024,maxLabel:'80 MB',hint:'Un video estable de la yema, sin movimientos bruscos.'}
};
const $ = (s,root=document)=>root.querySelector(s);
const $$ = (s,root=document)=>[...root.querySelectorAll(s)];
const state={view:'inicio',step:'registro',code:'',consent:false,registered:false,complete:false,startedAt:null,finishedAt:null,files:Object.fromEntries(Object.keys(SPECS).map(key=>[key,{status:'pending',file:null,objectUrl:null,details:null,error:'',token:0}]))};
const remote={id:null,token:null,code:null,saving:false};
const captureViews=['captura','revision','resultado'];
const workspaceViews={
  captura:'evaluations:write',
  evaluaciones:'evaluations:read',
  dashboard:'monitoring:read'
};
const routes=new Set(['inicio','instituciones','privacidad','gobierno-datos','guia','cuenta','investigacion',...Object.keys(workspaceViews)]);
let pendingWorkspaceView=null;
const can=permission=>window.Account?.can(permission)===true;
const signedIn=()=>Boolean(window.Account?.user());
const allowedInDemo=permission=>!signedIn()||can(permission);
const preferredLanding={admin:'dashboard',analista:'dashboard',supervisor:'evaluaciones'};
function landingView(){
  const home=preferredLanding[window.Account?.user()?.role];
  if(home&&can(workspaceViews[home]))return home;
  return Object.keys(workspaceViews).find(view=>can(workspaceViews[view]))||'cuenta';
}
function openWorkspace(){
  const requested=pendingWorkspaceView;
  pendingWorkspaceView=null;
  showView(requested&&can(workspaceViews[requested])?requested:landingView());
}
function renderAccess(){
  const active=signedIn();
  const workspace=active&&(state.view==='cuenta'||Object.hasOwn(workspaceViews,state.view)||captureViews.includes(state.view));
  $('#public-header').hidden=workspace;
  $('#workspace-header').hidden=!workspace;
  $('#demo-capture-title').hidden=active;
  $('#work-capture-title').hidden=!active;
  $$('[data-permission]').forEach(el=>el.hidden=!can(el.dataset.permission));
  $$('[data-guest-permission]').forEach(el=>el.hidden=!allowedInDemo(el.dataset.guestPermission));
}
const entries=()=>Object.entries(state.files);
const readyCount=()=>entries().filter(([,e])=>e.status==='valid').length;
const validCode=value=>/^[A-Za-z0-9_-]{3,24}$/.test(value.trim());
const hasSession=()=>state.registered&&state.consent&&validCode(state.code);
const icon=(name,cls='')=>`<img src="/assets/${name}.svg" class="icon ${cls}" alt="">`;
const escapeText=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function formatBytes(bytes){return bytes<1024*1024?`${Math.max(1,Math.round(bytes/1024))} KB`:`${(bytes/(1024*1024)).toFixed(1)} MB`;}
function formatDuration(seconds){return `${seconds.toFixed(1)} s`;}
function toast(message,type='info'){const el=document.createElement('div');el.className=`toast ${type}`;el.textContent=message;$('#toast-region').append(el);setTimeout(()=>el.remove(),4500);}
function release(entry){if(entry.objectUrl)URL.revokeObjectURL(entry.objectUrl);entry.objectUrl=null;}
function resetEntry(key){const e=state.files[key];release(e);e.file=null;e.details=null;e.error='';e.status='pending';e.token++;}
function showReviewError(message=''){const error=$('#review-error');error.textContent=message;error.hidden=!message;}
function invalidate(key){state.complete=false;state.finishedAt=null;state.analysis=null;state.analysisError='';showReviewError();window.CaptureReview?.reset(key);}
function showView(view, {focusHeading = true} = {}){
  if(!routes.has(view)&&!captureViews.includes(view))return;
  if(Object.hasOwn(workspaceViews,view)&&view!=='captura'&&!signedIn()){
    pendingWorkspaceView=view;
    view='cuenta';
  }
  const permission=captureViews.includes(view)?workspaceViews.captura:workspaceViews[view];
  if(permission&&signedIn()&&!can(permission))view=landingView();
  if(['revision','resultado'].includes(view)&&!hasSession()){view='captura';state.step='registro';toast('Completa el código de evaluación y la autorización para continuar.');}
  if(view==='resultado'&&(!state.complete||readyCount()!==3)){view='revision';toast('Revisa las tres capturas antes de abrir el resumen.');}
  if(view!=='captura'||state.step!=='archivos')window.MobileCapture?.close();
  state.view=view;$$('[data-panel]').forEach(p=>p.hidden=p.dataset.panel!==view);
  if(routes.has(view))history.replaceState(null,'','#'+view);
  $$('.nav-link,.workspace-link,[data-nav-view]').forEach(link=>{
    const target=link.dataset.view||link.dataset.navView;
    const active=target===view||(target==='captura'&&captureViews.includes(view));
    link.classList.toggle('is-active',active);
    if(active)link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  });
  renderAccess();
  $('.main-nav').classList.remove('is-open');$('.menu-toggle').setAttribute('aria-expanded','false');
  render();window.scrollTo({top:0,behavior:'instant'});
  if (focusHeading) {
    const heading = $$(`[data-panel="${view}"] h1`).find(el=>!el.closest("[hidden]"));
    if (heading) {
      heading.setAttribute('tabindex', '-1');
      heading.focus({preventScroll:true});
    }
  }
  window.dispatchEvent(new CustomEvent('anemia:viewchange',{detail:{view}}));
}
function showStep(step){if(step==='archivos'&&!hasSession()){toast('Completa la identificación antes de añadir las capturas.');step='registro';}state.step=step;showView('captura');}
function begin(){showStep(hasSession()?'archivos':'registro');}
function register(){
  state.code=$('#anonymous-code').value.trim();state.consent=$('#consent-check').checked;
  const age=$('#management-age');
  const error=!validCode(state.code)?'Escribe un código de 3 a 24 letras, números, guiones o guiones bajos.':!state.consent?'Confirma la autorización de los archivos para continuar.':!age.validity.valid?'Ingresa una edad entera de 1 a 120 años.':'';
  $('#registration-error').hidden=!error;$('#registration-error').textContent=error;
  if(error){
    if(!validCode(state.code))$('#anonymous-code').focus();
    else if(!state.consent)$('#consent-check').focus();
    else {$('#management-details').open=true;age.focus();}
    return;
  }
  if(!state.registered)invalidate();
  state.registered=true;state.startedAt||=new Date().toISOString();showStep('archivos');
}
function operationalMetadata(){
  const sex=$('#management-sex').value;
  const age=$('#management-age').valueAsNumber;
  const symptoms=$$('.symptoms input:checked').map(input=>input.value);
  return {
    ...(sex?{sexo:sex}:{}),
    ...(Number.isInteger(age)?{edad:age}:{}),
    ...(symptoms.length?{sintomas:symptoms}:{}),
    consentimiento_uso_secundario:$('#secondary-use').checked
  };
}
function renderSession(){
  $('#session-code').textContent=state.code||'Sin iniciar';$('#session-count').textContent=`${readyCount()} de 3`;$('#file-count').textContent=`${readyCount()} de 3`;
  $('#session-status').textContent=state.complete?'Capturas revisadas':readyCount()===3?'Listas para revisar':'Por completar';
  $('#registration').hidden=state.step!=='registro';$('#capture-files').hidden=state.step!=='archivos';
  $('#management-fields').disabled=Boolean(remote.id)||remote.saving;
  $('#management-locked').hidden=!remote.id;
  $('#anonymous-code').readOnly=Boolean(remote.id);
  $('#consent-check').disabled=Boolean(remote.id)||remote.saving;
  $$('.step').forEach(b=>b.classList.toggle('is-active',b.dataset.step===state.step));
}
function renderSlots(){
  const root=$('#media-slots');
  for(const [key,e] of entries()){
    const existing = root.querySelector(`[data-slot="${key}"]`);
    if (existing?.dataset.version === `${e.token}:${e.status}`) continue;
    const spec=SPECS[key];const slot=document.createElement('article');slot.className='media-slot';
    slot.dataset.slot = key;
    slot.dataset.version = `${e.token}:${e.status}`;
    const labels={pending:'Sin archivo',processing:'Leyendo…',valid:'Legible',invalid:'Revisar'};
    slot.innerHTML=`<div class="slot-heading">${icon(spec.icon)}<div><h3>${spec.label}</h3><p>${spec.kind==='image'?'Fotografía':'Video'} · ${spec.formats}</p></div><span class="slot-state ${e.status}">${labels[e.status]}</span><button class="slot-remove" data-action="remove" data-key="${key}" aria-label="Quitar ${spec.label.toLowerCase()}" ${e.status==='pending'?'hidden':''}>${icon('x')}</button></div><div class="slot-content"><div class="file-preview" ${e.status==='valid'?'':'hidden'}></div><label class="upload-control" data-drop="${key}">${icon(e.status==='valid'?'arrows-clockwise':'upload-simple')}<span><strong>${e.status==='valid'?'Cambiar archivo':spec.kind==='image'?'Seleccionar fotografía':'Seleccionar video'}</strong><small>Hasta ${spec.maxLabel}</small></span><input id="file-${key}" type="file" accept="${spec.accept.join(',')}" data-file="${key}" aria-label="${e.status==='valid'?'Cambiar':'Seleccionar'} ${spec.kind==='image'?'fotografía':'video'} de ${spec.label.toLowerCase()}"></label><p class="file-feedback ${e.status==='invalid'?'error':e.status==='valid'?'success':''}" aria-live="polite">${escapeText(e.error||e.details?.summary||(e.status==='processing'?'Comprobando el archivo…':spec.hint))}</p></div>`;
    if(e.status==='valid'&&e.objectUrl){const preview=$('.file-preview',slot);const media=document.createElement(spec.kind==='image'?'img':'video');media.src=e.objectUrl;if(spec.kind==='image')media.alt=`Fotografía de ${spec.label.toLowerCase()}`;else{media.controls=true;media.muted=true;media.playsInline=true;media.preload='metadata';media.setAttribute('aria-label',`Video de ${spec.label.toLowerCase()}`);}preview.append(media);const meta=document.createElement('div');meta.className='file-meta';meta.innerHTML=`<span>${escapeText(e.file.name)}</span><span>${formatBytes(e.file.size)}</span>`;preview.append(meta);}
    const guideButton=document.createElement('button');guideButton.className='slot-guide-link';guideButton.dataset.guide=key;guideButton.innerHTML=icon('book-open')+'Ver ejemplo de '+spec.label.toLowerCase();$('.slot-content',slot).append(guideButton);
    const cameraButton=document.createElement('button');
    cameraButton.type='button';
    cameraButton.className='button button-primary camera-open';
    cameraButton.dataset.camera=key;
    cameraButton.innerHTML=icon(spec.kind==='image'?'camera':'video-camera')+(spec.kind==='image'?'Tomar fotografía':'Grabar video');
    cameraButton.setAttribute('aria-label',(spec.kind==='image'?'Tomar fotografía de ':'Grabar video de ')+spec.label.toLowerCase());
    $('.upload-control',slot).before(cameraButton);
    if (existing) existing.replaceWith(slot);
    else root.append(slot);
  }
}
function renderReview(){
  const count=readyCount();const publicDemo=window.APP_CONFIG?.publicDemoOnly===true;
  $('#review-title').textContent=count===3?(window.CaptureReview?.title()||'Revisa las capturas antes de analizarlas.'):'Las capturas están incompletas.';
  $('#review-count').textContent=`${count} de 3`;
  $('#preview-button').hidden=publicDemo;
  $('#public-capture-confirm-row').hidden=!publicDemo;
  $('#complete-button').disabled=remote.saving||count!==3||!hasSession()||!window.CaptureReview?.approved();
  const labels = {valid:'Legible', invalid:'Revisar', processing:'Leyendo…', pending:'Sin archivo'};
  const changed=window.CaptureReview?.pending() || Object.keys(SPECS);
  const button=$('#preview-button');
  if(!publicDemo&&!remote.saving){
    button.disabled=count!==3||!hasSession()||!changed.length;
    button.textContent=changed.length===3?'Generar vista previa':changed.length?'Actualizar '+changed.map(k=>SPECS[k].label.toLowerCase()).join(' y '):'Vista previa actualizada';
  }
  $('#review-list').innerHTML=entries().map(([key,e])=>`<div class="review-row">${icon(e.status==='valid'?'check-circle':e.status==='invalid'?'warning-circle':SPECS[key].icon)}<div><h3>${SPECS[key].label}</h3><p>${escapeText(e.details?.summary||e.error||(e.status==='processing'?'Comprobando el archivo…':'Añade esta captura para continuar.'))}</p></div><span>${labels[e.status]}</span></div>`).join('');
}
function payload(){return{evaluationId:remote.id,schemaVersion:'1.1',application:'Anemia',intendedUse:'institutional_research_demo',evaluationCode:state.code,createdAt:state.startedAt,reviewedAt:state.finishedAt,analysisStatus:state.analysis?'completed':'unavailable',experimentalAnalysis:state.analysis||null,analysisError:state.analysisError||null,clinicalInterpretation:null,hemoglobin:null,riskPercentage:null,files:Object.fromEntries(entries().map(([key,e])=>[key,{label:SPECS[key].label,status:e.status==='valid'?'readable':e.status,mime:e.file?.type||null,bytes:e.file?.size||null,width:e.details?.width||null,height:e.details?.height||null,durationSeconds:e.details?.duration||null}]))};}
function renderResult(){if(!state.complete)return;
  const result=state.analysis;
  $('#analysis-title').textContent=result?result.label:'Análisis pendiente';
  $('#analysis-description').textContent=result?result.notice:(state.analysisError||'No se ha generado una predicción.');
  $('#analysis-details').textContent=result?`Score: ${result.score.toFixed(4)} · Umbral: ${result.threshold.toFixed(4)} · Modelo: ${result.model} · Versión ${result.version}`:'';
$('#result-session').textContent=window.APP_CONFIG?.publicDemoOnly?'Análisis temporal · No guardado · 3 capturas revisadas':`Evaluación ${state.code} · Guardada · 3 capturas revisadas`;$('#result-files').innerHTML=entries().map(([key,e])=>`<div class="result-file"><span>${SPECS[key].label}</span><span>${e.file?`${SPECS[key].kind==='image'?'Fotografía':'Video'} · ${formatBytes(e.file.size)}`:'Pendiente'}</span></div>`).join('');$('#json-preview').value=can('evaluations:export')?JSON.stringify(payload(),null,2):'';}
function render(){renderSession();if(state.view==='captura')renderSlots();if(state.view==='revision')renderReview();if(state.view==='resultado')renderResult();}
async function handleFile(key,file){
  if(remote.saving)return;
  if(!hasSession())return toast('Completa la identificación antes de añadir capturas.','error');
  const e=state.files[key];resetEntry(key);const token=e.token;e.status='processing';invalidate(key);render();
  try{const validated=await validateFile(file,SPECS[key]);if(token!==e.token){URL.revokeObjectURL(validated.objectUrl);return;}e.file=file;e.objectUrl=validated.objectUrl;e.details=validated.details;e.status='valid';}
  catch(error){if(token!==e.token)return;e.status='invalid';e.error=error.message||'No se pudo abrir el archivo.';}
  render();
}
async function preparePreview(){
  if(remote.saving||!allowedInDemo('captures:review'))return;
  if(!hasSession()||readyCount()!==3)return showView('revision');
  if(!navigator.onLine)return showReviewError('Vuelve a conectarte a internet para generar los recortes.');
  remote.saving=true;
  const controls=$$('button,input');const disabled=controls.map(el=>el.disabled);
  const button=$('#preview-button');const previous=button.innerHTML;
  const status=$('#preview-status');
  const report=message=>{status.hidden=false;status.textContent=message;};
  showReviewError();
  controls.forEach(el=>el.disabled=true);button.textContent='Generando vista previa…';
  try{
    report('Verificando tu sesión…');
    if(!await window.Account.ensure()){showView('cuenta');return;}
    if(!can('captures:review')||!can('evaluations:write'))return;
    report('Abriendo la evaluación…');
    if(!remote.id||remote.code!==state.code){
      const created=await window.EvaluationAPI.create(state.code,operationalMetadata());
      remote.id=created.id;remote.token=created.access_token;remote.code=state.code;
      window.dispatchEvent(new Event('anemia:historychange'));
    }
    const changed=window.CaptureReview.pending();
    if(!changed.length)return;
    for(const key of changed){
      const e=state.files[key];
      report(`Guardando datos de ${SPECS[key].label.toLowerCase()}…`);
      await window.EvaluationAPI.saveCapture(remote.id,remote.token,key,{
        mime:e.file.type,bytes:e.file.size,width:e.details.width,height:e.details.height,
        ...(SPECS[key].kind==='video'?{duration_seconds:e.details.duration}:{})
      });
    }
    report('Confirmando el registro de las tres capturas…');
    const completed=await window.EvaluationAPI.complete(remote.id,remote.token);
    if(completed.status!=='completed')throw new Error('Las capturas cambiaron. Revisa los archivos y vuelve a guardar.');
    const verified=await window.EvaluationAPI.read(remote.id,remote.token);
    if(verified.status!=='completed'||Object.values(verified.captures).filter(Boolean).length!==3)throw new Error('No pudimos confirmar el guardado. Intenta nuevamente.');
    state.analysis=null;state.analysisError='';state.complete=false;
    report('Solicitando permiso para enviar los archivos…');
    const preview=await window.EvaluationAPI.preview(remote.id,Object.fromEntries(changed.map(key=>[key,state.files[key].file])),report);
    window.CaptureReview.set(preview);
    toast(preview.status==='rejected'?'Hay capturas que debes repetir.':'Revisa las regiones y confirma cada modalidad.');
  }catch(error){showReviewError(error.message||'No se pudo preparar la vista previa.');}
  finally{remote.saving=false;status.hidden=true;status.textContent='';controls.forEach((el,i)=>el.disabled=disabled[i]);button.innerHTML=previous;renderSession();if(state.view==='revision')renderReview();}
}
async function complete(){
  if(remote.saving||!allowedInDemo('inference:run'))return;
  if(!hasSession()||readyCount()!==3||!window.CaptureReview.approved()){showView('revision');toast('Revisa y confirma las tres capturas antes de analizar.');return;}
  if(!navigator.onLine)return showReviewError('Vuelve a conectarte a internet para analizar las capturas.');
  const publicDemo=window.APP_CONFIG?.publicDemoOnly===true;
  remote.saving=true;const controls=$$('button,input');const disabled=controls.map(el=>el.disabled);controls.forEach(el=>el.disabled=true);
  const button=$('#complete-button');const previous=button.innerHTML;button.textContent='Analizando con el modelo…';
  showReviewError();
  try{
    const files=Object.fromEntries(entries().map(([key,e])=>[key,e.file]));
    if(publicDemo)state.analysis=await window.EvaluationAPI.publicInfer(files);
    else{
      if(!await window.Account.ensure()){showView('cuenta');return;}
      if(!can('inference:run'))return;
      state.analysis=await window.EvaluationAPI.infer(remote.id,remote.token,files,window.CaptureReview.token());
      window.dispatchEvent(new Event('anemia:historychange'));
    }
    state.analysisError='';state.complete=true;state.finishedAt=new Date().toISOString();showView('resultado');toast('Análisis experimental completado.');
  }catch(error){
    state.analysis=null;state.complete=false;
    if(error.code?.startsWith('CAPTURE_REVIEW'))window.CaptureReview.reset();
    showReviewError(error.message||'No se pudo completar el análisis.');
  }finally{remote.saving=false;controls.forEach((el,i)=>el.disabled=disabled[i]);button.innerHTML=previous;renderSession();if(state.view==='revision')renderReview();}
}
function exportSummary(){if(!can('evaluations:export')||!state.complete||!hasSession()||readyCount()!==3)return;const blob=new Blob([JSON.stringify(payload(),null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=`evaluacion-${state.code}.json`;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('Se solicitó la descarga del resumen.');}
async function copySummary(){if(!can('evaluations:export')||!state.complete||!hasSession())return;try{await navigator.clipboard.writeText(JSON.stringify(payload(),null,2));toast('Resumen copiado.');}catch{$('#json-preview').focus();$('#json-preview').select();toast('El resumen está seleccionado. Puedes copiarlo con el teclado.');}}
function clearSession(){
  window.MobileCapture?.close();
  remote.id=null;remote.token=null;remote.code=null;entries().forEach(([key])=>resetEntry(key));
  state.code='';state.consent=false;state.registered=false;state.startedAt=null;invalidate();state.step='registro';
  $('#anonymous-code').value='';$('#consent-check').checked=false;$('#registration-error').hidden=true;
  $('#management-sex').value='';$('#management-age').value='';$('#secondary-use').checked=false;
  $$('.symptoms input').forEach(input=>input.checked=false);$('#management-details').open=false;
  $('#json-preview').value='';$('#result-files').replaceChildren();$('.json-details').open=false;
  $('#reset-dialog').close();
}
function resetEvaluation(){
  clearSession();
  showView('captura');
}
function newEvaluation(){
  if(!allowedInDemo('evaluations:write'))return;
  if(state.code||entries().some(([,e])=>e.status!=='pending'))$('#reset-dialog').showModal();
  else resetEvaluation();
}
function changedRegistration(){if(remote.saving)return;state.code=$('#anonymous-code').value.trim();state.consent=$('#consent-check').checked;state.registered=false;invalidate();renderSession();$('#registration-error').hidden=true;}

document.addEventListener('click',event=>{
  if(remote.saving){event.preventDefault();return;}
  const view=event.target.closest('[data-view]');if(view)return showView(view.dataset.view);
  const step=event.target.closest('[data-step]');if(step)return showStep(step.dataset.step);
  const camera=event.target.closest('[data-camera]');
  if(camera&&hasSession()){
    const key=camera.dataset.camera;
    return window.MobileCapture?.open(key,SPECS[key].label,async (modality,file)=>{
      const active=document.activeElement;
      const slot=active?.closest('[data-slot]');
      const restoreFocus=slot?.dataset.slot===key;
      await handleFile(modality,file);
      if(restoreFocus&&document.activeElement===document.body&&state.view==='captura'&&state.step==='archivos'){
        $(`[data-camera="${key}"]`)?.focus();
      }
    });
  }
  const control=event.target.closest('[data-action]');if(!control)return;
  switch(control.dataset.action){
    case 'account':if(signedIn())openWorkspace();else showView('cuenta');break;
    case 'workspace':openWorkspace();break;
    case 'start':if(allowedInDemo('evaluations:write'))begin();break;
    case 'new':case 'reset':newEvaluation();break;
    case 'confirm-reset':resetEvaluation();break;
    case 'cancel-reset':$('#reset-dialog').close();break;
    case 'continue':register();break;case 'review':showView('revision');break;case 'back-files':showStep('archivos');break;case 'preview':preparePreview();break;case 'complete':complete();break;case 'export':exportSummary();break;case 'copy':copySummary();break;
    case 'remove':if(state.files[control.dataset.key]){resetEntry(control.dataset.key);invalidate(control.dataset.key);render();toast('Captura retirada.');}break;
    case 'menu':{const open=$('.main-nav').classList.toggle('is-open');control.setAttribute('aria-expanded',String(open));break;}
  }
});
$('#anonymous-code').addEventListener('input',changedRegistration);$('#consent-check').addEventListener('change',changedRegistration);
$('#management-age').addEventListener('input',()=>{$('#registration-error').hidden=true;});
$('.symptoms').addEventListener('change',event=>{
  const selected=event.target;
  if(!selected.checked)return;
  if(selected.value==='ninguno')$$('.symptoms input:not([value="ninguno"])').forEach(input=>input.checked=false);
  else $('.symptoms input[value="ninguno"]').checked=false;
});
document.addEventListener('change',event=>{const key=event.target.dataset.file;if(key&&event.target.files?.[0])handleFile(key,event.target.files[0]);});
document.addEventListener('dragover',event=>{const drop=event.target.closest('[data-drop]');if(drop){event.preventDefault();drop.classList.add('is-dragging');}});
document.addEventListener('dragleave',event=>event.target.closest('[data-drop]')?.classList.remove('is-dragging'));
document.addEventListener('drop',event=>{const drop=event.target.closest('[data-drop]');if(drop){event.preventDefault();drop.classList.remove('is-dragging');if(event.dataTransfer.files.length!==1)return toast('Selecciona un solo archivo por modalidad.','error');handleFile(drop.dataset.drop,event.dataTransfer.files[0]);}});
render();

async function validateImage(file, objectUrl) {
  const image = new Image();
  image.decoding = 'async';
  await new Promise((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('la lectura de la imagen superó el tiempo límite'));
      }
    }, 8000);
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      callback(value);
    };
    image.onload = () => finish(resolve);
    image.onerror = () => finish(reject, new Error('el contenido no se pudo decodificar como imagen'));
    image.src = objectUrl;
    if (image.complete && image.naturalWidth) finish(resolve);
  });
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('la imagen no tiene dimensiones legibles');
  return {
    width: image.naturalWidth,
    height: image.naturalHeight,
    summary: `Imagen legible · ${image.naturalWidth} × ${image.naturalHeight} px`
  };
}

function waitForMediaEvent(media, eventName, timeoutMs = 9000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      media.removeEventListener(eventName, onEvent);
      media.removeEventListener('error', onError);
      callback(value);
    };
    const onEvent = () => finish(resolve);
    const onError = () => finish(reject, new Error('el contenido no se pudo decodificar como video'));
    const timer = window.setTimeout(() => finish(reject, new Error('la lectura del video superó el tiempo límite')), timeoutMs);
    const readyStateForEvent = eventName === 'loadedmetadata' ? 1 : 2;
    if (media.error) { onError(); return; }
    if (media.readyState >= readyStateForEvent) {
      finish(resolve);
      return;
    }
    media.addEventListener(eventName, onEvent, { once: true });
    media.addEventListener('error', onError, { once: true });
  });
}

async function validateVideo(file, objectUrl) {
  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  try {
    video.src = objectUrl;
    video.load();
    await waitForMediaEvent(video, 'loadedmetadata');
    if (!video.videoWidth || !video.videoHeight || !Number.isFinite(video.duration) || video.duration <= 0) {
      throw new Error('la cabecera del video no declara dimensiones o duración válidas');
    }
    await waitForMediaEvent(video, 'loadeddata');
    return {
      width: video.videoWidth,
      height: video.videoHeight,
      duration: video.duration,
      summary: `Primer fotograma legible · ${video.videoWidth} × ${video.videoHeight} px · ${formatDuration(video.duration)}`,
      frameDecoded: true
    };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}

async function validateFile(file, spec) {
  if (!(file instanceof File) || file.size <= 0) throw new Error('el archivo está vacío o no es accesible');
  if (!file.type || !spec.accept.includes(file.type.toLowerCase())) {
    throw new Error(`Formato no admitido (${file.type || 'no declarado'}); usa ${spec.formats}`);
  }
  if (file.size > spec.maxBytes) throw new Error(`supera el límite de ${spec.maxLabel}`);
  const objectUrl = URL.createObjectURL(file);
  try {
    const details = spec.kind === 'image' ? await validateImage(file, objectUrl) : await validateVideo(file, objectUrl);
    return { objectUrl, details };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}


window.AnemiaNavigation = Object.freeze({showView,openWorkspace});
async function readHash(options){
  const hash=location.hash;
  const view=hash.slice(1);
  if(!routes.has(view))return;
  if(view==='evaluaciones'||view==='dashboard'){
    await window.Account.ready;
    if(hash!==location.hash)return;
  }
  showView(view,options);
}
window.addEventListener('hashchange',()=>readHash());
document.addEventListener('DOMContentLoaded',()=>readHash({focusHeading:false}));
window.addEventListener('anemia:authchange',event=>{
  const {previous,user}=event.detail;
  if(previous&&previous!==user?.id){
    clearSession();
    pendingWorkspaceView=null;
    showView('cuenta');
    return;
  }
  const permission=captureViews.includes(state.view)?workspaceViews.captura:workspaceViews[state.view];
  if(user&&permission&&!can(permission))showView(landingView());
  else {renderAccess();render();}
});
