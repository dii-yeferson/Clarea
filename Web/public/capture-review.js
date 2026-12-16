/* Only holds temporary previews and a signed receipt in page memory. */
(() => {
  const root=document.getElementById('crop-review-root');
  const items = new Map();
  const keys = ['nails','palm','fingertip'];
  let timer=null, notice='', publicApproved=false;
  const confirmations={nails:false,palm:false,fingertip:false};
  const publicMode=()=>window.APP_CONFIG?.publicDemoOnly===true;
  const publicConfirm=document.getElementById('public-capture-confirm');
  publicConfirm?.addEventListener('change',()=>{publicApproved=publicConfirm.checked;updateButton();});
  function pending(){
    return keys.filter(k=>{
      const item=items.get(k);
      return !item || (item.status==='review_required' && !(item.expires_at*1000>Date.now()));
    });
  }
  function approved(){return publicMode()?publicApproved:!pending().length && keys.every(k=>items.get(k)?.review_token && confirmations[k]);}
  function hasRejection(){return [...items.values()].some(item=>item.status==='rejected');}
  function title(){if(publicMode())return approved()?'Archivos confirmados. Puedes analizar.':'Revisa los tres archivos originales y confirma abajo.';return approved()?'Recortes confirmados. Puedes analizar.':hasRejection()?'Repite las capturas señaladas.':items.size?'Revisa y confirma cada modalidad.':'Archivos legibles. Falta revisar los recortes.';}
  function updateButton(){if(state.view==='revision') renderReview();}
  function reset(key){
    for(const k of key?[key]:keys){items.delete(k);confirmations[k]=false;}
    if(publicMode()){publicApproved=false;if(publicConfirm)publicConfirm.checked=false;}
    draw();
  }
  function text(tag,value,className){const el=document.createElement(tag);el.textContent=value;if(className)el.className=className;return el;}
  function set(data){
    for(const [key,item] of Object.entries(data.modalities)){items.set(key,item);confirmations[key]=false;}
    notice=data.notice;
    draw(true);
  }
  function draw(focus=false){
    clearTimeout(timer);root.replaceChildren();root.hidden=items.size===0;
    if(root.hidden){updateButton();return;}
    const heading=text('h2',hasRejection()?'Hay capturas que debes repetir.':'Revisa lo que se analizará.');heading.tabIndex=-1;root.append(heading);
    root.append(text('p',notice,'crop-notice'));
    for(const key of keys){
      const item=items.get(key);if(!item)continue;
      const card=document.createElement('section');card.className='crop-review-card';
      card.append(text('h3',item.label),text('p',item.instruction,'crop-instruction'));
      if(item.issues.length){
        const list=document.createElement('ul');list.className='crop-issues';
        item.issues.forEach(issue=>list.append(text('li',issue)));card.append(list);
      }
      const grid=document.createElement('div');grid.className='crop-preview-grid';
      item.previews.forEach(preview=>{
        // Backend returns generated lossless PNGs; never accept arbitrary URLs here.
        if(!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(preview.image))return;
        const figure=document.createElement('figure');const img=document.createElement('img');
        img.src=preview.image;img.alt=`${item.label}: ${preview.label}`;
        figure.append(img,text('figcaption',preview.label));grid.append(figure);
      });card.append(grid);
      if(item.status==='review_required'&&item.review_token&&item.expires_at*1000>Date.now()){
        const label=document.createElement('label');label.className='consent-row crop-confirm';
        const input=document.createElement('input');input.type='checkbox';input.dataset.cropConfirm=key;
        const wording={nails:'He comprobado que el detalle contiene la uña esperada, nítida y sin cortes.',palm:'He comprobado que la palma permanece dentro de las zonas señaladas en los tres momentos.',fingertip:'He comprobado que la yema cubre la región durante toda la ventana del video.'};
        input.checked=confirmations[key];
        input.addEventListener('change',()=>{confirmations[key]=input.checked;updateButton();});
        label.append(input,text('span',wording[key]));card.append(label);
      }
      const repeat=text('button','Repetir '+item.label.toLowerCase(),'quiet-link');repeat.type='button';
      repeat.addEventListener('click',()=>{
        if(remote.saving)return;
        confirmations[key]=false;
        const input=card.querySelector('input');
        if(input)input.checked=false;
        showStep('archivos');
        document.querySelector(`[data-camera="${key}"]`)?.focus();
      });
      card.append(repeat);root.append(card);
    }
    const expiries=[...items.values()].filter(i=>i.review_token).map(i=>i.expires_at*1000);
    if(expiries.length){
      root.append(text('p','Cada revisión dura 15 minutos. Al cambiar una captura, las demás conservan sus recortes y confirmaciones mientras estén vigentes.','field-help'));
      const next=Math.min(...expiries);
      timer=setTimeout(()=>{
        for(const [k,item] of items){if(item.expires_at*1000<=Date.now()){items.delete(k);confirmations[k]=false;}}
        draw();showReviewError('Una revisión venció. Genera la vista previa de las capturas pendientes.');
      },Math.max(0,next-Date.now()));
    }
    if(focus){heading.focus({preventScroll:true});root.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'});}
    updateButton();
  }
  window.CaptureReview=Object.freeze({reset,set,approved,title,pending,token:()=>approved()?JSON.stringify(Object.fromEntries(keys.map(k=>[k,items.get(k).review_token]))):null});
})();
