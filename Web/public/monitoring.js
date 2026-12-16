(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const panel = el('monitor-panel');
  const can = permission => window.Account?.can(permission) === true;
  const days = el('monitor-days');
  const source = el('monitor-source');
  const sourceField = el('monitor-source-field');
  const output = el('monitor-output');
  const state = el('monitor-state');
  const exportActions = [
    {button: el('monitor-csv'), format: 'csv', getFile: window.EvaluationAPI.monitoringCsv},
    {button: el('monitor-xlsx'), format: 'xlsx', getFile: window.EvaluationAPI.monitoringXlsx}
  ];
  const report = el('visit-report');
  const reportBody = el('visit-report-content');
  let owner = null;
  let requestId = 0;
  let monitorAccess = false;
  let simulationOption = null;

  function node(tag, value) {
    const item = document.createElement(tag);
    if (value != null) item.textContent = value;
    return item;
  }
  function fmt(value) {
    return value == null ? '—' : new Intl.NumberFormat('es-PE', {maximumFractionDigits: 4}).format(value);
  }
  function timestamp(value) {
    return value ? new Date(value).toLocaleString('es-PE', {timeZone:'America/Lima'}) : '—';
  }
  function facts(entries) {
    const dl = node('dl');
    dl.className = 'monitor-facts';
    for (const [label, value] of entries) {
      const entry = node('div');
      entry.append(node('dt', label), node('dd', value));
      dl.append(entry);
    }
    return dl;
  }
  function section(title, columns, data, empty) {
    const details = node('details');
    details.append(node('summary', title));
    if (!data.length) {
      details.append(node('p', empty));
      return details;
    }
    const wrap = node('div');
    wrap.className = 'monitor-table-wrap';
    const table = node('table');
    const head = table.createTHead().insertRow();
    for (const label of columns) {
      const th = node('th', label);
      th.scope = 'col';
      head.append(th);
    }
    const body = table.createTBody();
    for (const values of data) {
      const row = body.insertRow();
      for (const value of values) row.insertCell().textContent = value ?? '—';
    }
    wrap.append(table);
    details.append(wrap);
    return details;
  }
  function render(result, simulated) {
    const t = result.totals;
    const alertRate = t.completed ? ' (' + (100 * t.alerts / t.completed).toLocaleString('es-PE', {maximumFractionDigits: 1}) + '\u00a0%)' : '';
    const n = result.minimum_group_size;
    output.replaceChildren(
      node('p', (simulated ? 'Datos sintéticos · Cohorte de demostración. ' : 'Actividad de tu cuenta. ') + 'Periodo UTC desde ' + result.from.slice(0,10) + ' hasta ' + result.to.slice(0,10) + '.'),
      facts([['Evaluaciones registradas', t.evaluations], ['Con inferencia', t.completed], ['Alertas / inferencias', t.alerts + ' / ' + t.completed + alertRate], ['Con laboratorio registrado', t.lab_confirmed],
        ]),
      window.HemoCharts.render(result),
      facts([['Intentos de inferencia', t.attempts], ['Correctos', t.succeeded], ['Rechazados', t.rejected], ['Fallidos', t.failed],
        ['Latencia mediana (ms)', fmt(t.p50_ms)], ['Percentil 95 (ms)', fmt(t.p95_ms)]]),
      node('p',(simulated ? 'En esta vista, las alertas, los resultados de laboratorio y las latencias son simulados. ' : '') + 'La alerta corresponde al umbral experimental. Los tiempos y motivos corresponden a intentos de inferencia autorizados desde la activación del monitoreo. La calidad se calcula sobre las revisiones de capturas. Edad y sexo agrupan visitas con inferencia según su fecha de registro. Cada grupo visible tiene al menos ' + n + ' visitas. Algunos grupos adicionales se ocultan para limitar la deducción de grupos pequeños a partir del total.'),
      section('Evolución diaria (UTC)', ['Fecha','Registros','Con inferencia','Alertas'], result.daily.map(r => [r.date,r.evaluations,r.completed,r.alerts]), 'Sin registros.'),
      ...[['Distribución por edad', result.by_age], ['Distribución por sexo', result.by_sex]].map(([title, rows]) => section(title, ['Grupo','Visitas','Alertas'],rows.map(r => [r.group,r.count,r.alerts]),'Sin grupos publicables para este periodo.')),
      section('Calidad de capturas', ['Resultado de revisión','Frecuencia'], result.by_quality.map(r => [({review_required:'Lista para revisión visual',rejected:'Captura rechazada'})[r.group] ?? r.group,r.count]), 'Sin revisiones registradas en el periodo.'),
      section('Motivos técnicos', ['Código de motivo','Frecuencia'], result.reasons.map(r => [r.code,r.count]), 'Sin motivos registrados.'),
      section('Versiones utilizadas', ['Versión','Encoder (SHA-256)','Combinador (SHA-256)','Política de captura','Intentos','Correctos','Rechazados','Fallidos','Mediana (ms)','P95 (ms)'],result.by_version.map(r => [r.version,r.encoder_sha256,r.fusion_sha256,r.capture_policy,r.attempts,r.succeeded,r.rejected,r.failed,fmt(r.p50_ms),fmt(r.p95_ms)]),'Sin versiones registradas.')
    );
  }
  function setExportReady(ready) {
    for (const {button} of exportActions) button.disabled = !ready || !can('monitoring:export');
  }
  function setSimulationAvailable(available) {
    if (available && !simulationOption) {
      simulationOption = node('option', 'Simulación · 50 pacientes');
      simulationOption.value = 'simulation';
      source.append(simulationOption);
    }
    if (!available) {
      source.value = 'live';
      simulationOption?.remove();
      simulationOption = null;
    }
    sourceField.hidden = !available;
  }
  function isSimulatedSource() {
    return simulationOption !== null && source.value === simulationOption.value;
  }
  function handleFailure(error, simulated, id) {
    if (id !== requestId) return;
    if (simulated && error.code === 'SIMULATION_NOT_PROVISIONED') {
      setSimulationAvailable(false);
      void refresh();
    } else {
      state.textContent = error.message;
    }
  }
  async function refresh() {
    const id = ++requestId;
    output.replaceChildren();
    setExportReady(false);
    state.textContent = '';
    if (!monitorAccess || panel.closest('[data-panel]').hidden) return;
    state.textContent = 'Consultando indicadores…';
    const simulated = isSimulatedSource();
    try {
      const result = await window.EvaluationAPI.monitoring(days.value, simulated);
      if (id !== requestId) return;
      if (!simulated) setSimulationAvailable(result.simulation_available === true);
      render(result, simulated);
      setExportReady(true);
      state.textContent = '';
    } catch (error) {
      handleFailure(error, simulated, id);
    }
  }
  function onAccount() {
    const next = window.Account?.user()?.id || null;
    const nextAccess = can('monitoring:read');
    if (next !== owner || !can('evaluations:read')) {
      if (report.open) report.close();
      reportBody.replaceChildren();
    }
    if (next !== owner || nextAccess !== monitorAccess) setSimulationAvailable(false);
    owner = next;
    monitorAccess = nextAccess;
    void refresh();
  }
  window.HemoReports = Object.freeze({open(item) {
    if (!owner || !can('evaluations:read') || report.open) return;
    reportBody.replaceChildren(node('p', 'Evaluación ' + item.code), facts([
      ['Fecha de registro (Lima)',timestamp(item.created_at)], ['Sexo registrado',item.sexo ?? '—'], ['Edad en años',fmt(item.edad)],
      ['Versión del modelo',item.modelo_version ?? 'Pendiente'], ['Puntaje experimental',fmt(item.score_experimental)],
      ['Umbral aplicado',fmt(item.umbral_aplicado)], ['Alerta experimental',item.alerta_umbral == null ? 'Pendiente' : item.alerta_umbral ? 'Positiva' : 'Negativa'],
      ['Inferencia (Lima)',timestamp(item.fecha_inferencia)], ['Hemoglobina de laboratorio (g/dL)',fmt(item.hb_referencia_g_dl)],
      ['Método de referencia',item.metodo_referencia ?? 'Pendiente'], ['Clasificación informada',item.clasificacion_clinica_ref ?? 'Pendiente'],
      ['Registro de laboratorio (Lima)',timestamp(item.fecha_confirmacion_lab)]
    ]),node('p','Uso experimental. La medición de laboratorio se registra por separado. Protege cualquier copia descargada.'));
    report.showModal();
  }});
  el('visit-report-close').addEventListener('click', () => report.close());
  el('visit-report-print').addEventListener('click', () => {
    if (can('evaluations:export')) window.print();
  });
  report.addEventListener('close', () => reportBody.replaceChildren());
  source.addEventListener('change', refresh);
  days.addEventListener('change', refresh);
  el('monitor-refresh').addEventListener('click', refresh);
  window.addEventListener('anemia:authchange', onAccount);
  window.addEventListener('anemia:historychange', refresh);
  window.addEventListener('clarea:monitor-refresh', refresh);
  window.addEventListener('anemia:viewchange', refresh);
  async function exportMonitoring({button, format, getFile}) {
    if (!monitorAccess || !can('monitoring:export') || button.disabled) return;
    const id = requestId;
    const period = days.value;
    const simulated = isSimulatedSource();
    setExportReady(false);
    state.textContent = `Preparando ${format.toUpperCase()}…`;
    try {
      const blob = await getFile(period, simulated);
      if (id !== requestId) return;
      const url = URL.createObjectURL(blob);
      const a = node('a');
      a.href = url;
      const prefix = simulated ? 'clarea-sintetico' : 'clarea-consolidado';
      a.download = `${prefix}-${period}d.${format}`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      state.textContent = '';
    } catch (error) {
      handleFailure(error, simulated, id);
    } finally {
      if (id === requestId) setExportReady(true);
    }
  }
  for (const action of exportActions) action.button.addEventListener('click', () => exportMonitoring(action));
  onAccount();
})();
