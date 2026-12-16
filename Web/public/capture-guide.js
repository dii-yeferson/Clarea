(() => {
  const guides = {
    nails: {
      example: '<figure class="guide-detail"><img src="/assets/guia-unas-recorte.png" width="256" height="256" alt="Recorte con la uña del dedo central"><figcaption>Detalle que recibe el modelo para la foto de ejemplo.</figcaption></figure>',
      name: 'Uñas', type: 'Fotografía', image: 'captura-unas.webp', alt: 'Ejemplo ilustrativo: dorso de una mano con uñas naturales visibles y dedos hacia arriba.',
      title: 'Uñas visibles. Luz uniforme.',
      intro: 'Fotografía el dorso de la mano. Mantén los dedos hacia arriba y la uña del dedo central cerca del centro del encuadre.',
      steps: ['Apoya la mano sobre un fondo liso y deja espacio por encima de la punta del dedo central.', 'Deja las uñas naturales a la vista, sin esmalte ni filtros de color.', 'Enfoca las uñas y evita reflejos, sombras fuertes o movimiento.'],
      avoid: 'Evita una mano muy pequeña en la imagen, uñas cortadas por el borde o una fotografía desenfocada.',
      process: 'Al preparar los recortes, el sistema busca por color una región central plausible del dedo y la recorta. Si no encuentra una región suficiente, detiene el análisis.',
      limit: 'Es una propuesta de región: no identifica ni segmenta con precisión cada uña.',
      format: 'JPEG, PNG o WebP · Hasta 12 MB · Máximo 16 megapíxeles'
    },
    palm: {
      example: '<figure class="guide-detail"><img src="/assets/guia-palma-regiones.png" width="512" height="384" alt="La zona amarilla encuadra la palma. La zona azul interior se usa para medir el color."><figcaption>Amarillo: recorte fijo. Azul: zona de color.</figcaption></figure><figure class="guide-detail"><img src="/assets/guia-palma-recorte.png" width="256" height="256" alt="Detalle de la palma dentro del recorte fijo"><figcaption>Detalle que recibe el modelo en este ejemplo.</figcaption></figure>',
      name: 'Palma', type: 'Video', image: 'captura-palma.webp', alt: 'Ejemplo ilustrativo: palma abierta y completa, con dedos hacia arriba y muñeca en la parte inferior.',
      title: 'Palma abierta. Cámara estable.',
      intro: 'Graba la palma de frente, con los dedos hacia arriba y la muñeca abajo. Mantén el centro de la palma en la zona media e inferior de la imagen.',
      steps: ['Incluye la mano completa y evita inclinarla durante la grabación.', 'Mantén la misma posición y una iluminación uniforme de principio a fin.', 'Revisa que la palma permanezca enfocada y no salga del encuadre.'],
      avoid: 'Evita girar la mano, mover la cámara o dejar el centro de la palma junto a un borde.',
      process: 'Al preparar los recortes, se extraen fotogramas al 50 %, 70 % y 90 % del video. En cada uno se aplica el mismo recorte fijo para obtener las características.',
      limit: 'El recorte no sigue la mano ni separa su contorno del fondo. Por eso importa mantener el encuadre.',
      format: 'MP4, WebM o MOV · Hasta 80 MB'
    },
    fingertip: {
      example: '<figure class="guide-detail"><div class="guide-signal-frame" role="img" aria-label="Esquema de un fotograma con el 40 % central del ancho y del alto marcado"></div><figcaption>Esquema de la zona de lectura del video cuando la yema cubre la lente.</figcaption></figure>',
      name: 'Yema', type: 'Video', image: 'captura-yema.webp', alt: 'Ejemplo ilustrativo: yema de un dedo cubriendo suavemente una lente de la cámara trasera de un teléfono.',
      title: 'Yema quieta. Contacto suave.',
      intro: 'Para esta modalidad, la yema cubre suavemente la lente. Sigue las condiciones de captura acordadas para el estudio y mantén el contacto estable.',
      steps: ['Cubre la lente con la yema, sin ejercer presión fuerte.', 'Graba al menos 8 segundos estables y sin retirar el dedo.', 'Evita cambiar la iluminación o aplicar filtros durante el video.'],
      avoid: 'Evita interrupciones, movimientos bruscos o dejar la lente parcialmente descubierta.',
      process: 'Se analiza una ventana central de hasta 8 segundos. El sistema toma una zona fija del centro de cada fotograma y extrae variaciones del canal rojo.',
      limit: 'Se revisa la continuidad temporal de la señal. No se segmenta el dedo ni se estima hemoglobina.',
      format: 'MP4, WebM o MOV · Hasta 80 MB · 8 segundos estables recomendados'
    }
  };
  const panel = document.querySelector('[data-panel="guia"]');
  const content = document.querySelector('#guide-content');
  let current = 'nails';
  function select(key) {
    if (!guides[key]) return;
    current = key;
    const g = guides[key];
    panel.querySelectorAll('[data-guide-tab]').forEach(button => {
      const active = button.dataset.guideTab === key;
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    });
    content.setAttribute('aria-labelledby', `guide-tab-${key}`);
    content.innerHTML = `<figure class="guide-example"><img src="/assets/${g.image}" alt="${g.alt}" width="1000" height="750"><figcaption>Imagen ilustrativa generada con IA.</figcaption></figure><div class="guide-instructions"><p class="eyebrow">${g.type} · ${g.name}</p><h2>${g.title}</h2><p class="guide-intro">${g.intro}</p><ol class="guide-checklist">${g.steps.map(s => `<li>${s}</li>`).join('')}</ol><p class="guide-avoid"><strong>Antes de subir:</strong> ${g.avoid}</p><p class="guide-format">${g.format}</p><button class="button button-primary" data-action="start" data-guest-permission="evaluations:write">Ir a la demo <img src="/assets/arrow-right.svg" class="icon" alt=""></button></div><section class="guide-processing" aria-labelledby="guide-processing-title"><div><p class="eyebrow">Al generar la vista previa</p><h3 id="guide-processing-title">¿Qué se recorta automáticamente?</h3><p>${g.process}</p><p class="guide-limit">${g.limit}</p></div><div class="guide-details">${g.example}</div></section>`;
    content.querySelector('[data-action="start"]').hidden =
      Boolean(window.Account?.user()) && !window.Account.can('evaluations:write');
  }
  window.CaptureGuide = {open(key = 'nails') { select(key); window.AnemiaNavigation.showView('guia'); }};
  document.addEventListener('click', event => {
    const opener = event.target.closest('[data-guide]');
    if (opener) { window.CaptureGuide.open(opener.dataset.guide); return; }
    const tab = event.target.closest('[data-guide-tab]');
    if (tab) select(tab.dataset.guideTab);
  });
  panel.querySelector('[role="tablist"]').addEventListener('keydown', event => {
    const keys = Object.keys(guides);
    let index = keys.indexOf(current);
    if (event.key === 'ArrowRight') index = (index + 1) % keys.length;
    else if (event.key === 'ArrowLeft') index = (index + keys.length - 1) % keys.length;
    else if (event.key === 'Home') index = 0;
    else if (event.key === 'End') index = keys.length - 1;
    else return;
    event.preventDefault(); select(keys[index]); panel.querySelector(`#guide-tab-${keys[index]}`).focus();
  });
  select(current);
})();
