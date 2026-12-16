/* Pilot planning is browser-local: no requests, no persistent storage, no patient data. */
(() => {
  const form = document.getElementById('pilot-plan-form');
  const result = document.getElementById('pilot-plan-result');
  let planText = '';
  form.addEventListener('submit', event => {
    event.preventDefault();
    const type = document.getElementById('pilot-type').value;
    const sites = document.getElementById('pilot-sites').value;
    const goal = document.getElementById('pilot-goal').value;
    const research = document.getElementById('pilot-research').checked;
    const scope = research
      ? 'Investigación opcional propuesta para futuras versiones, con posible uso comercial; exige protocolo, autorización institucional y consentimiento específico del participante. No habilitada en la web.'
      : 'Sin componente de entrenamiento propuesto. Las capturas no se reutilizarán para mejorar modelos por el solo hecho de usar la plataforma.';
    const items = [
      ['Institución', type], ['Establecimientos', sites], ['Prioridad', goal],
      ['Duración orientativa', '90 días, sujeta a protocolo y capacidad de la institución'],
      ['Condiciones comerciales', 'Por definir mediante acuerdo; este documento no es una oferta comercial'],
      ['Investigación y entrenamiento', scope],
      ['Costos adicionales', 'Exámenes de referencia, equipos, conectividad, personal y revisión ética se presupuestan por separado.'],
      ['Antes de activar', 'Convenio, responsable y domicilio, protocolo y revisión ética aplicable, ruta sanitaria, población, referencia clínica, roles, retención, transferencias y procedimiento de derechos definidos.'],
      ['Qué medir', 'Capturas utilizables, necesidad de repetir, tiempo por evaluación, aceptación del equipo y costo operativo. Si hay un estudio aprobado: sensibilidad, especificidad, calibración e intervalos de confianza frente a una referencia independiente.'],
      ['Criterio de continuidad', 'Acordar objetivos antes de comenzar. El volumen de datos o el fin de los 90 días no demuestran por sí solos utilidad clínica.'],
      ['Contacto', 'Jhadir Yupanqui · jhadirchahua@gmail.com']
    ];
    const list = document.createElement('dl'); list.className = 'plan-summary';
    items.forEach(([label, value]) => {
      const dt = document.createElement('dt'); dt.textContent = label;
      const dd = document.createElement('dd'); dd.textContent = value;
      list.append(dt, dd);
    });
    document.getElementById('pilot-plan-content').replaceChildren(list);
    planText = 'CLAREA · HOJA DE TRABAJO PARA PILOTO INSTITUCIONAL\nVersión 0.2 · Generada localmente\n\n' +
      items.map(([label,value]) => `${label}\n${value}`).join('\n\n') +
      '\n\nETAPAS ORIENTATIVAS\nDías 1–15: preparación y capacitación.\nDías 16–75: evaluación según el protocolo aprobado, con modelo congelado.\nDías 76–90: informe y decisión de continuidad.\n\n' +
      'Documento generado localmente. No se ha enviado una solicitud ni creado un contrato. No contiene datos de pacientes. La selección de investigación no es consentimiento ni autoriza un tratamiento de datos. Clarea es el nombre de trabajo de un proyecto de investigación y no se presenta como una sociedad constituida. La versión actual es experimental y no confirma ni descarta anemia.\n';
    document.getElementById('pilot-download-status').textContent = '';
    result.hidden = false;
    document.getElementById('pilot-plan-title').focus();
    result.scrollIntoView({behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start'});
  });
  document.getElementById('download-pilot-plan').addEventListener('click', () => {
    if (!planText) return;
    const url = URL.createObjectURL(new Blob(['\ufeff', planText], {type: 'text/plain;charset=utf-8'}));
    const link = document.createElement('a'); link.href = url; link.download = 'Clarea_hoja_de_trabajo_piloto.txt';
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    document.getElementById('pilot-download-status').textContent = 'Se solicitó la descarga. La propuesta no se ha enviado al proyecto.';
  });
  document.getElementById('edit-pilot-plan').addEventListener('click', () => {
    document.getElementById('pilot-type').focus(); form.scrollIntoView({behavior:'smooth',block:'center'});
  });
  form.addEventListener('change', () => { result.hidden = true; planText = ''; });
})();
