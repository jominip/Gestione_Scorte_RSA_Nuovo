/**
 * src/distributionAlerts.js
 * Logica di calcolo distribuzione e avvisi per reparto RSA
 * Piani di degenza: PT, 1, 2, 3
 * Magazzino / Scorta centrale: PL
 */

import { calcolaFabbisognoDaTerapie } from './calcScorte';
import { formattaNomeStandard } from './medicationMapping';
import { categoriaSpeciale, isTopico } from './lib/topici';
import {
  getGruppiSinonimiUnificati,
  testoSembraCombinato,
  trovaFormulazioneProntuario,
} from './lib/prontuarioSync';

const STORAGE_KEY_OVERRIDES = 'fabbisogno_manual_overrides_v1';

const normDosaggioConfronto = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/(\d)\.(\d{3})(?!\d)/g, '$1$2')
    .replace(/\s+/g, '')
    .replace(/,/g, '.')
    .replace(/u\.?i\.?/g, 'ui');

const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const estraiTokensNome = (raw) =>
  String(raw || '')
    .toLowerCase()
    .split(/[\/(),]/)
    .map((t) => t.trim())
    .filter((t) => t && t !== '—' && t.length >= 3);

function leggiManualOverrides() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_OVERRIDES);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function trovaOverridePackSize(med, manualOverrides) {
  if (!manualOverrides || typeof manualOverrides !== 'object') return 0;
  const tokensPa = estraiTokensNome(med.active_ingredient);
  const tokensNc = estraiTokensNome(med.commercial_name);
  const tokensTutti = [...tokensPa, ...tokensNc];
  if (tokensTutti.length === 0) return 0;

  const dosRaw = String(med.dosage || '').trim();
  const dosClean = dosRaw && dosRaw !== '—' ? normDosaggioConfronto(dosRaw) : '';
  const dosRegex = dosClean
    ? new RegExp(`(^|[^0-9.])${escapeRx(dosClean)}(?![0-9/])`, 'i')
    : null;

  for (const [k, ov] of Object.entries(manualOverrides)) {
    const pk = Number(ov?.packSize || 0);
    if (pk <= 0) continue;
    const kLow = k.toLowerCase();
    const matchNome = tokensTutti.some((t) => kLow.includes(t));
    if (!matchNome) continue;
    if (dosRegex && !dosRegex.test(normDosaggioConfronto(kLow))) continue;
    return pk;
  }
  return 0;
}

function getPackSizePerArmadio(med, unita, manualOverrides) {
  const overridePack = trovaOverridePackSize(med, manualOverrides);
  if (overridePack > 0) return overridePack;

  const info = `${med.active_ingredient || ''} ${med.commercial_name || ''} ${med.item_type || ''}`.toLowerCase();
  const unitLower = String(unita || '').toLowerCase();
  if (
    unitLower === 'confez' ||
    /gocce|gtt|sciropp|collir|oftalm|crema|pomata|unguento|\bgel\b|spray|inalat|respimat|aerosol|puff|clism|lattulosio|lattulac|portolac|duphalac|laevolac/i.test(info)
  ) {
    return 1;
  }
  const pSize = Number(med.pack_size || med.pezzi_confezione || 0);
  if (pSize > 1) return pSize;
  const formProntuario = trovaFormulazioneProntuario({
    prontuarioKey: med.prontuario_key,
    principioAttivo: med.active_ingredient || '',
    nomeCommerciale: med.commercial_name && med.commercial_name !== '—' ? med.commercial_name : '',
    dosaggio: med.dosage && med.dosage !== '—' ? med.dosage : '',
    itemType: med.item_type || '',
  });
  const packProntuario = Number(formProntuario?.packSize || 0);
  if (Number.isFinite(packProntuario) && packProntuario > 0) return packProntuario;
  if (unitLower === 'fl') return 1;
  if (unitLower === 'penne' || /insulina|lantus|humalog|novorapid|tresiba|toujeo|abasaglar|fiasp|apidra|levemir|solostar/i.test(info)) return 5;
  if (/clexane|enoxaparina|seledie|fraxiparina/i.test(info)) return /6000|8000|10000/.test(info) ? 10 : 6;
  if (/dobetin|cianocobalamina/i.test(info) || unitLower === 'fiale' || /fial/i.test(info)) return 5;
  if (/exelon|rivastigmin|deponit|epinitril|adesitrin|nitroglic/i.test(info)) return 30;
  if (/butrans/i.test(info)) return 4;
  if (/fentanil|buprenorfina|transtec|matrifen|cerott/i.test(info) || unitLower === 'cer') return 5;
  return 30;
}

const STORAGE_KEY_CONFERMA = 'rsa_distribuzione_ack_v1';

/**
 * Verifica se l'avviso è stato già confermato dall'utente per il ciclo corrente.
 * Ritorna false (quindi l'avviso RESTA VISIBILE) finché non si clicca OK.
 */
export function getStatoConfermaDistribuzione() {
  try {
    const salvato = localStorage.getItem(STORAGE_KEY_CONFERMA);
    if (!salvato) return false;

    const { ciclo } = JSON.parse(salvato);
    const oggi = new Date();
    const cicloCorrente = `${oggi.getFullYear()}-${oggi.getMonth() + 1}-${oggi.getDate() <= 15 ? 'Q1' : 'Q2'}`;

    return ciclo === cicloCorrente;
  } catch (e) {
    return false;
  }
}

/**
 * Salva la conferma manuale quando l'utente clicca su "✓ Ho preso visione / OK"
 */
export function salvaConfermaDistribuzione() {
  try {
    const oggi = new Date();
    const cicloCorrente = `${oggi.getFullYear()}-${oggi.getMonth() + 1}-${oggi.getDate() <= 15 ? 'Q1' : 'Q2'}`;
    const payload = {
      timestamp: oggi.toISOString(),
      ciclo: cicloCorrente
    };
    localStorage.setItem(STORAGE_KEY_CONFERMA, JSON.stringify(payload));
  } catch (e) {
    console.error('Errore nel salvataggio conferma distribuzione:', e);
  }
}

// Parser sicuro per dosaggi frazionati (1/2, 1/4), decimali (0,5) e orari
function parseQuantitaDose(raw) {
  if (typeof raw === 'number' && !isNaN(raw) && raw > 0) return raw;
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return 1;
  if (/^\d{1,2}:\d{2}$/.test(s)) return 1;
  const mFrac = /^(\d+)\s*\/\s*(\d+)/.exec(s);
  if (mFrac) {
    const num = parseInt(mFrac[1], 10);
    const den = parseInt(mFrac[2], 10);
    if (den > 0 && num > 0) return Math.round((num / den) * 100) / 100;
  }
  const mNum = /^(\d+(?:[.,]\d+)?)/.exec(s);
  if (mNum) {
    const val = parseFloat(mNum[1].replace(',', '.'));
    if (isFinite(val) && val > 0) return Math.round(val * 100) / 100;
  }
  return 1;
}

const SINONIMI_ALERT_RSA = [
  ['furosemide', 'lasix'],
  ['carvedilolo', 'dilatrend'],
  ['bisoprololo', 'congescor', 'sequacor', 'cardicor'],
  ['nebivololo', 'lobivon'],
  ['amlodipina', 'norvasc'],
  ['ramipril', 'triatec'],
  ['irbesartan', 'aprovel', 'karvea'],
  ['valsartan', 'tareg', 'rixil'],
  ['losartan', 'lortaan'],
  ['olmesartan', 'olmetec'],
  ['perindopril', 'coversyl', 'procaptan'],
  ['enalapril', 'enapren'],
  ['lisinopril', 'zestril'],
  ['potassio cloruro', 'kcl', 'kcl-retard', 'lentok'],
  ['levetiracetam', 'keppra'],
  ['lamotrigina', 'lamictal'],
  ['topiramato', 'topamax'],
  ['acido valproico', 'sodio valproato', 'valproato', 'depakin'],
  ['carbamazepina', 'tegretol'],
  ['pregabalin', 'lyrica'],
  ['pantoprazolo', 'pantorc', 'peptazol', 'pantopan'],
  ['omeprazolo', 'omeprazen', 'losec', 'mepral', 'antra'],
  ['lansoprazolo', 'lansox', 'limpidex'],
  ['esomeprazolo', 'lucen', 'nexium', 'esopral'],
  ['metformina', 'glucophage', 'metforal', 'zuglimet', 'slowmet', 'metbay'],
  ['acido acetilsalicilico', 'acetilsalicilico', 'cardioaspirin', 'ascriptin'],
  ['clopidogrel', 'plavix'],
  ['warfarin', 'coumadin'],
  ['apixaban', 'eliquis'],
  ['rivaroxaban', 'xarelto'],
  ['dabigatran', 'pradaxa'],
  ['edoxaban', 'lixiana'],
  ['enoxaparina', 'clexane'],
  ['colecalciferolo', 'vitamina d', 'dibase'],
  ['cianocobalamina', 'dobetin'],
  ['acido alendronico', 'alendronato', 'fosamax'],
  ['bisacodile', 'dulcolax'],
  ['macrogol', 'movicol', 'regolint', 'molaxole', 'paxabel'],
  ['lattulosio', 'lattulac', 'portolac', 'duphalac', 'laevolac'],
  ['aloperidolo', 'haldol', 'serenase'],
  ['clozapina', 'leponex'],
  ['baclofene', 'lioresal'],
  ['lorazepam', 'tavor'],
  ['alprazolam', 'xanax', 'frontal'],
  ['delorazepam', 'en'],
  ['lormetazepam', 'minias', 'luzul'],
  ['bromazepam', 'lexotan'],
  ['diazepam', 'valium', 'tranquirit', 'ansiolin'],
  ['clonazepam', 'rivotril'],
  ['quetiapina', 'seroquel'],
  ['olanzapina', 'zyprexa'],
  ['risperidone', 'risperdal'],
  ['promazina', 'talofen'],
  ['trazodone', 'trittico'],
  ['mirtazapina', 'remeron'],
  ['sertralina', 'zoloft'],
  ['escitalopram', 'cipralex', 'entact'],
  ['paroxetina', 'sereupin', 'daparox', 'eutimil'],
  ['duloxetina', 'cymbalta', 'xeristar'],
  ['venlafaxina', 'efexor', 'faxine'],
  ['memantina', 'ebixa'],
  ['donepezil', 'aricept'],
  ['rivastigmina', 'exelon'],
  ['biperidene', 'akineton'],
  ['paracetamolo', 'tachipirina'],
  ['atorvastatina', 'torvast', 'totalip'],
  ['rosuvastatina', 'crestor', 'provisacor'],
  ['simvastatina', 'sivastin', 'zocor'],
  ['levotiroxina', 'eutirox', 'tirosint'],
  ['allopurinolo', 'zyloric', 'allurit'],
  ['tamsulosina', 'omnic', 'pradif'],
  ['betametasone', 'bentelan'],
  ['desametasone', 'soldesam'],
  ['prednisone', 'deltacortene'],
  ['metilprednisolone', 'urbason', 'medrol'],
];

const gruppiMetaCache = new WeakMap();
const fabbisognoResCache = new WeakMap();
const attiviResCache = new WeakMap();

function getOggiKey() {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function getGruppiSinonimoMeta() {
  const gruppi = getGruppiSinonimiUnificati(SINONIMI_ALERT_RSA);
  if (!Array.isArray(gruppi) || gruppi.length === 0) return [];
  const cached = gruppiMetaCache.get(gruppi);
  if (cached) return cached;

  const meta = gruppi.map((gruppo) => {
    const gruppoCombinato = gruppo.some(
      (term) => term.includes('+') || testoSembraCombinato(term)
    );
    const terms = [];
    for (const term of gruppo) {
      if (!term) continue;
      terms.push({
        raw: term,
        rx:
          term.length <= 3
            ? new RegExp(`(^|[^a-z0-9])${escapeRx(term)}(?![a-z0-9])`, 'i')
            : null,
      });
    }
    return { gruppoCombinato, terms };
  });

  gruppiMetaCache.set(gruppi, meta);
  return meta;
}

function matchTermCompilato(termObj, testo) {
  if (!testo) return false;
  return termObj.rx ? termObj.rx.test(testo) : testo.includes(termObj.raw);
}

function preparaGruppiSinonimoPerMed(med, gruppiMeta) {
  if (!gruppiMeta || gruppiMeta.length === 0) return [];
  const paRaw = String(med.active_ingredient || '');
  const ncRaw = String(med.commercial_name || '');
  const testoMed = `${paRaw} ${ncRaw}`.toLowerCase();
  const medCombinato =
    paRaw.includes('+') ||
    testoSembraCombinato(paRaw) ||
    testoSembraCombinato(ncRaw);

  const matched = [];
  for (const g of gruppiMeta) {
    if (medCombinato && !g.gruppoCombinato) continue;
    if (g.terms.some((t) => matchTermCompilato(t, testoMed))) {
      matched.push(g);
    }
  }
  return matched;
}

function matchGruppiPrecalcolati(gruppiMed, chiaveLow, chiaveCombinata) {
  if (!gruppiMed || gruppiMed.length === 0) return false;
  for (const g of gruppiMed) {
    if (chiaveCombinata && !g.gruppoCombinato) continue;
    if (g.terms.some((t) => matchTermCompilato(t, chiaveLow))) return true;
  }
  return false;
}

function preparaVociFabbisognoMeta(fabbisogno) {
  return Object.entries(fabbisogno).map(([chiave, val]) => {
    const chUp = chiave.toUpperCase();
    const chLow = chiave.toLowerCase();
    return {
      chiave,
      val,
      chUp,
      chLow,
      chDosNorm: normDosaggioConfronto(chLow),
      chiaveCombinata: chLow.includes('+') || testoSembraCombinato(chLow),
    };
  });
}

function getFabbisognoCached(resData) {
  const oggiKey = getOggiKey();
  if (resData && typeof resData === 'object') {
    const cached = fabbisognoResCache.get(resData);
    if (cached && cached.dateKey === oggiKey) {
      return cached.fabbisogno;
    }
  }
  const terapieEstratte = estraiTerapieDaAppwrite(resData);
  const fabbisogno = calcolaFabbisognoDaTerapie(terapieEstratte);
  if (resData && typeof resData === 'object') {
    fabbisognoResCache.set(resData, { dateKey: oggiKey, fabbisogno });
  }
  return fabbisogno;
}

function getFarmaciAttiviCached(resData) {
  const oggiKey = getOggiKey();
  if (resData && typeof resData === 'object') {
    const cached = attiviResCache.get(resData);
    if (cached && cached.dateKey === oggiKey) {
      return cached.attivi;
    }
  }
  const attivi = raccogliFarmaciAttiviTutti(resData);
  if (resData && typeof resData === 'object') {
    attiviResCache.set(resData, { dateKey: oggiKey, attivi });
  }
  return attivi;
}

function matchSinonimoAlert(med, chiaveLow) {
  const gruppiMeta = getGruppiSinonimoMeta();
  const gruppiMed = preparaGruppiSinonimoPerMed(med, gruppiMeta);
  const chiaveCombinata =
    chiaveLow.includes('+') || testoSembraCombinato(chiaveLow);
  return matchGruppiPrecalcolati(gruppiMed, chiaveLow, chiaveCombinata);
}

function estraiGiorniSettimana31(testo) {
  const t = String(testo || '').toLowerCase();
  const giorni = new Set();
  const completi = [
    [1, /\bluned[iì]\b/i],
    [2, /\bmarted[iì]\b/i],
    [3, /\bmercoled[iì]\b/i],
    [4, /\bgioved[iì]\b/i],
    [5, /\bvenerd[iì]\b/i],
    [6, /\bsabato\b/i],
    [0, /\bdomenica\b/i],
  ];
  completi.forEach(([idx, rx]) => {
    if (rx.test(t)) giorni.add(idx);
  });
  const abbrev = [
    [1, /\blun\.?\b/i],
    [2, /\bmar\.?\b/i],
    [3, /\bmer\.?\b/i],
    [4, /\bgio\.?\b/i],
    [5, /\bven\.?\b/i],
    [6, /\bsab\.?\b/i],
    [0, /\bdom\.?\b/i],
  ];
  const parentesi = t.match(/\(([^)]+)\)/g) || [];
  parentesi.forEach((bl) => {
    abbrev.forEach(([idx, rx]) => {
      if (rx.test(bl)) giorni.add(idx);
    });
  });
  abbrev.forEach(([idx, rx]) => {
    const rxC = new RegExp(`\\b(?:ogni|il|di|e|dal|al)\\s+${rx.source.replace(/^\\b/, '')}`, 'i');
    if (rxC.test(t)) giorni.add(idx);
  });
  return giorni;
}

function contaGiorniSettimana31(targetDayIndices) {
  if (!targetDayIndices || targetDayIndices.size === 0) return 0;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  let count = 0;
  for (let i = 0; i < 31; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    if (targetDayIndices.has(d.getDay())) count++;
  }
  return count;
}

// Logica di calcolo posologia (allineata per ACC e NON ACC)
function calcolaDoseFarmaco(item) {
  const nome = (item.n || '').trim();
  const nomeUpper = nome.toUpperCase();
  const noteExtra = String(item.note || item.nt || item.posologia || '').trim();
  const testoFreq = `${nome.toLowerCase()} ${noteExtra.toLowerCase()}`.trim();
  const qNum = parseQuantitaDose(item.q);
  const fr = (item.fr || '').toLowerCase();

  if (/FORTIMEL|ENTERALE|NUTRISON|FRESUBIN|NUTRIDRINK|CUBITAN|MERITENE|DIASIP|RESOURCE|ENSURE|SONDINO/.test(nomeUpper)) return null;

  if (/insulina|lantus|novorapid|humalog|toujeo|tresiba|abasaglar|fiasp|apidra|levemir|solostar|flexpen|kwikpen/i.test(nome)) {
    const uiGiorno = qNum > 0 ? qNum : 10;
    const uiMese = uiGiorno * 31;
    const penne = Math.max(1, Math.ceil(uiMese / 300));
    return { quantita_31gg: penne, unita: 'penne' };
  }

  const isPluriMensile =
    /ogni\s*(?:[2-9]|1[0-2])\s*mes[ei]|bimestr|trimestr|quadrimestr|semestr|annual|ogni\s*(?:60|90|120|180|365)\s*(?:gg|giorn)|1\s*(?:v\.?|volta)\s*(?:all['\s]*anno|\/anno)/i.test(testoFreq) ||
    (typeof item.ev === 'number' && item.ev >= 60);
  if (isPluriMensile) {
    const isFialaOFlacone = /\d*\s*(?:fl|flac|fial|sir|siring)\b|fiale?|flacone?/i.test(nome);
    return { quantita_31gg: 1, unita: isFialaOFlacone ? 'fl' : 'cp' };
  }

  const giorniSettTesto = estraiGiorniSettimana31(testoFreq);
  const isSettimanale = /settiman|1\s*v.*sett|ogni\s*7/i.test(testoFreq) || giorniSettTesto.size === 1 || fr === 's1';

  if (/dibase|colecalciferolo|vitamina\s*d/i.test(nome)) {
    if (/gtt|gocce/i.test(nome)) return { quantita_31gg: 1, unita: 'fl' };
    if (giorniSettTesto.size > 0) return { quantita_31gg: contaGiorniSettimana31(giorniSettTesto), unita: 'fl' };
    if (isSettimanale) return { quantita_31gg: contaGiorniSettimana31(new Set([1])), unita: 'fl' };
    if (/quindic|2\s*v.*mese|ogni\s*15|ogni\s*2\s*sett/i.test(testoFreq) || fr === 'm2') return { quantita_31gg: 2, unita: 'fl' };
    if (/mensil|1\s*v.*mese/i.test(testoFreq) || fr === 'm1') return { quantita_31gg: 1, unita: 'fl' };
    return { quantita_31gg: 1, unita: 'fl' };
  }

  if (/dobetin|cianocobalamina|vitamina\s*b12/i.test(nome)) {
    if (giorniSettTesto.size > 0) return { quantita_31gg: contaGiorniSettimana31(giorniSettTesto), unita: 'fiale' };
    if (isSettimanale) return { quantita_31gg: contaGiorniSettimana31(new Set([1])), unita: 'fiale' };
    if (/quindic|2\s*v.*mese|ogni\s*15|ogni\s*2\s*sett/i.test(testoFreq) || fr === 'm2') return { quantita_31gg: 2, unita: 'fiale' };
    if (/mensil|1\s*v.*mese/i.test(testoFreq) || fr === 'm1') return { quantita_31gg: 1, unita: 'fiale' };
    return { quantita_31gg: 4, unita: 'fiale' };
  }

  if (/clexane|enoxaparina|seledie|fraxiparina|innohep/i.test(nome)) {
    const fialeGiorno = (qNum > 2) ? 1 : (qNum || 1);
    return { quantita_31gg: fialeGiorno * 31, unita: 'fiale' };
  }

  if (/cerott|cer\b|transderm|fentanil|fentanyl|matrifen|durogesic|transtec|butrans|catapresan|exelon|rivastigmin|deponit|epinitril|adesitrin/i.test(nome)) {
    if (giorniSettTesto.size > 0) return { quantita_31gg: contaGiorniSettimana31(giorniSettTesto), unita: 'cer' };
    if (isSettimanale || /butrans|catapresan|ogni\s*7\s*giorn/i.test(testoFreq)) {
      return { quantita_31gg: contaGiorniSettimana31(new Set([1])), unita: 'cer' };
    }
    if (/72\s*h|3\s*giorn|ogni\s*3|ogni\s*72/i.test(testoFreq) || fr === 'm10' || fr === 't3' || /fentanil|fentanyl|matrifen|durogesic|transtec/i.test(nome)) {
      return { quantita_31gg: 10, unita: 'cer' };
    }
    const cerGiorno = qNum > 2 ? 1 : (qNum || 1);
    return { quantita_31gg: cerGiorno * 31, unita: 'cer' };
  }

  if (/lattulosio|lattulac|portolac|duphalac|laevolac/i.test(nome) && !/bust|sachet|polv/i.test(nome)) {
    const flaconi = qNum >= 5 ? Math.max(1, Math.ceil((qNum * 31) / 200)) : 1;
    return { quantita_31gg: flaconi, unita: 'fl' };
  }

  if (/gtt|gocce|puff|spray|inalat|respimat|aerosol|\bneb\.?(?:\s|$)|\bcoll(?:\.|\b)|collir|oftalm|crema|pomata|\bpom\.?(?:\s|$)|unguento|\bung\.?(?:\s|$)|\bgel\b|clism|microclism|peretta|sciropp|\bsci\.?(?:\s|$)|\bscir\.?(?:\s|$)|\bsoluz|\bsol\.(?:\s|$)|\bsosp/i.test(nome)) {
    return { quantita_31gg: 1, unita: 'confez' };
  }

  if (fr === 'm1' || /1\s*volta\s*al\s*mese/i.test(testoFreq)) {
    return { quantita_31gg: 1, unita: 'pz' };
  }

  const calcolaGiorni31 = () => {
    if (typeof item.gs === 'string' && /^[01]{7}$/.test(item.gs)) {
      const mappaBitDay = [1, 2, 3, 4, 5, 6, 0];
      const gSet = new Set();
      for (let i = 0; i < 7; i++) {
        if (item.gs[i] === '1') gSet.add(mappaBitDay[i]);
      }
      return gSet.size > 0 ? contaGiorniSettimana31(gSet) : 0;
    }
    if (typeof item.ev === 'number' && item.ev > 0) {
      return Math.ceil(31 / item.ev);
    }
    if (Array.isArray(item.gd) && item.gd.length > 0) {
      return item.gd.length;
    }
    if (typeof item.vm === 'number' && item.vm > 0) {
      return item.vm;
    }
    if (fr === 'alt' || fr === 'g2') return Math.ceil(31 / 2);
    if (fr === 'g3' || fr === 'h72') return Math.ceil(31 / 3);
    if (fr === 's1' || fr === 'g7') return contaGiorniSettimana31(new Set([1]));
    if (fr === 's2') return Math.ceil((2 * 31) / 7);
    if (fr === 'm2') return 2;

    if (/gg\s*altern|giorni\s*altern|1\s*giorno\s*s[iì]\s*e\s*1\s*no|ogni\s*2\s*giorn/i.test(testoFreq)) return Math.ceil(31 / 2);
    if (/ogni\s*72\s*or/i.test(testoFreq)) return Math.ceil(31 / 3);
    const mOgniNGg = /\bogni\s*(\d{1,2})\s*(?:gg|giorn[io]?)\b/i.exec(testoFreq);
    if (mOgniNGg) {
      const step = parseInt(mOgniNGg[1], 10);
      if (step === 15) return 2;
      if (step === 30 || step === 31) return 1;
      if (step > 0) return Math.ceil(31 / step);
    }
    if (/quindic|ogni\s*2\s*sett/i.test(testoFreq)) return 2;
    if (/ogni\s*mese|mensil|1\s*(?:v\.?|volta)\s*(?:al|\/)\s*mese/i.test(testoFreq)) return 1;

    if (/dal\s*lun(?:ed[iì])?\s*al\s*mar/i.test(testoFreq)) return Math.ceil((2 * 31) / 7);
    if (/dal\s*lun(?:ed[iì])?\s*al\s*mer/i.test(testoFreq)) return Math.ceil((3 * 31) / 7);
    if (/dal\s*lun(?:ed[iì])?\s*al\s*gio/i.test(testoFreq)) return Math.ceil((4 * 31) / 7);
    if (/dal\s*lun(?:ed[iì])?\s*al\s*ven/i.test(testoFreq)) return Math.ceil((5 * 31) / 7);
    if (/dal\s*lun(?:ed[iì])?\s*al\s*sab/i.test(testoFreq)) return Math.ceil((6 * 31) / 7);
    if (/dal\s*ven(?:erd[iì])?\s*al\s*dom/i.test(testoFreq)) return Math.ceil((3 * 31) / 7);

    if (giorniSettTesto.size > 0 && giorniSettTesto.size <= 6) {
      return contaGiorniSettimana31(giorniSettTesto);
    }

    const mSett = /\b([1-7])\s*(?:gg|giorni|volte|v\.?)\s*(?:a(?:lla)?|\/|x)\s*sett/i.exec(testoFreq);
    if (mSett) {
      const nVolte = parseInt(mSett[1], 10);
      if (nVolte === 1) return contaGiorniSettimana31(new Set([1]));
      return Math.ceil((nVolte * 31) / 7);
    }
    if (/settimanal/i.test(testoFreq)) return contaGiorniSettimana31(new Set([1]));

    const mMese = /\b([1-9])\s*(?:volte|v\.?)\s*(?:al|\/|x)\s*mese/i.exec(testoFreq);
    if (mMese) return parseInt(mMese[1], 10);

    return 31;
  };

  const giorni31 = calcolaGiorni31();
  if (giorni31 <= 0) return null;

  return { quantita_31gg: Math.round(qNum * giorni31 * 100) / 100, unita: 'cp' };
}

/**
 * Estrae le terapie attive dal payload Appwrite (esclude archiviati, scaduti, S.O. ed Enterali)
 */
export function estraiTerapieDaAppwrite(resData) {
  const righe = Array.isArray(resData)
    ? resData
    : (resData?.documents || (resData ? [resData] : []));

  let terapieEstratte = [];

  righe.forEach(row => {
    let rawData = row?.dati !== undefined ? row.dati : row;
    if (typeof rawData === 'string') {
      try {
        rawData = JSON.parse(rawData);
      } catch (e) {
        rawData = null;
      }
    }

    if (!rawData || typeof rawData !== 'object') return;

    const attiviSet = new Set();
    const listaDati = rawData?.liste?.listaDati || rawData?.manuali?.listaDati || {};
    if (listaDati && typeof listaDati === 'object') {
      Object.entries(listaDati).forEach(([k, v]) => {
        const nk = estraiNomeOspiteDaChiave(k);
        if (nk) attiviSet.add(nk);
        const vn = normNomeOspiteKey(v?.nome || v?.n || '');
        if (vn) attiviSet.add(vn);
      });
    }
    if (Array.isArray(rawData?.liste?.listaospiti)) {
      rawData.liste.listaospiti.forEach((o) => {
        const on = normNomeOspiteKey(o?.nome || '');
        if (on) attiviSet.add(on);
      });
    }

    const archiviatiSet = new Set();
    const archivioDati = rawData?.manuali?.archivioDati;
    if (Array.isArray(archivioDati)) {
      archivioDati.forEach((rec) => {
        if (!rec || (rec.tipo !== 'dimesso' && rec.tipo !== 'decesso')) return;
        const an = normNomeOspiteKey(rec.nome || '');
        if (an && !attiviSet.has(an)) archiviatiSet.add(an);
      });
    }

    const ospitiTrovati = [];
    const cercaOspitiProfondo = (obj, path = '') => {
      if (!obj || typeof obj !== 'object') return;
      if (obj.grid && (Array.isArray(obj.grid.f) || Array.isArray(obj.grid.r))) {
        ospitiTrovati.push({ key: path, data: obj });
        return;
      }
      Object.entries(obj).forEach(([k, v]) => {
        if (k === 'grid' || k === 'archivioDati' || k === 'archivio' || k === 'storico') return;
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          cercaOspitiProfondo(v, k);
        }
      });
    };

    cercaOspitiProfondo(rawData);

    ospitiTrovati.forEach(({ key, data: val }) => {
      const nomeOspCheck = estraiNomeOspiteDaChiave(key);
      if (nomeOspCheck && archiviatiSet.has(nomeOspCheck)) return;

      // Riconoscimento piano: supporta sia '0_NOME' (Schede RSA) che '0|NOME'
      let pianoCodice = 'PL';
      const matchPiano = key.match(/^([0-3])[_|]/) || key.match(/^([0-3])$/);
      if (matchPiano) {
        pianoCodice = matchPiano[1] === '0' ? 'PT' : matchPiano[1];
      } else if (['0', '1', '2', '3'].includes(key.charAt(0))) {
        pianoCodice = key.charAt(0) === '0' ? 'PT' : key.charAt(0);
      }

      // Rilevamento regime ACC vs NON ACC (su scheda o anagrafica centrale)
      let isAcc = false;
      const rawAcc = String(val.acc || val.a || '').trim().toUpperCase();
      if (rawAcc === 'SI' || rawAcc === 'SÌ' || rawAcc === 'ACC') {
        isAcc = true;
      } else {
        const nomeOspite = key.includes('_') ? key.split('_').slice(1).join('_').trim().toUpperCase()
          : key.includes('|') ? key.split('|').slice(1).join('|').trim().toUpperCase()
          : '';
        if (nomeOspite && rawData?.liste?.listaDati) {
          const ldMatch = Object.entries(rawData.liste.listaDati).find(([k, v]) => {
            const kUp = k.toUpperCase();
            const vNome = String(v?.nome || v?.n || '').toUpperCase();
            return kUp.includes(nomeOspite) || vNome === nomeOspite;
          });
          if (ldMatch && (ldMatch[1]?.a === 'Acc' || ldMatch[1]?.acc === 'SI' || ldMatch[1]?.acc === true)) {
            isAcc = true;
          }
        }
        if (!isAcc && nomeOspite && Array.isArray(rawData?.liste?.listaospiti)) {
          const osp = rawData.liste.listaospiti.find(o =>
            String(o?.nome || '').trim().toUpperCase() === nomeOspite
          );
          if (osp && (osp.acc === true || osp.acc === 'SI' || osp.acc === 'ACC' || osp.a === 'Acc')) {
            isAcc = true;
          }
        }
      }
      const regimeOspite = isAcc ? 'ACC' : 'NON_ACC';

      const isBandaEsclusa = (bItem) => {
        if (!bItem || bItem.k !== 'b') return false;
        if (bItem.so === 1) return true;
        const tit = String(bItem.t || '').toUpperCase();
        return /\bS\.?\s*O(?:\.|\b)|AL\s+BISOGNO|ENTERALE|FORTIMEL/i.test(tit);
      };

      let isSezioneEsclusaF = false;
      (val.grid?.f || []).forEach(item => {
        if (item.k === 'b') {
          isSezioneEsclusaF = isBandaEsclusa(item);
          return;
        }
        if (isSezioneEsclusaF) return;

        if (item.k === 'd' && item.n && item.n.trim()) {
          if (isTerapiaScaduta(item.f)) return;
          const dose = calcolaDoseFarmaco(item);
          if (dose) {
            terapieEstratte.push({
              farmaco: formattaNomeStandard(item.n),
              quantita_31gg: dose.quantita_31gg,
              unita: dose.unita,
              regime: regimeOspite,
              piano: pianoCodice
            });
          }
        }
      });

      let isSezioneSO = false;
      (val.grid?.r || []).forEach(item => {
        if (item.k === 'b') {
          isSezioneSO = isBandaEsclusa(item);
          return;
        }
        if (isSezioneSO) return;

        if (item.k === 'd' && item.n && item.n.trim()) {
          if (isTerapiaScaduta(item.f)) return;
          const dose = calcolaDoseFarmaco(item);
          if (dose) {
            terapieEstratte.push({
              farmaco: formattaNomeStandard(item.n),
              quantita_31gg: dose.quantita_31gg,
              unita: dose.unita,
              regime: regimeOspite,
              piano: pianoCodice
            });
          }
        }
      });
    });
  });

  return terapieEstratte;
}

/**
 * Calcola le criticità di distribuzione per i singoli piani (PT, 1, 2, 3)
 */
export function calcolaDistribuzionePianiCompleta(medications = [], resData = null) {
  if (!resData) return { avvisiQuindicinali: [], avvisiMensili: [], totaleAvvisi: 0 };

  const terapieEstratte = estraiTerapieDaAppwrite(resData);
  const fabbisogno = calcolaFabbisognoDaTerapie(terapieEstratte);

  const oggi = new Date();
  const giorno = oggi.getDate();
  const isPrimaSettimana = giorno >= 1 && giorno <= 7;

  const pianiDegenza = [
    { id: 'PT', label: 'PT', field: 'qty_pt' },
    { id: '1',  label: 'Piano 1', field: 'qty_1' },
    { id: '2',  label: 'Piano 2', field: 'qty_2' },
    { id: '3',  label: 'Piano 3', field: 'qty_3' }
  ];

  const avvisiQuindicinali = [];
  const avvisiMensili = [];

const vociFabbisogno = Object.entries(fabbisogno);
  const manualOverrides = leggiManualOverrides();

  const getPackSizeSicuro = (med, unita) => getPackSizePerArmadio(med, unita, manualOverrides);

  medications.forEach(med => {
    if (med.category && med.category !== 'farmaco') return;
    if (med.hidden) return;

    const pa = formattaNomeStandard(med.active_ingredient || '');
    const ncRaw = med.commercial_name && med.commercial_name !== '—' ? med.commercial_name : '';
    const nc = formattaNomeStandard(ncRaw);
    const dosRaw = med.dosage && med.dosage !== '—' ? med.dosage : '';
    const dosClean = dosRaw ? normDosaggioConfronto(dosRaw) : '';
    const dosRegex = dosClean
      ? new RegExp(`(^|[^0-9.])${escapeRx(dosClean)}(?![0-9/])`, 'i')
      : null;

    const tokensPa = estraiTokensNome(med.active_ingredient);
    const tokensNc = estraiTokensNome(ncRaw);
    const medPaRaw = String(med.active_ingredient || '');
    const medHaFormaCombinata =
      medPaRaw.includes('+') ||
      testoSembraCombinato(medPaRaw) ||
      testoSembraCombinato(ncRaw);

    const corrispondenze = vociFabbisogno.filter(([chiave]) => {
      const ch = chiave.toUpperCase();
      const chLow = chiave.toLowerCase();
      const chiaveCombinata = chLow.includes('+') || testoSembraCombinato(chLow);
      const matchSinonimo = matchSinonimoAlert(med, chLow);
      if (chiaveCombinata && !medHaFormaCombinata && !matchSinonimo) {
        return false;
      }
      const matchNome =
        (nc && nc.length > 2 && ch.includes(nc)) ||
        (pa && pa.length > 2 && ch.includes(pa)) ||
        tokensNc.some((t) => t.length >= 4 && chLow.includes(t)) ||
        tokensPa.some((t) => t.length >= 4 && chLow.includes(t)) ||
        matchSinonimo;
      if (!matchNome) return false;
      if (dosRegex) return dosRegex.test(normDosaggioConfronto(chLow));
      return true;
    });

    if (corrispondenze.length === 0) return;

    // Somma i consumi di tutte le righe abbinate a questo farmaco+dosaggio
    let consumoTotale31gg = 0;
    let unitaRilevata = 'cp';
    const pianiSommati = { PT: 0, '1': 0, '2': 0, '3': 0 };

    corrispondenze.forEach(([, val]) => {
      consumoTotale31gg += (val.fabbisognoTotale || 0);
      if (val.unita) unitaRilevata = val.unita;
      pianiSommati.PT += (val.piani?.PT || 0);
      pianiSommati['1'] += (val.piani?.['1'] || 0);
      pianiSommati['2'] += (val.piani?.['2'] || 0);
      pianiSommati['3'] += (val.piani?.['3'] || 0);
    });

    if (consumoTotale31gg <= 0) return;

    const packSize = getPackSizeSicuro(med, unitaRilevata);
    const scortaMagazzinoPL = Number(med.qty_pl) || 0;
    const isAltoConsumo = (consumoTotale31gg / 31) >= 2 || (consumoTotale31gg / packSize) >= 2;

    pianiDegenza.forEach(p => {
      const fabbPiano31gg = Number(pianiSommati[p.id]) || 0;
      if (fabbPiano31gg <= 0) return;

      const consumoGgPiano = fabbPiano31gg / 31;
      const scatolePiano = Number(med[p.field]) || 0;
      const unitaDisponibili = scatolePiano * packSize;
      const giorniAutonomia = Math.floor(unitaDisponibili / (consumoGgPiano || 0.001));

      // Segnalazione URGENTE se il farmaco è finito a 0 su quel piano, oppure alto consumo < 14gg
      if (scatolePiano === 0 || (isAltoConsumo && giorniAutonomia < 14)) {
        const targetGiorni = isAltoConsumo ? 14 : 31;
        const fabbScatole = Math.ceil((consumoGgPiano * targetGiorni) / packSize);
        const daConsegnare = Math.max(1, fabbScatole - scatolePiano);

        avvisiQuindicinali.push({
          farmaco: med.commercial_name && med.commercial_name !== '—' ? med.commercial_name : med.active_ingredient,
          principioAttivo: med.active_ingredient || '',
          dosaggio: med.dosage || '',
          tipo: med.item_type || '',
          piano: p.label,
          scatoleAttuali: scatolePiano,
          giorniAutonomia,
          daConsegnare,
          disponibiliInPL: scortaMagazzinoPL
        });
      } else if (isPrimaSettimana && !isAltoConsumo && giorniAutonomia < 31) {
        const fabbScatole31gg = Math.ceil(fabbPiano31gg / packSize);
        const daConsegnare = Math.max(1, fabbScatole31gg - scatolePiano);

        avvisiMensili.push({
          farmaco: med.commercial_name && med.commercial_name !== '—' ? med.commercial_name : med.active_ingredient,
          principioAttivo: med.active_ingredient || '',
          dosaggio: med.dosage || '',
          tipo: med.item_type || '',
          piano: p.label,
          scatoleAttuali: scatolePiano,
          giorniAutonomia,
          daConsegnare,
          disponibiliInPL: scortaMagazzinoPL
        });
      }
    });
  });

  return {
    isPrimaSettimana,
    avvisiQuindicinali,
    avvisiMensili,
    totaleAvvisi: avvisiQuindicinali.length + avvisiMensili.length
  };
}

// --- CONTROLLO AUTOMATICO FARMACI "NON IN USO" (DIMISSIONI, DECESSI, SOSPENSIONI) ---

const STORAGE_KEY_NON_IN_USO_ACK = 'rsa_non_in_uso_ack_v1';

/**
 * Ritorna gli ID farmaci già confermati dall'operatore.
 * Se compare un NUOVO farmaco rimasto a 0 ospiti, il banner ricompare automaticamente.
 */
export function getIdsConfermatiNonInUso() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_NON_IN_USO_ACK);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.ids) ? parsed.ids : [];
  } catch {
    return [];
  }
}

/**
 * Salva gli ID confermati quando l'utente clicca "✓ Ho preso visione / OK"
 */
export function salvaConfermaNonInUso(ids = []) {
  try {
    localStorage.setItem(
      STORAGE_KEY_NON_IN_USO_ACK,
      JSON.stringify({
        timestamp: new Date().toISOString(),
        ids: Array.isArray(ids) ? ids : []
      })
    );
  } catch (e) {
    console.error('Errore salvataggio conferma non in uso:', e);
  }
}

/**
 * Verifica se una data di fine terapia (gg/mm/aaaa, gg/mm/aa o ISO aaaa-mm-gg) è scaduta rispetto a oggi.
 * Se vuota o non valida restituisce false (prudente: non esclude la riga).
 */
export function isTerapiaScaduta(raw) {
  if (!raw) return false;
  const s = String(raw).trim();
  if (!s) return false;

  let d = null;
  const mIt = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/.exec(s);
  if (mIt) {
    const gg = parseInt(mIt[1], 10);
    const mm = parseInt(mIt[2], 10);
    let aa = parseInt(mIt[3], 10);
    if (aa < 100) aa += 2000;
    d = new Date(aa, mm - 1, gg);
    if (d.getFullYear() !== aa || d.getMonth() !== mm - 1 || d.getDate() !== gg) return false;
  } else {
    const mIso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (mIso) {
      const aa = parseInt(mIso[1], 10);
      const mm = parseInt(mIso[2], 10);
      const gg = parseInt(mIso[3], 10);
      d = new Date(aa, mm - 1, gg);
      if (d.getFullYear() !== aa || d.getMonth() !== mm - 1 || d.getDate() !== gg) return false;
    }
  }

  if (!d) return false;
  const oggi = new Date();
  oggi.setHours(0, 0, 0, 0);
  return d.getTime() < oggi.getTime();
}

const normNomeOspiteKey = (raw) =>
  String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');

const estraiNomeOspiteDaChiave = (chiave) => {
  const s = String(chiave || '').trim();
  if (/^[0-3][_|]/.test(s)) return normNomeOspiteKey(s.slice(2));
  return normNomeOspiteKey(s);
};

const RX_COMUNALI_TOPICI =
  /\b(crema|pomata|unguento|gel|pasta\s+all['\s]?acqua|ossido\s+di\s+zinco|vaselina|lozione|emulsione|schiuma\s+cutanea|spray\s+cutane[oa]|soluz(?:ione)?|fisiologica|sodio\s+cloruro|clorexidina|iodiopovidone|betadine|amuchina|prontosan|acqua\s+ossigenata|acqua\s+sterile|acqua\s+distillata|glucosata|ringer|mannitolo|collutorio|garze?|bende?|clisma|microclism|peretta)\b/i;

function isMedicinaComunale(med) {
  if (!med) return false;
  if (isTopico(med) || categoriaSpeciale(med) !== null) return true;
  const testo = `${med.active_ingredient || ''} ${med.commercial_name || ''} ${med.item_type || ''}`;
  return RX_COMUNALI_TOPICI.test(testo);
}

function raccogliFarmaciAttiviTutti(resData) {
  const righe = Array.isArray(resData)
    ? resData
    : (resData?.documents || (resData ? [resData] : []));

  const nomiFarmaciAttivi = [];
  const nomiFarmaciSospesi = [];
  let ospitiAttiviLetti = 0;

  const registraIn = (lista, nRaw, dRaw) => {
    const testo = `${String(nRaw || '').trim()} ${String(dRaw || '').trim()}`.trim();
    if (!testo) return;
    const rawLow = testo.toLowerCase();
    const stdLow = String(formattaNomeStandard(testo) || '').toLowerCase();
    lista.push({
      raw: rawLow,
      std: stdLow,
      dosRaw: normDosaggioConfronto(rawLow),
      dosStd: normDosaggioConfronto(stdLow)
    });
  };

  righe.forEach((row) => {
    let rawData = row?.dati !== undefined ? row.dati : row;
    if (typeof rawData === 'string') {
      try {
        rawData = JSON.parse(rawData);
      } catch {
        rawData = null;
      }
    }
    if (!rawData || typeof rawData !== 'object') return;

    const attiviSet = new Set();
    const listaDati = rawData?.liste?.listaDati || rawData?.manuali?.listaDati || {};
    if (listaDati && typeof listaDati === 'object') {
      Object.entries(listaDati).forEach(([k, v]) => {
        const nk = estraiNomeOspiteDaChiave(k);
        if (nk) attiviSet.add(nk);
        const vn = normNomeOspiteKey(v?.nome || v?.n || '');
        if (vn) attiviSet.add(vn);
      });
    }
    if (Array.isArray(rawData?.liste?.listaospiti)) {
      rawData.liste.listaospiti.forEach((el) => {
        if (Array.isArray(el)) {
          el.forEach((o) => {
            const on = normNomeOspiteKey(o?.nome || '');
            if (on) attiviSet.add(on);
          });
        } else {
          const on = normNomeOspiteKey(el?.nome || '');
          if (on) attiviSet.add(on);
        }
      });
    }

    const archiviatiSet = new Set();
    const archivioDati = rawData?.manuali?.archivioDati;
    if (Array.isArray(archivioDati)) {
      archivioDati.forEach((rec) => {
        if (!rec || (rec.tipo !== 'dimesso' && rec.tipo !== 'decesso')) return;
        const an = normNomeOspiteKey(rec.nome || '');
        if (an && !attiviSet.has(an)) archiviatiSet.add(an);
      });
    }

    const estraiDaScheda = (val, soloSospesi = false) => {
      if (!val || typeof val !== 'object') return;
      const hasGrid = val.grid && (Array.isArray(val.grid.f) || Array.isArray(val.grid.r));
      if (hasGrid) {
        const tutteRighe = [...(val.grid.f || []), ...(val.grid.r || [])];
        tutteRighe.forEach((item) => {
          if (!item || item.k !== 'd' || !item.n || !String(item.n).trim()) return;
          if (soloSospesi || isTerapiaScaduta(item.f)) {
            registraIn(nomiFarmaciSospesi, item.n, item.d);
          } else {
            registraIn(nomiFarmaciAttivi, item.n, item.d);
          }
        });
      } else if (val.s && typeof val.s === 'object') {
        Object.values(val.s).forEach((arr) => {
          if (!Array.isArray(arr)) return;
          arr.forEach((item) => {
            if (!item || item.b === 1 || !item.n || !String(item.n).trim()) return;
            if (soloSospesi || isTerapiaScaduta(item.f)) {
              registraIn(nomiFarmaciSospesi, item.n, item.d);
            } else {
              registraIn(nomiFarmaciAttivi, item.n, item.d);
            }
          });
        });
      }
    };

    const ospitiTrovati = [];
    const cercaProfondo = (obj, path = '') => {
      if (!obj || typeof obj !== 'object') return;
      if (
        (obj.grid && (Array.isArray(obj.grid.f) || Array.isArray(obj.grid.r))) ||
        (obj.s && typeof obj.s === 'object' && !Array.isArray(obj.s))
      ) {
        ospitiTrovati.push({ key: path, data: obj });
        return;
      }
      Object.entries(obj).forEach(([k, v]) => {
        if (
          k === 'grid' ||
          k === 'archivioDati' ||
          k === 'archivio' ||
          k === 'storico' ||
          k === 'archivioTer' ||
          k === 'terapieArchivio' ||
          k === 'listaBase'
        ) {
          return;
        }
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          cercaProfondo(v, k);
        }
      });
    };

    cercaProfondo(rawData);

    ospitiTrovati.forEach(({ key, data: val }) => {
      const nomeOsp = estraiNomeOspiteDaChiave(key);
      if (nomeOsp && archiviatiSet.has(nomeOsp)) {
        estraiDaScheda(val, true);
        return;
      }
      ospitiAttiviLetti++;
      estraiDaScheda(val, false);
    });

    // Raccoglie i farmaci archiviati/tolti dai fogli terapia (terapieArchivio)
    const terArch = rawData?.manuali?.terapieArchivio;
    if (terArch && typeof terArch === 'object') {
      Object.values(terArch).forEach((arr) => {
        if (!Array.isArray(arr)) return;
        arr.forEach((entry) => {
          const riga = entry?.riga;
          if (riga && riga.b !== 1 && riga.n && String(riga.n).trim()) {
            registraIn(nomiFarmaciSospesi, riga.n, riga.d);
          }
        });
      });
    }

    // Raccoglie i farmaci dalle terapie degli ospiti archiviati per dimissione/decesso (archivioTer)
    const arcTer = rawData?.manuali?.archivioTer;
    if (arcTer && typeof arcTer === 'object') {
      Object.values(arcTer).forEach((rec) => {
        if (rec?.ter) estraiDaScheda(rec.ter, true);
      });
    }
  });

  return { nomiFarmaciAttivi, nomiFarmaciSospesi, ospitiAttiviLetti };
}

function medUsatoDaAlmenoUnOspite(med, nomiFarmaciAttivi) {
  const tokensPa = estraiTokensNome(med.active_ingredient);
  const tokensNc = estraiTokensNome(med.commercial_name);
  const tokensTutti = [...tokensPa, ...tokensNc];
  if (tokensTutti.length === 0) return false;

  const dosRaw = String(med.dosage || '').trim();
  const dosClean = dosRaw && dosRaw !== '—' ? normDosaggioConfronto(dosRaw) : '';
  const dosRegex = dosClean
    ? new RegExp(`(^|[^0-9.])${escapeRx(dosClean)}(?![0-9/])`, 'i')
    : null;

  return nomiFarmaciAttivi.some((f) => {
    const matchNome = tokensTutti.some(
      (tok) => f.raw.includes(tok) || (f.std && f.std.includes(tok))
    );
    if (!matchNome) return false;
    if (!dosRegex) return true;
    return dosRegex.test(f.dosRaw) || dosRegex.test(f.dosStd);
  });
}

/**
 * Rileva SOLO i farmaci (escluse creme, soluzioni, topici, antibiotici e scorte comunali)
 * che risultano effettivamente sospesi/scaduti/archiviati/dimessi da un foglio terapia
 * e non sono più prescritti a nessun ospite attivo.
 */
export function calcolaFarmaciNonInUso(medications = [], resData = null) {
  if (!resData || !Array.isArray(medications) || medications.length === 0) return [];

  const { nomiFarmaciAttivi, nomiFarmaciSospesi, ospitiAttiviLetti } =
    raccogliFarmaciAttiviTutti(resData);
  if (ospitiAttiviLetti === 0 || nomiFarmaciSospesi.length === 0) return [];

  const nonInUso = [];

  medications.forEach((med) => {
    if (!med || med.category !== 'farmaco' || med.hidden) return;
    if (isMedicinaComunale(med)) return;

    const qPT = Number(med.qty_pt) || 0;
    const q1 = Number(med.qty_1) || 0;
    const q2 = Number(med.qty_2) || 0;
    const q3 = Number(med.qty_3) || 0;
    const qPL = Number(med.qty_pl) || 0;
    const totScatole = qPT + q1 + q2 + q3 + qPL;
    if (totScatole <= 0) return;

    const dosRaw = String(med.dosage || '').trim();
    if (
      !medUsatoDaAlmenoUnOspite(med, nomiFarmaciAttivi) &&
      medUsatoDaAlmenoUnOspite(med, nomiFarmaciSospesi)
    ) {
      const pianiConScorte = [];
      if (qPT > 0) pianiConScorte.push(`PT: ${qPT}`);
      if (q1 > 0) pianiConScorte.push(`P1: ${q1}`);
      if (q2 > 0) pianiConScorte.push(`P2: ${q2}`);
      if (q3 > 0) pianiConScorte.push(`P3: ${q3}`);
      if (qPL > 0) pianiConScorte.push(`PL: ${qPL}`);

      nonInUso.push({
        id: med.id,
        med,
        farmaco: med.active_ingredient || med.commercial_name || '',
        nomeCommerciale: med.commercial_name && med.commercial_name !== '—' ? med.commercial_name : '',
        dosaggio: dosRaw && dosRaw !== '—' ? dosRaw : '',
        tipo: med.item_type || '',
        totScatole,
        pianiLabel: pianiConScorte.join(' · ')
      });
    }
  });

  nonInUso.sort((a, b) => a.farmaco.localeCompare(b.farmaco, 'it', { sensitivity: 'base' }));
  return nonInUso;
}

/**
 * Collega la giacenza TOTALE dell'Armadio (PT+1+2+3+PL) con il fabbisogno terapie 31gg,
 * proteggendo i farmaci a 0 ospiti (bloccati da ordine) e le soglie manuali S.O.
 */
export function calcolaOrdiniDaGiacenza(medications = [], resData = null) {
  const byId = {};
  const list = [];

  if (!resData || !Array.isArray(medications) || medications.length === 0) {
    return { byId, list, totalToOrder: 0, urgentCount: 0, matchedCount: 0 };
  }

  const { nomiFarmaciAttivi, ospitiAttiviLetti } = raccogliFarmaciAttiviTutti(resData);
  const terapieEstratte = estraiTerapieDaAppwrite(resData);
  const fabbisogno = calcolaFabbisognoDaTerapie(terapieEstratte);
  const vociFabbisogno = Object.entries(fabbisogno);
  const manualOverrides = leggiManualOverrides();

  let totalToOrder = 0;
  let urgentCount = 0;
  let matchedCount = 0;

  medications.forEach((med) => {
    if (!med || med.category !== 'farmaco' || med.hidden) return;

const g =
      (Number(med.qty_mc) || 0) +
      (Number(med.qty_pt) || 0) +
      (Number(med.qty_1) || 0) +
      (Number(med.qty_2) || 0) +
      (Number(med.qty_3) || 0) +
      (Number(med.qty_pl) || 0);

    const pa = formattaNomeStandard(med.active_ingredient || '');
    const ncRaw = med.commercial_name && med.commercial_name !== '—' ? med.commercial_name : '';
    const nc = formattaNomeStandard(ncRaw);
    const dosRaw = med.dosage && med.dosage !== '—' ? med.dosage : '';
    const dosClean = dosRaw ? normDosaggioConfronto(dosRaw) : '';
    const dosRegex = dosClean
      ? new RegExp(`(^|[^0-9.])${escapeRx(dosClean)}(?![0-9/])`, 'i')
      : null;

    const tokensPa = estraiTokensNome(med.active_ingredient);
    const tokensNc = estraiTokensNome(ncRaw);

    const corrispondenze = vociFabbisogno.filter(([chiave]) => {
      const ch = chiave.toUpperCase();
      const chLow = chiave.toLowerCase();
      const matchNome =
        (nc && nc.length > 2 && ch.includes(nc)) ||
        (pa && pa.length > 2 && ch.includes(pa)) ||
        tokensNc.some((t) => t.length >= 4 && chLow.includes(t)) ||
        tokensPa.some((t) => t.length >= 4 && chLow.includes(t)) ||
        matchSinonimoAlert(med, chLow);
      if (!matchNome) return false;
      if (dosRegex) return dosRegex.test(normDosaggioConfronto(chLow));
      return true;
    });

    let pezziAcc = 0;
    let pezziNonAcc = 0;
    let unitaRilevata = 'cp';
    corrispondenze.forEach(([, val]) => {
      pezziAcc += Number(val.fabbisognoACC || 0);
      pezziNonAcc += Number(val.fabbisognoNonACC || 0);
      if (val.unita) unitaRilevata = val.unita;
    });

    const isSpecial = categoriaSpeciale(med) !== null;
    const isComunale = isMedicinaComunale(med);
    const packSize = getPackSizePerArmadio(med, unitaRilevata, manualOverrides);
    const hasTerapiaFissa = corrispondenze.length > 0 && (pezziAcc > 0 || pezziNonAcc > 0);
    const hasAnyActive =
      ospitiAttiviLetti > 0 ? (hasTerapiaFissa || medUsatoDaAlmenoUnOspite(med, nomiFarmaciAttivi)) : true;

    const isNonInUso = !isComunale && ospitiAttiviLetti > 0 && !hasAnyActive;
    const isSOOnly = ospitiAttiviLetti > 0 && !hasTerapiaFissa && hasAnyActive;

    let targAcc = Number(med.targ_acc) || 0;
    let targNonAcc = isSpecial ? 0 : (Number(med.targ_non_acc) || 0);

    if (isNonInUso) {
      targAcc = 0;
      targNonAcc = 0;
    } else if (hasTerapiaFissa) {
      targAcc = pezziAcc > 0 ? Math.ceil(pezziAcc / packSize) : 0;
      targNonAcc = !isSpecial && pezziNonAcc > 0 ? Math.ceil(pezziNonAcc / packSize) : 0;
      matchedCount += 1;
    }

    const isOrdered = Boolean(med.is_ordered);
    const inOrderAcc = isOrdered ? Math.max(0, Number(med.ordered_acc) || 0) : 0;
    const inOrderNonAcc = isOrdered ? Math.max(0, Number(med.ordered_non_acc) || 0) : 0;

    const orderAcc = isNonInUso ? 0 : Math.max(0, Math.max(0, targAcc - g) - inOrderAcc);
    const giacenzaResidua = Math.max(0, g - targAcc);
    const orderNonAcc = isNonInUso || isSpecial
      ? 0
      : Math.max(0, Math.max(0, targNonAcc - giacenzaResidua) - inOrderNonAcc);

    const consumoTotale31gg = pezziAcc + pezziNonAcc;
    const consumoScatoleGg = consumoTotale31gg > 0 ? (consumoTotale31gg / packSize) / 31 : 0;
    const giorniAutonomia = consumoScatoleGg > 0 ? Math.floor(g / consumoScatoleGg) : 999;
    const isUrgent = !isNonInUso && (orderAcc + orderNonAcc > 0) && (g <= 2 || (consumoTotale31gg > 0 && giorniAutonomia < 14));

    const entry = {
      id: med.id,
      med,
      giacenza: g,
      packSize,
      isSpecial,
      hasTerapiaFissa,
      isSOOnly,
      isNonInUso,
      targAcc,
      targNonAcc,
      inOrderAcc,
      inOrderNonAcc,
      orderAcc,
      orderNonAcc,
      totalToOrder: orderAcc + orderNonAcc,
      giorniAutonomia,
      isUrgent,
    };

    byId[med.id] = entry;
    if (entry.totalToOrder > 0) {
      list.push(entry);
      totalToOrder += 1;
      if (isUrgent) urgentCount += 1;
    }
  });

  list.sort((a, b) => {
    if (a.isUrgent !== b.isUrgent) return a.isUrgent ? -1 : 1;
    return (a.med.active_ingredient || '').localeCompare(b.med.active_ingredient || '', 'it', { sensitivity: 'base' });
  });

  return { byId, list, totalToOrder, urgentCount, matchedCount };
}