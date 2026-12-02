const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');

const html = fs.readFileSync(process.argv[2] || 'index.html', 'utf8');
assert.match(html, /<details class="passport" id="metric-passport"><summary>/);
assert.doesNotMatch(html, /<details class="passport" id="metric-passport"[^>]*\bopen\b/);
assert.match(html, /<details class="getting-started" id="getting-started"><summary>Нужна помощь\?/);
assert.doesNotMatch(html, /<details class="getting-started" id="getting-started"[^>]*\bopen\b/);
assert.match(html, /<details class="draft-panel"><summary>Черновик · сохранить или загрузить<span id="draft-dirty"/);
assert.match(html, /<p class="passport-note" id="passport-note"><\/p><\/details>/);
const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
const markup = html.slice(0, html.indexOf('<script>'));
const actualMarkup = markup.slice(markup.indexOf('<div id="actual-form"'));
for (const fieldId of ['cg-n', 'cg-success', 'tg-n', 'tg-success']) {
  assert(actualMarkup.indexOf(`id="${fieldId}"`) < actualMarkup.indexOf('id="actual-alpha"'), `${fieldId} appears before result checks`);
}
assert(actualMarkup.indexOf('id="allocated-cg"') < actualMarkup.indexOf('id="cg-n"'));
assert(actualMarkup.indexOf('id="allocated-tg"') < actualMarkup.indexOf('id="tg-n"'));
assert(script, 'inline script exists');
const scriptHash = crypto.createHash('sha256').update(script.replace(/\r\n?/g, '\n'), 'utf8').digest('base64');
assert(html.includes(`script-src 'sha256-${scriptHash}'`), 'CSP hash matches the inline script');
assert.doesNotMatch(html, /script-src 'unsafe-inline'/);
const networkPattern = /https?:\/\/|<script[^>]+src=|<link\b|<img\b|\bfetch\s*\(|XMLHttpRequest|WebSocket|@import|\burl\s*\(/i;
assert.equal(html.match(networkPattern)?.[0], undefined, 'standalone file has no network dependency');

const elements = new Map();
function makeElement(tag, attrs, inner = '') {
  const attributes = new Map([...attrs.matchAll(/([a-z][a-z-]*)="([^"]*)"/g)].map(([,key,value]) => [key,value]));
  const get = name => attributes.get(name) ?? null;
  const classes = new Set((get('class') || '').split(/\s+/).filter(Boolean));
  const el = {
    tag, tagName: tag.toUpperCase(), type: get('type') ?? '', maxLength: Number(get('maxlength') ?? -1),
    id: get('id'), value: get('value') ?? '', checked: false, files: [],
    dataset: {}, events: {}, textContent: '', innerHTML: '', disabled: false,
    style: {},
    classList: {
      contains: name => classes.has(name),
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      toggle: (name, force) => {
        const set = force === undefined ? !classes.has(name) : force;
        if (set) classes.add(name); else classes.delete(name);
        return set;
      }
    },
    addEventListener(type, callback) { (this.events[type] ||= []).push(callback); },
    setAttribute(name, value) { attributes.set(name, value); },
    removeAttribute(name) { attributes.delete(name); },
    getAttribute(name) { return get(name); },
    closest(selector) {
      if (selector === '.hidden') return classes.has('hidden') ? this : null;
      if (selector === '.field,.decision-input') return { appendChild: note => { this.errorNote = note; note.remove = () => { this.errorNote = null; }; } };
      return null;
    },
    focus() { document.activeElement = this; }, scrollIntoView() {}, click() { for (const fn of this.events.click || []) fn(); },
    remove() {}
  };
  for (const [, key, value] of attrs.matchAll(/\bdata-(stage|metric|for)="([^"]+)"/g)) {
    el.dataset[key] = value;
  }
  if (tag === 'select') {
    el.options = [...inner.matchAll(/<option\b[^>]*\bvalue="([^"]+)"/g)].map(([,value]) => ({value}));
    const selected = inner.match(/<option\b([^>]*\bselected[^>]*)>/)?.[1]
      || inner.match(/<option\b([^>]*)>/)?.[1];
    el.value = selected?.match(/\bvalue="([^"]+)"/)?.[1] ?? '';
  }
  return el;
}
for (const match of markup.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/g)) {
  const [, tag, attrs] = match;
  const id = attrs.match(/\bid="([^"]+)"/)?.[1];
  if (!id && !/\bdata-(?:stage|metric)=/.test(attrs)) continue;
  const inner = tag === 'select' ? markup.slice(match.index + match[0].length).split('</select>', 1)[0] : '';
  if (!id) {
    const el = makeElement(tag, attrs, inner);
    elements.set(`${el.dataset.stage ? 'stage' : 'metric'}:${el.dataset.stage || el.dataset.metric}`, el);
    continue;
  }
  if (elements.has(id)) throw new Error(`duplicate id ${id}`);
  elements.set(id, makeElement(tag, attrs, inner));
}
for (const match of markup.matchAll(/\s(?:for|aria-controls)="([^"]+)"/g)) {
  assert(elements.has(match[1]), `broken field or disclosure reference: ${match[1]}`);
}
const byId = id => {
  const el = elements.get(id);
  assert(el, `missing DOM id: ${id}`);
  return el;
};
let savedBlob, savedDownload;
const document = {
  getElementById: byId,
  querySelectorAll(selector) {
    if (selector === 'input,select,textarea') return [...elements.values()].filter(el => ['input','select','textarea'].includes(el.tag));
    if (selector === '[data-stage]') return [...elements.values()].filter(el => el.dataset.stage);
    if (selector === '[data-metric]') return [...elements.values()].filter(el => el.dataset.metric);
    if (selector === '[data-for]') return [...elements.values()].filter(el => el.dataset.for);
    if (selector === '.input-error') return [...elements.values()].map(el => el.errorNote).filter(Boolean);
    if (selector === '[aria-invalid="true"]') return [...elements.values()].filter(el => el.getAttribute('aria-invalid') === 'true');
    if (selector === '.help-toggle[aria-expanded="true"]') return [];
    return [];
  },
  addEventListener() {},
  createElement(tag) { const el = makeElement(tag, ''); if (tag === 'a') el.click = () => { savedDownload = el.download; }; return el; },
  body: { appendChild() {} }
};
const context = {
  document,
  window: { addEventListener() {}, innerWidth: 1280, innerHeight: 800 },
  URL: { createObjectURL(blob) { savedBlob = blob; return 'blob:test'; }, revokeObjectURL() {} },
  Blob, Intl, setTimeout() {}
};
vm.runInNewContext(script, context, { filename: 'experiment-calculator.html' });
function input(id, value) { byId(id).focus(); byId(id).value = String(value); for (const fn of byId(id).events.input || []) fn(); }
function check(id, value = true) { byId(id).checked = value; for (const fn of byId(id).events.input || []) fn(); }
function click(name) { byId(name).click(); }
const result = () => byId('result-area').innerHTML;
const exportReady = () => !result().includes('class="error-box"') && result().includes('data-download-summary');
function clickExport() { byId('result-area').events.click[0]({ target: { closest: selector => selector === '[data-download-summary]' ? {} : null } }); }

assert.match(result(), /Сколько клиентов нужно/);
assert.equal(byId('draft-dirty').classList.contains('hidden'), true);
assert.equal(byId('current-metric-name').textContent, 'Сделка');
input('metric-name', 'Заявка');
assert.equal(byId('draft-dirty').classList.contains('hidden'), false);
assert.equal(byId('current-metric-name').textContent, 'Заявка');
assert.match(result(), /Показатель: Заявка/);
assert.match(result(), /summary-note-plan">Показатель: Заявка/);
click('edit-metric-name');
assert.equal(byId('metric-passport').open, true);
assert.equal(document.activeElement, byId('metric-name'));
input('metric-name', 'custom');
input('custom-metric', '<img src=x onerror=alert(1)>');
assert.doesNotMatch(result(), /<img src=x/);
input('metric-name', 'Сделка');
assert(result().indexOf('Хватит ли доступной базы?') < result().indexOf('data-download-summary'));
assert(result().indexOf('data-download-summary') < result().indexOf('Мощность по сплитам'));
assert.match(result(), /До запуска задайте одинаковое окно наблюдения/);
assert.match(result(), /data-jump-window/);
byId('result-area').events.click[0]({ target: { closest: selector => selector === '[data-jump-window]' ? {} : null } });
assert.equal(byId('metric-passport').open, true);
assert.equal(document.activeElement, byId('metric-window'));
input('metric-window', '14 дней');
assert.match(result(), /Окно наблюдения: 14 дней/);
input('metric-window', '<img src=x onerror=alert(1)>');
assert.doesNotMatch(result(), /<img src=x/);
input('metric-window', '');
assert.equal(exportReady(), true);
clickExport();
assert(savedBlob, 'plan summary blob created');
input('base-share', '1e-300');
assert.match(result(), /базовый отклик КГ от 0,01% до 99,99%/);
assert.match(result(), /class="stale-result" aria-hidden="true" inert/);
assert.equal(byId('base-share').getAttribute('aria-invalid'), 'true');
assert.equal(document.activeElement, byId('base-share'));
assert.equal(exportReady(), false);
input('base-share', 10);
assert.equal(byId('base-share').getAttribute('aria-invalid'), null);
input('base-share', 90);
byId('lift').focus();
input('lift', 20);
assert.match(result(), /Ожидаемый отклик ЦГ достиг 100%/);
assert.equal(byId('base-share').getAttribute('aria-invalid'), 'true');
assert.equal(byId('lift').getAttribute('aria-invalid'), 'true');
assert.equal(document.activeElement, byId('lift'));
input('base-share', 10);
input('lift', 10);
assert.equal(exportReady(), true);
byId('getting-started').open = true;
click('load-example');
assert.equal(byId('load-example').getAttribute('aria-expanded'), 'true');
assert.equal(byId('load-example').textContent, 'Свернуть пример');
click('load-example');
assert.equal(byId('load-example').getAttribute('aria-expanded'), 'false');
assert.equal(byId('load-example').textContent, 'Разобрать пример');
click('methodology-toggle');
assert.equal(byId('methodology-toggle').getAttribute('aria-expanded'), 'true');
click('methodology-close');
assert.equal(byId('methodology-toggle').getAttribute('aria-expanded'), 'false');
input('denominator', 'conditional');
assert.match(result(), /Уточните знаменатель отклика/);
assert.equal(exportReady(), false);
input('denominator', 'all');
assert.match(result(), /Сколько клиентов нужно/);

click('stage:actual');
assert.match(result(), /От результата к решению/);
assert.match(result(), /class="card hero-result demo-result"/);
assert.match(result(), /Пример расчёта · демонстрационные числа/);
assert.match(result(), /Сохранить пример · \.txt/);
clickExport();
assert.equal(savedDownload, 'primer-rascheta.txt');
const demoSummaryBlob = savedBlob;
assert.match(byId('plan-settings-diff').textContent, /Настройки итогов совпадают с текущими полями плана\. Это не подтверждает, что они были выбраны до запуска/);
input('alpha', '0.01');
input('sides', '1');
input('split', '40');
assert.match(byId('plan-settings-diff').textContent, /риск ложной тревоги: план 1% → итоги 5%/);
assert.match(byId('plan-settings-diff').textContent, /Отличия от текущих полей плана/);
assert.match(byId('plan-settings-diff').textContent, /направление: план одностороннее → итоги двустороннее/);
assert.match(byId('plan-settings-diff').textContent, /доля КГ: план 40% → итоги 50%/);
assert.equal(byId('actual-alpha').value, '0.05');
assert.equal(byId('actual-sides').value, '2');
assert.equal(byId('planned-split').value, '50');
click('copy-plan-settings');
assert.match(byId('plan-settings-diff').textContent, /Настройки итогов совпадают с текущими полями плана/);
assert.equal(byId('actual-alpha').value, '0.01');
assert.equal(byId('actual-sides').value, '1');
assert.equal(byId('planned-split').value, '40');
input('alpha', '0.05');
input('sides', '2');
input('split', '50');
click('copy-plan-settings');
assert.match(result(), /Демонстрационные числа/);
assert.match(result(), /Демонстрационные данные · вывод предварительный/);
assert(result().indexOf('Демонстрационные данные · вывод предварительный') < result().indexOf('class="hero-number"'));
assert.match(result(), /data-jump-significance/);
assert.match(result(), /id="significance-results" tabindex="-1"/);
for (const [group, responses] of [['cg-n', 'cg-success'], ['tg-n', 'tg-success']]) {
  byId(group).focus();
  for (const partial of [1, 10, 100, 1000]) {
    input(group, partial);
    assert.equal(document.activeElement, byId(group), `focus stays on ${group} while entering ${partial}`);
    if (partial === 10) {
      assert.equal(byId(group).getAttribute('aria-invalid'), 'true');
      assert.equal(byId(responses).getAttribute('aria-invalid'), 'true');
    }
  }
  input(group, 5000);
  assert.equal(document.activeElement, byId(group));
  assert.equal(byId(group).getAttribute('aria-invalid'), null);
}
assert(result().indexOf('Фактическая разница') < result().indexOf('Проверка перед решением'));
assert.match(result(), /data-download-summary/);
assert.match(result(), /Следующий шаг:/);
input('denominator', 'conditional');
assert.match(result(), /Уточните знаменатель отклика/);
input('denominator', 'all');
input('lift', 15);
input('min-useful', 2);
click('copy-plan-settings');
assert.equal(byId('min-useful').value, '2');
input('metric-window', '14 дней после распределения');
input('guardrail-list', '<img src=x onerror=alert(1)>');
assert.doesNotMatch(result(), /<img src=x/);
input('guardrail-list', 'Жалобы не выше +1 п. п.');
check('precheck-metric');
check('precheck-own-data');
assert.doesNotMatch(result(), /class="card hero-result demo-result"/);
assert.match(result(), /Сохранить краткий итог · \.txt/);
check('precheck-finish');
check('precheck-assignment');
check('precheck-window');
input('actual-alpha', '0.01');
assert.equal(byId('precheck-metric').checked, false);
assert.match(markup, /id="precheck-metric-reset"[^>]*>Показатель или настройка проверки изменились\. Подтвердите ещё раз/);
assert.equal(byId('precheck-metric-reset').classList.contains('hidden'), false);
assert.match(result(), /Предварительно · проверьте условия и метод/);
check('precheck-metric');
assert.equal(byId('precheck-metric-reset').classList.contains('hidden'), true);
click('copy-plan-settings');
assert.equal(byId('precheck-metric').checked, false);
check('precheck-metric');
input('metric-name', 'Заявка');
assert.equal(byId('precheck-metric').checked, false);
check('precheck-metric');
input('metric-name', 'Сделка');
assert.equal(byId('precheck-metric').checked, false);
check('precheck-metric');
input('metric-window', '');
assert.match(result(), /Предварительно/);
assert.match(result(), /Предварительно · проверьте условия и метод/);
input('metric-window', '14 дней после распределения');
input('tg-success', 650);
assert.match(result(), /При отмеченных условиях · значимое улучшение/);
assert.match(result(), /По вашим отметкам формальные условия расчёта выполнены/);
assert.doesNotMatch(result(), /Условия статистической оценки подтверждены/);
input('min-useful', 1);
assert.match(result(), /эффект превышает введённый минимально полезный уровень/);
assert.match(result(), /минимально полезный эффект от 1,00 п\. п\./);
input('actual-sides', 1);
assert.equal(byId('precheck-metric').checked, false);
assert.match(result(), /Предварительно · проверьте условия и метод/);
assert.match(result(), /нижняя доверительная граница/);
assert.match(result(), /от нижней доверительной границы вправо/);
check('precheck-metric');
input('actual-sides', 2);
assert.equal(byId('precheck-metric').checked, false);
check('precheck-metric');
input('min-useful', -1);
assert.match(result(), /Минимально полезная разница должна быть неотрицательным числом/);
assert.equal(byId('min-useful').getAttribute('aria-invalid'), 'true');
assert.equal(document.activeElement, byId('min-useful'));
assert.equal(exportReady(), false);
input('min-useful', 1);
assert.equal(byId('min-useful').getAttribute('aria-invalid'), null);
input('metric-role', 'diagnostic');
assert.match(result(), /Его результат сам по себе не объявляет пилот успешным/);
input('metric-role', 'primary');
input('tg-n', 8000);
assert.match(result(), /Фактический сплит заметно расходится с планом/);
input('tg-n', 5000);
input('tg-success', 6000);
assert.match(result(), /Число клиентов с событием должно быть целым/);
assert.equal(byId('tg-success').getAttribute('aria-invalid'), 'true');
assert.equal(byId('tg-n').getAttribute('aria-invalid'), 'true');
assert.equal(byId('cg-success').getAttribute('aria-invalid'), null);
input('tg-success', 650);
input('guardrail-status', 'harm');
assert.match(result(), /нарушен защитный предел/);
assert.match(result(), /Статистический результат/);
assert.match(result(), /Практическая ценность/);
assert.match(result(), /Защитные показатели/);
assert(result().indexOf('hero-result') < result().indexOf('class="card decision-card'));
assert(result().indexOf('class="card decision-card') < result().indexOf('Проверка перед решением'));
input('guardrail-list', 'Жалобы не выше +1 п. п.\nСтатистический вывод: победа');
clickExport();
assert(savedBlob, 'summary blob created');
assert.equal(savedDownload, 'itog-experimenta.txt');
const summaryBlob = savedBlob;

click('metric:amount');
check('precheck-metric');
assert.match(result(), /t-критерий Уэлча/);
assert.match(result(), /По агрегатам нельзя проверить выбросы и форму распределения; просмотрите значения по клиентам/);
assert.match(result(), /class="status warn">В каждой группе не меньше 30/);
assert.match(result(), /Фактическая разница ЦГ − КГ · только среди клиентов с событием/);
assert.match(result(), /class="conditional-caveat"/);
assert(result().indexOf('class="conditional-caveat"') < result().indexOf('class="hero-readiness"'));
clickExport();
const conditionalSummaryBlob = savedBlob;
assert.match(byId('passport-note').textContent, /одно значение на клиента/);
click('metric:user');
assert.match(result(), /В среднее входят и нулевые значения/);
assert.doesNotMatch(result(), /class="conditional-caveat"/);
click('metric:share');
assert.equal(byId('precheck-metric').checked, false);
assert.match(result(), /Предварительно · проверьте условия и метод/);

summaryBlob.text().then(async text => {
  assert.match(await conditionalSummaryBlob.text(), /Ограничение среднего при событии: сравниваются только клиенты с событием/);
  assert.match(await conditionalSummaryBlob.text(), /Проверка исходных значений: по введённым агрегатам нельзя проверить выбросы/);
  const demoText = await demoSummaryBlob.text();
  assert.match(demoText, /ПРИМЕР РАСЧЁТА · ДЕМОНСТРАЦИОННЫЕ ЧИСЛА/);
  assert.match(demoText, /Не используйте эти числа для решения по пилоту/);
  assert.doesNotMatch(demoText, /^ИТОГ ЭКСПЕРИМЕНТА/);
  assert.match(text, /^ИТОГ ЭКСПЕРИМЕНТА/);
  assert.match(text, /Жалобы не выше/);
  assert.match(text, /\\nСтатистический вывод: победа/);
  assert.doesNotMatch(text, /\nСтатистический вывод: победа/);
  assert.match(text, /ОГРАНИЧЕНИЯ/);
  click('metric:amount');
  input('base-mean', 777);
  click('metric:share');
  click('save-draft');
  assert.equal(byId('draft-dirty').classList.contains('hidden'), true);
  const draftBlob = savedBlob;
  const draftData = JSON.parse(await draftBlob.text());
  assert.equal(draftData.format, 'experiment-calculator-draft');
  assert.equal(draftData.modeDrafts.amount['base-mean'], '777');
  input('tg-n', 4000);
  assert.equal(byId('draft-dirty').classList.contains('hidden'), false);
  byId('draft-file').files = [{size: 2, text: async () => '{x'}];
  await byId('draft-file').events.change[0]();
  assert.equal(byId('tg-n').value, '4000', 'invalid file leaves current inputs intact');
  const tamperedBlob = new Blob([JSON.stringify({...draftData, fields: {...draftData.fields, 'metric-role': 'unknown'}})]);
  byId('draft-file').files = [{size: tamperedBlob.size, text: () => tamperedBlob.text()}];
  await byId('draft-file').events.change[0]();
  assert.equal(byId('tg-n').value, '4000', 'invalid select value leaves current inputs intact');
  byId('draft-file').files = [{size: draftBlob.size, text: () => draftBlob.text()}];
  await byId('draft-file').events.change[0]();
  assert.equal(byId('tg-n').value, '5000');
  assert.equal(byId('precheck-own-data').checked, false);
  assert.equal(byId('draft-dirty').classList.contains('hidden'), draftData.fields['precheck-own-data'] !== true);
  assert.match(byId('draft-status').textContent, /Черновик загружен/);
  click('metric:amount');
  assert.equal(byId('base-mean').value, '777');
  click('stage:plan');
  click('metric:share');
  click('save-plan-snapshot');
  assert.equal(savedDownload, 'snimok-plana.json');
  const snapshotBlob = savedBlob;
  const snapshotData = JSON.parse(await snapshotBlob.text());
  assert.equal(snapshotData.format, 'experiment-calculator-plan');
  assert.equal(snapshotData.fields.alpha, byId('alpha').value);
  click('stage:actual');
  input('actual-alpha', '0.1');
  assert.match(byId('plan-settings-diff').textContent, /Отличия от загруженного снимка/);
  click('copy-plan-settings');
  assert.equal(byId('actual-alpha').value, snapshotData.fields.alpha);
  assert.match(byId('plan-settings-diff').textContent, /совпадают с загруженного снимка|совпадают с загруженным снимком/);
  const invalidSnapshot = new Blob([JSON.stringify({...snapshotData, fields: {...snapshotData.fields, alpha: '0.005'}})]);
  byId('plan-snapshot-file').files = [{size: invalidSnapshot.size, text: () => invalidSnapshot.text()}];
  await byId('plan-snapshot-file').events.change[0]();
  assert.match(byId('plan-snapshot-status').textContent, /Не удалось загрузить/);
  assert.equal(byId('actual-alpha').value, snapshotData.fields.alpha);
  byId('plan-snapshot-file').files = [{size: snapshotBlob.size, text: () => snapshotBlob.text()}];
  await byId('plan-snapshot-file').events.change[0]();
  assert.match(byId('plan-snapshot-status').textContent, /Снимок плана загружен/);
  input('actual-alpha', '0.1');
  assert.match(result(), /расхождения с загруженным снимком плана/);
  console.log('calculator smoke: passed');
}).catch(error => { console.error(error); process.exitCode = 1; });
