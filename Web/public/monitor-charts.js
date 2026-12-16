(() => {
  'use strict';

  const numbers = new Intl.NumberFormat('es-PE');
  const rates = new Intl.NumberFormat('es-PE', {style: 'percent', maximumFractionDigits: 1});
  const days = new Intl.DateTimeFormat('es-PE', {day: 'numeric', month: 'short', timeZone: 'UTC'});
  const fullDates = new Intl.DateTimeFormat('es-PE', {dateStyle: 'long', timeZone: 'UTC'});
  const sexLabels = {F: 'Femenino', M: 'Masculino'};

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text != null) element.textContent = text;
    return element;
  }

  function card(title, className = '') {
    const element = node('section', `monitor-chart ${className}`.trim());
    element.append(node('h3', 'monitor-chart-title', title));
    return element;
  }

  function decorative(element) {
    element.setAttribute('aria-hidden', 'true');
    return element;
  }

  function part(tone, ratio) {
    const element = node('span', `monitor-chart-part is-${tone}`);
    element.style.setProperty('--share', `${100 * ratio}%`);
    return element;
  }

  function legend(entries) {
    const list = node('ul', 'monitor-chart-legend');
    for (const [tone, label] of entries) {
      const item = node('li');
      item.append(decorative(node('span', `monitor-chart-key is-${tone}`)), node('span', '', label));
      list.append(item);
    }
    return list;
  }

  function empty(chart, message) {
    chart.append(node('p', 'monitor-chart-empty', message));
    return chart;
  }

  function dateValue(isoDate) {
    return new Date(`${isoDate}T00:00:00Z`);
  }

  function trend(rows) {
    const chart = card('Evolución diaria', 'monitor-chart-trend');
    chart.append(node('p', 'monitor-chart-caption', 'Evaluaciones por fecha de registro (UTC).'));
    const peak = Math.max(0, ...rows.map(row => row.evaluations));
    if (!peak) return empty(chart, 'Sin evaluaciones registradas en el periodo.');

    const desiredStep = Math.ceil(peak / 4);
    const magnitude = 10 ** Math.floor(Math.log10(desiredStep));
    const step = Math.ceil(desiredStep / magnitude) * magnitude;
    const limit = step * Math.ceil(peak / step);
    const figure = decorative(node('div', 'monitor-chart-figure'));
    const axis = node('div', 'monitor-chart-axis');
    axis.style.setProperty('--axis-width', `${numbers.format(limit).length}ch`);
    const grid = node('div', 'monitor-chart-grid');
    for (let value = 0; value <= limit; value += step) {
      const tick = node('span', 'monitor-chart-tick', numbers.format(value));
      const line = node('span', 'monitor-chart-gridline');
      tick.style.setProperty('--level', `${100 * value / limit}%`);
      line.style.setProperty('--level', `${100 * value / limit}%`);
      axis.append(tick);
      grid.append(line);
    }

    const field = node('div', 'monitor-chart-field');
    const columns = node('div', 'monitor-chart-columns');
    columns.classList.toggle('is-dense', rows.length > 14);
    const bars = rows.map(row => {
      const column = node('div', 'monitor-chart-column');
      const bar = node('div', 'monitor-chart-column-bar');
      bar.append(part('alert', row.alerts / limit), part('done', (row.completed - row.alerts) / limit),
        part('pending', (row.evaluations - row.completed) / limit));
      column.append(bar);
      return column;
    });
    columns.append(...bars);

    const timeline = node('div', 'monitor-chart-timeline');
    const last = rows.length - 1;
    const middle = Math.round(last / 2);
    for (const index of new Set([0, Math.round(last / 4), middle, Math.round(3 * last / 4), last])) {
      const position = index === 0 ? ' is-first' : index === last ? ' is-last' : index === middle ? '' : ' is-extra';
      const date = node('span', 'monitor-chart-date' + position, days.format(dateValue(rows[index].date)));
      date.style.setProperty('--position', `${100 * index / Math.max(1, last)}%`);
      timeline.append(date);
    }
    field.append(grid, columns, timeline);
    figure.append(axis, field);

    const selectedDay = node('select');
    for (const row of rows) {
      const option = node('option', '', fullDates.format(dateValue(row.date)));
      option.value = row.date;
      selectedDay.append(option);
    }
    const selector = node('label', 'monitor-chart-day');
    selector.append(node('span', '', 'Consultar día (UTC)'), selectedDay);
    const tally = node('p', 'monitor-chart-tally');
    tally.setAttribute('role', 'status');
    const detail = node('div', 'monitor-chart-readout');
    detail.append(selector, tally);

    let selected = rows.findLastIndex(row => row.evaluations > 0);
    selectedDay.selectedIndex = selected;
    function showDay() {
      bars[selected].classList.remove('is-selected');
      selected = selectedDay.selectedIndex;
      bars[selected].classList.add('is-selected');
      const row = rows[selected];
      tally.textContent = `${numbers.format(row.evaluations)} registradas · ${numbers.format(row.completed)} con inferencia · ${numbers.format(row.alerts)} con alerta`;
    }
    selectedDay.addEventListener('change', showDay);
    showDay();
    chart.append(figure, legend([['pending', 'Pendientes de inferencia'], ['done', 'Con inferencia sin alerta'], ['alert', 'Con alerta experimental']]), detail);
    return chart;
  }

  function demographics(title, rows, labels, scale) {
    const chart = card(title);
    chart.append(node('p', 'monitor-chart-caption', 'Evaluaciones con inferencia por grupo visible.'));
    if (!rows.length) return empty(chart, 'Sin grupos publicables para este periodo.');
    const list = node('ul', 'monitor-chart-measures');
    for (const row of rows) {
      const item = node('li');
      const header = node('div', 'monitor-chart-row');
      header.append(node('strong', '', labels[row.group] ?? row.group), node('span', '', numbers.format(row.count)));
      const bar = decorative(node('div', 'monitor-chart-bar'));
      bar.append(part('alert', row.alerts / scale), part('done', (row.count - row.alerts) / scale));
      const rate = `${numbers.format(row.alerts)} de ${numbers.format(row.count)} con alerta (${rates.format(row.alerts / row.count)})`;
      item.append(header, bar, node('span', 'monitor-chart-denominator', rate));
      list.append(item);
    }
    chart.append(list);
    return chart;
  }

  function quality(rows) {
    const chart = card('Calidad de las revisiones');
    const counts = new Map(rows.map(row => [row.group, row.count]));
    const ready = counts.get('review_required') ?? 0;
    const rejected = counts.get('rejected') ?? 0;
    const total = ready + rejected;
    if (!total) return empty(chart, 'Sin resultados de calidad registrados en el periodo.');

    chart.append(node('p', 'monitor-chart-caption', `${numbers.format(total)} revisiones con resultado de calidad.`));
    const bar = decorative(node('div', 'monitor-chart-bar monitor-chart-quality-bar'));
    bar.append(part('done', ready / total), part('alert', rejected / total));
    const list = node('ul', 'monitor-chart-measures');
    for (const [count, tone, label] of [[ready, 'done', 'Listas para revisión visual'], [rejected, 'alert', 'Rechazadas por calidad']]) {
      const item = node('li', 'monitor-chart-row');
      const category = node('span', 'monitor-chart-category');
      category.append(decorative(node('span', `monitor-chart-key is-${tone}`)), node('span', '', label));
      item.append(category, node('strong', '', `${numbers.format(count)} · ${rates.format(count / total)}`));
      list.append(item);
    }
    chart.append(bar, list);
    return chart;
  }

  window.HemoCharts = Object.freeze({render(result) {
    const view = node('div', 'monitor-charts');
    const grid = node('div', 'monitor-chart-breakdowns');
    const scale = Math.max(1, ...result.by_age.map(row => row.count), ...result.by_sex.map(row => row.count));
    grid.append(demographics('Alertas por edad', result.by_age, {}, scale),
      demographics('Alertas por sexo', result.by_sex, sexLabels, scale), quality(result.by_quality));
    view.append(trend(result.daily), grid);
    return view;
  }});
})();
