(() => {
  const $ = selector => document.querySelector(selector);
  const panel = $('[data-panel="evaluaciones"]');
  const can = permission => window.Account?.can(permission) === true;
  const tableRegion = $('.history-scroll');
  const rows = $('#account-history');
  const status = $('#history-status');
  const error = $('#history-error');
  const refresh = $('#refresh-history');
  const exportActions = [
    {button: $('#export-history'), format: 'csv', getFile: window.EvaluationAPI.exportCsv},
    {button: $('#export-history-xlsx'), format: 'xlsx', getFile: window.EvaluationAPI.exportXlsx}
  ].map(action => ({...action, label: action.button.textContent}));
  const more = $('#more-history');
  const dialog = $('#lab-dialog');
  const form = $('#lab-form');
  const labError = $('#lab-error');
  const save = form.querySelector('[type="submit"]');
  const cancel = $('#cancel-lab');
  const displayScore = new Intl.NumberFormat('es-PE', {maximumFractionDigits: 4});
  const displayHb = new Intl.NumberFormat('es-PE', {minimumFractionDigits: 1, maximumFractionDigits: 2});
  const displayDate = new Intl.DateTimeFormat('es-PE', {dateStyle: 'short'});
  let owner = null;
  let privileges = '';
  let generation = 0;
  let nextOffset = null;
  let dirty = true;
  let loading = false;
  let exporting = false;
  let editing = null;
  let saving = false;

  function message(element, value = '') {
    element.textContent = value;
    element.hidden = !value;
  }

  function updateControls() {
    refresh.disabled = loading;
    more.disabled = loading;
    more.hidden = nextOffset == null;
    for (const {button} of exportActions) button.disabled = exporting;
  }

  function renderRow(item) {
    const row = document.createElement('tr');
    const code = document.createElement('th');
    code.scope = 'row';
    code.textContent = item.code;
    row.append(code);
    const confirmed = item.hb_referencia_g_dl != null;
    const date = item.created_at ? new Date(item.created_at) : null;
    const values = [
      date && Number.isFinite(date.getTime()) ? displayDate.format(date) : '—',
      [item.sexo, item.edad == null ? '' : `${item.edad} años`].filter(Boolean).join(' / ') || '—',
      item.score_experimental == null ? '—' : displayScore.format(item.score_experimental),
      item.alerta_umbral == null ? '—' : item.alerta_umbral ? 'Positiva' : 'Negativa',
      item.modelo_version || '—',
      confirmed ? `Confirmado: ${displayHb.format(item.hb_referencia_g_dl)} g/dL` : 'Pendiente'
    ];
    for (const value of values) {
      const cell = document.createElement('td');
      cell.textContent = value;
      row.append(cell);
    }
    const action = document.createElement('td');
    if (can('laboratory:write')) {
      const button = document.createElement('button');
      button.className = 'quiet-link';
      button.type = 'button';
      button.textContent = confirmed ? 'Editar lab' : 'Confirmar lab';
      button.setAttribute('aria-label', `${button.textContent} de ${item.code}`);
      button.disabled = item.score_experimental == null;
      button.addEventListener('click', () => openLab(item, row));
      action.append(button);
      if (button.disabled) {
        const reason = document.createElement('small');
        reason.textContent = 'Requiere análisis';
        action.append(reason);
      }
    }
    const report = document.createElement('button');
    report.type = 'button';
    report.className = 'quiet-link';
    report.textContent = 'Ver reporte';
    report.setAttribute('aria-label', `Ver reporte de ${item.code}`);
    report.addEventListener('click', () => window.HemoReports.open(item));
    action.append(report);
    row.append(action);
    return row;
  }

  async function load(offset = 0) {
    if (!owner || !can('evaluations:read') || panel.hidden || loading) return;
    const requestGeneration = generation;
    const moreWasFocused = document.activeElement === more;
    loading = true;
    dirty = false;
    updateControls();
    message(error);
    message(status, 'Cargando evaluaciones…');
    try {
      const result = await window.EvaluationAPI.list({limit: 50, offset});
      if (requestGeneration !== generation) return;
      if (!offset) rows.replaceChildren();
      for (const item of result.items) rows.append(renderRow(item));
      nextOffset = result.next_offset;
      tableRegion.hidden = !rows.children.length;
      message(status, rows.children.length ? '' : 'Aún no has guardado evaluaciones.');
      if (moreWasFocused && nextOffset == null) tableRegion.focus();
    } catch (failure) {
      if (requestGeneration !== generation) return;
      message(status);
      message(error, failure.message);
    } finally {
      if (requestGeneration === generation) {
        loading = false;
        updateControls();
      }
    }
  }

  function openLab(item, row) {
    if (!owner || !can('laboratory:write') || dialog.open) return;
    editing = {item, row};
    form.reset();
    message(labError);
    $('#lab-code').textContent = `Evaluación ${item.code}`;
    $('#lab-hb').value = item.hb_referencia_g_dl ?? '';
    $('#lab-method').value = item.metodo_referencia ?? '';
    $('#lab-class').value = item.clasificacion_clinica_ref ?? '';
    $('#lab-notes').value = item.notas_operativas ?? '';
    dialog.showModal();
    $('#lab-hb').focus();
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!editing || !can('laboratory:write') || saving) return;
    const {item, row} = editing;
    const requestGeneration = generation;
    saving = true;
    save.disabled = cancel.disabled = true;
    form.setAttribute('aria-busy', 'true');
    message(labError);
    try {
      const updated = await window.EvaluationAPI.confirmLab(item.id, {
        hb_referencia_g_dl: $('#lab-hb').value,
        metodo_referencia: $('#lab-method').value,
        clasificacion_clinica_ref: $('#lab-class').value,
        notas_operativas: $('#lab-notes').value.trim() || null
      });
      if (requestGeneration !== generation) return;
      const updatedRow = renderRow({...item, ...updated});
      dialog.close();
      row.replaceWith(updatedRow);
      const nextFocus = updatedRow.isConnected ? updatedRow.querySelector('button') : refresh;
      nextFocus?.focus();
      message(status, 'Confirmación de laboratorio guardada.');
      window.dispatchEvent(new Event('clarea:monitor-refresh'));
    } catch (failure) {
      if (requestGeneration === generation) message(labError, failure.message);
    } finally {
      if (requestGeneration === generation) resetLabBusy();
    }
  });

  function resetLabBusy() {
    saving = false;
    save.disabled = cancel.disabled = false;
    form.removeAttribute('aria-busy');
  }

  dialog.addEventListener('cancel', event => {
    if (saving) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    editing = null;
    form.reset();
    message(labError);
  });
  cancel.addEventListener('click', () => dialog.close());

  async function exportHistory({button, format, getFile, label}) {
    if (!owner || !can('evaluations:export') || exporting) return;
    const requestGeneration = generation;
    exporting = true;
    updateControls();
    button.textContent = `Preparando ${format.toUpperCase()}…`;
    message(error);
    try {
      const file = await getFile();
      if (requestGeneration !== generation) return;
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = `clarea-evaluaciones.${format}`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) {
      if (requestGeneration === generation) message(error, failure.message);
    } finally {
      if (requestGeneration === generation) {
        exporting = false;
        button.textContent = label;
        updateControls();
      }
    }
  }
  for (const action of exportActions) action.button.addEventListener('click', () => exportHistory(action));

  function showHistory() {
    const userId = can('evaluations:read') ? window.Account.user().id : null;
    const currentPrivileges = ['laboratory:write', 'evaluations:export'].filter(can).join();
    if (owner !== userId || privileges !== currentPrivileges) {
      privileges = currentPrivileges;
      generation++;
      owner = userId;
      loading = exporting = false;
      nextOffset = null;
      dirty = true;
      if (dialog.open) dialog.close();
      editing = null;
      form.reset();
      message(labError);
      resetLabBusy();
      rows.replaceChildren();
      tableRegion.hidden = true;
      for (const {button, label} of exportActions) button.textContent = label;
      message(status);
      message(error);
      updateControls();
    }
    if (owner && dirty && !panel.hidden) void load();
  }

  refresh.addEventListener('click', () => load());
  more.addEventListener('click', () => {
    if (nextOffset != null) void load(nextOffset);
  });
  window.addEventListener('anemia:authchange', showHistory);
  window.addEventListener('anemia:viewchange', showHistory);
  window.addEventListener('anemia:historychange', () => {
    dirty = true;
    showHistory();
  });
})();
