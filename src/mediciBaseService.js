// src/mediciBaseService.js
import { isTerapiaScaduta } from './distributionAlerts';
import {
  getGruppiSinonimiUnificati,
  testoSembraCombinato,
  trovaFormulazioneProntuario,
} from './lib/prontuarioSync';

/**
 * Lettura override manuali salvati in localStorage (fabbisogno_manual_overrides_v1).
 */
function getStoredOverrides() {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem('fabbisogno_manual_overrides_v1');
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/**
 * Calcola il numero di pezzi per scatola in base al nome del farmaco.
 */
function getPackSizeLocale(nomeFarmaco) {
  const lower = (nomeFarmaco || '').toLowerCase();
  if (/\d*\s*fl\b|flacone|flaconi|gtt|gocce|puff|spray|inalat|respimat|aerosol|\bneb\.?(?:\s|$)|\bcoll(?:\.|\b)|collir|oftalm|crema|pomata|\bpom\.?(?:\s|$)|unguento|\bung\.?(?:\s|$)|\bgel\b|clism|microclism|peretta|sciropp|\bsci\.?(?:\s|$)|\bscir\.?(?:\s|$)|\bsoluz|\bsol\.(?:\s|$)|\bsosp/i.test(lower)) return 1;
  if (/insulina|lantus|novorapid|humalog|toujeo|tresiba|abasaglar|fiasp|apidra|levemir|solostar|flexpen|kwikpen/i.test(lower)) return 5;
  if (/clexane|enoxaparina/i.test(lower)) return /6000|8000|10000/.test(lower) ? 10 : 6;
  if (/dobetin|cianocobalamina|b12/i.test(lower)) return 5;
  // Catapresan TTS (Clonidina cerotti): confezione commerciale da 2 cerotti
  if (/catapresan/i.test(lower)) return 2;
  // Cerotti giornalieri (Nitroglicerina, Epinitril, Deponit, Adesitrin, Minitran, Exelon, Rivastigmina): 30 cerotti
  if (/nitroglic|epinitril|deponit|adesitrin|minitran|exelon|rivastigmin/i.test(lower)) return 30;
  // Cerotti settimanali (Butrans): 4 cerotti
  if (/butrans/i.test(lower)) return 4;
  // Cerotti a 72h (Fentanyl, Transtec, Matrifen, Durogesic) e generici: 5 cerotti
  if (/cerott|cer\b|transderm|fentanil|fentanyl|buprenorfina|transtec|matrifen|durogesic/i.test(lower)) return 5;
  // Lassativi osmotici in bustine (Movicol, Macrogol, Regolint): 20 bustine
  if (/movicol|macrogol|regolint|molaxole/i.test(lower)) return 20;
  if (/olprezide|olmesartan|cymbalta|duloxetina/i.test(lower)) return 28;
  if (/deursil\s*450/i.test(lower)) return 20;
  return 30; // Default compresse standard
}

// Parser sicuro per dosaggi frazionati (1/2, 1/4) e decimali
function parseQuantitaDoseLocale(raw) {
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

const RX_INSULINA = /insulina|lantus|novorapid|humalog|toujeo|tresiba|abasaglar|fiasp|apidra|levemir|solostar|flexpen|kwikpen/i;

function normalizzaChiaveFarmaco(nome) {
  if (!nome) return '';
  let s = String(nome).trim().toUpperCase().replace(/\s+/g, ' ');
  s = s.replace(/\(\s*\d{1,2}:\d{2}\s*\)/g, ' ').replace(/\b\d{1,2}:\d{2}\b/g, ' ');
  s = s.replace(/(\d+)\s*,\s*(\d+)/g, '$1.$2');
  s = s.replace(/\bCOMPRESSE?\b|\bCOMPR\b\.?/g, 'CP');
  s = s.replace(/\bCAPSULE?\b|\bCAPS\b\.?/g, 'CPS');
  s = s.replace(/\bBUSTINE?\b/g, 'BUST');
  s = s.replace(/\bCEROTTI?\b|\bCEROTTO\b/g, 'CER');
  s = s.replace(/\bSIRINGHE?\b|\bSIRINGA\b/g, 'SIR');
  s = s.replace(/\bGOCCE\b/g, 'GTT');
  s = s.replace(/\bFLACONI?\b|\bFLACONE\b/g, 'FL');
  s = s.replace(/\bFIALE?\b|\bFIALA\b/g, 'F');
  if (RX_INSULINA.test(s)) {
    s = s.replace(/\(\s*\d+(?:\.\d+)?\s*(?:U\.?I\.?|UI)\s*\)/gi, ' ');
    s = s.replace(/(^|[\s,(])\d+(?:\.\d+)?\s*(?:U\.?I\.?|UI)(?!\s*\/)(?=\s|$|[.,;)])/gi, '$1');
  }
  s = s.replace(
    /(^|[^\d.,/\-])(?:\d+\s*\/\s*\d+|\d+(?:\.\d+)?)\s*(PUFF|SPRAY|CP|CPR|CPS|CER|FL|BUST|GTT|SIR|F)(?:\.(?=\s|$)|\b)/gi,
    '$1$2'
  );
  s = s.replace(
    /\b(PUFF|SPRAY|CP|CPR|CPS|CER|FL|BUST|GTT|SIR|F)\s+(?:\d+\s*\/\s*\d+|0\.\d+|[1-9]\d?)\b(?![\s]*(?:MG|MCG|G|ML|UI|U\.I\.|[+/]\d))/gi,
    '$1'
  );
  s = s.replace(/(\d+(?:\.\d+)?)\s*(MG\/ML|MCG\/ML|UI\/ML|U\.I\.\/ML|MG|ML|MCG|G)\b/g, (_, n, u) => `${n}${u.replace(/U\.?I\.?/g, 'UI')}`);
  s = s.replace(/(\d+(?:\.\d+)?)\s*(?:U\.?I\.?|UI)\b/g, '$1UI');
  return s.replace(/\s+/g, ' ').trim();
}

function pulisciNomeDisplayAggregato(nome) {
  if (!nome) return '';
  let s = String(nome).replace(/\s+/g, ' ').trim();
  s = s.replace(/\(\s*\d{1,2}:\d{2}\s*\)/g, ' ').replace(/\b\d{1,2}:\d{2}\b/g, ' ');
  if (RX_INSULINA.test(s)) {
    s = s.replace(/\(\s*\d+(?:[.,]\d+)?\s*(?:U\.?I\.?|UI)\s*\)/gi, ' ');
    s = s.replace(/(^|[\s,(])\d+(?:[.,]\d+)?\s*(?:U\.?I\.?|UI)(?!\s*\/)(?=\s|$|[.,;)])/gi, '$1');
  }
  s = s.replace(
    /(^|[^\d.,/\-])(?:\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?)\s*(PUFF|SPRAY|CP|CPR|CPS|CER|CEROTT[IO]?|FL|FIAL[AE]?|BUST|GTT|SIR|F)(?:\.(?=\s|$)|\b)/gi,
    '$1$2'
  );
  s = s.replace(
    /\b(PUFF|SPRAY|CP|CPR|CPS|CER|FL|BUST|GTT|SIR|F)\s+(?:\d+\s*\/\s*\d+|0[.,]\d+|[1-9]\d?)\b(?![\s]*(?:MG|MCG|G|ML|UI|U\.I\.|[+/]\d))/gi,
    '$1'
  );
  return s.replace(/\s+/g, ' ').trim();
}

function estraiUiInsulina(riga, nomeCompletoFarmaco, qBase) {
  const qRaw = String(riga.q || riga.quantita || '').trim();
  const isOrarioQ = /^\d{1,2}:\d{2}$/.test(qRaw);
  if (qRaw && !isOrarioQ && qBase > 1) {
    return qBase;
  }
  const mUi = /(?:^|[\s(])(\d+(?:[.,]\d+)?)\s*(?:U\.?I\.?|UI)(?!\s*\/)/i.exec(nomeCompletoFarmaco);
  if (mUi) {
    const val = parseFloat(mUi[1].replace(',', '.'));
    if (isFinite(val) && val > 0) return val;
  }
  return qBase > 0 ? qBase : 10;
}

function estraiQuantitaReale(riga, nomeCompletoFarmaco, qBase) {
  const qRaw = String(riga.q || riga.quantita || '').trim();
  const isOrarioQ = /^\d{1,2}:\d{2}$/.test(qRaw);
  if (qRaw && !isOrarioQ && qBase !== 1) {
    return qBase;
  }
  const mPre = /(?:^|[^\d.,/\-])(\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?)\s*(?:CP|CPR|CPS|CAPS|CAPSUL[AE]|COMPRESSE?|BUST|BUSTIN[AE]|F|FIAL[AE]|FL|CER|CEROTT[IO]?)(?:\.(?=\s|$)|\b)/i.exec(nomeCompletoFarmaco);
  if (mPre) {
    const parsed = parseQuantitaDoseLocale(mPre[1]);
    if (parsed > 0 && parsed !== 1) return parsed;
  }
  const mPost = /\b(?:CP|CPR|CPS|CAPS|BUST|F|FL|CER)\s+(\d+\s*\/\s*\d+|0[.,]\d+|[1-9])\b(?![\s]*(?:MG|MCG|G|ML|UI|U\.I\.|[+/]\d))/i.exec(nomeCompletoFarmaco);
  if (mPost) {
    const parsed = parseQuantitaDoseLocale(mPost[1]);
    if (parsed > 0 && parsed !== 1) return parsed;
  }
  return qBase;
}

function trovaOverridePack(overrides, nomeCompletoFarmaco, chiaveNorm) {
  if (!overrides || typeof overrides !== 'object') return undefined;
  const diretto = overrides[nomeCompletoFarmaco]?.packSize;
  if (typeof diretto === 'number' && diretto > 0) return diretto;
  for (const [k, ov] of Object.entries(overrides)) {
    const pk = ov?.packSize;
    if (typeof pk === 'number' && pk > 0 && normalizzaChiaveFarmaco(k) === chiaveNorm) {
      return pk;
    }
  }
  return undefined;
}

function getPackSizeDaProntuario(med) {
  if (!med) return 0;
  const res = trovaFormulazioneProntuario({
    prontuarioKey: med.prontuario_key,
    principioAttivo: med.active_ingredient || med.principio_attivo || '',
    nomeCommerciale: med.commercial_name || med.nome_commerciale || '',
    dosaggio: med.dosage || med.dosaggio || '',
    itemType: med.item_type || med.type || med.tipo || '',
  });
  const pk = Number(res?.packSize || 0);
  return Number.isFinite(pk) && pk > 0 ? pk : 0;
}

// Dizionario clinico Principi Attivi <-> Nomi Commerciali (allineato al Prontuario RSA)
const SINONIMI_FARMACI_RSA = [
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
  ['telmisartan', 'micardis'],
  ['perindopril', 'coversyl', 'procaptan'],
  ['enalapril', 'enapren'],
  ['lisinopril', 'zestril'],
  ['spironolattone', 'aldactone'],
  ['potassio cloruro', 'kcl', 'kcl-retard', 'lentok'],
  ['levetiracetam', 'keppra'],
  ['lamotrigina', 'lamictal'],
  ['topiramato', 'topamax'],
  ['acido valproico', 'sodio valproato', 'valproato', 'depakin'],
  ['carbamazepina', 'tegretol'],
  ['fenobarbital', 'gardenale', 'luminale'],
  ['fenitoina', 'dintoina'],
  ['pregabalin', 'lyrica'],
  ['gabapentin', 'neurontin'],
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
  ['zolpidem', 'stilnox'],
  ['quetiapina', 'seroquel'],
  ['olanzapina', 'zyprexa'],
  ['risperidone', 'risperdal'],
  ['promazina', 'talofen'],
  ['trazodone', 'trittico'],
  ['mirtazapina', 'remeron'],
  ['sertralina', 'zoloft'],
  ['escitalopram', 'cipralex', 'entact'],
  ['citalopram', 'elopram', 'seropram'],
  ['paroxetina', 'sereupin', 'daparox', 'eutimil'],
  ['fluoxetina', 'prozac'],
  ['duloxetina', 'cymbalta', 'xeristar'],
  ['venlafaxina', 'efexor', 'faxine'],
  ['levodopa', 'madopar', 'sinemet'],
  ['memantina', 'ebixa'],
  ['donepezil', 'aricept'],
  ['rivastigmina', 'exelon'],
  ['biperidene', 'akineton'],
  ['paracetamolo', 'tachipirina'],
  ['ibuprofene', 'brufen', 'moment'],
  ['ketoprofene', 'oki'],
  ['ketorolac', 'toradol'],
  ['tramadolo', 'contramal'],
  ['atorvastatina', 'torvast', 'totalip'],
  ['rosuvastatina', 'crestor', 'provisacor'],
  ['simvastatina', 'sivastin', 'zocor'],
  ['levotiroxina', 'eutirox', 'tirosint'],
  ['allopurinolo', 'zyloric', 'allurit'],
  ['alfuzosina', 'xatral', 'mittoval'],
  ['tamsulosina', 'omnic', 'pradif'],
  ['doxazosina', 'cardura', 'dedralen'],
  ['silodosina', 'silodyx', 'urorec'],
  ['dutasteride', 'avodart'],
  ['finasteride', 'proscar', 'finastid'],
  ['amiodarone', 'cordarone'],
  ['digossina', 'lanoxin', 'eudigox'],
  ['flecainide', 'almarytm'],
  ['metoclopramide', 'plasil'],
  ['domperidone', 'peridon', 'motilium'],
  ['loperamide', 'imodium', 'dissenten', 'lopemid'],
  ['acido folico', 'folina', 'prefolic'],
  ['acido ursodesossicolico', 'deursil'],
  ['prednisone', 'deltacortene'],
  ['metilprednisolone', 'urbason', 'medrol'],
  ['betametasone', 'bentelan'],
  ['desametasone', 'soldesam'],
];

function escapeRegexMatch(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizzaDosaggioMatch(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/(\d)\.(\d{3})(?!\d)/g, '$1$2')
    .replace(/,/g, '.')
    .replace(/u\.?\s*i\.?/g, 'ui')
    .replace(/(\d+(?:\.\d+)?)\s*(mg\/ml|mcg\/ml|ui\/ml|mg|mcg|ml|g|ui)\b/g, '$1$2')
    .replace(/\s*\+\s*/g, '+')
    .replace(/\s+/g, ' ')
    .trim();
}

function rilevaCategoriaFormaMatch(testo) {
  const t = String(testo || '').toLowerCase();
  if (!t) return '';
  if (/\bgtt\b|gocce|\bmg\/ml\b|\bmcg\/ml\b/.test(t)) return 'GOCCE';
  if (/\bcoll(?:\.|\b)|collir|oftalm/.test(t)) return 'COLLIRIO';
  if (/cerott|\bcer\b|transderm|\btts\b/.test(t)) return 'CEROTTI';
  if (/puff|spray|inalat|respimat|aerosol|\bneb\.?\b/.test(t)) return 'INALATORI';
  if (/crema|pomata|\bpom\.?\b|unguento|\bung\.?\b|\bgel\b/.test(t)) return 'CREME';
  if (/bust|sachet|polv/.test(t)) return 'BUSTINE';
  if (/insulina|penn[ae]|solostar|flexpen|kwikpen|\bsir\b|siring/.test(t)) return 'INIETTABILI';
  if (/\bf\b|fial[ae]|flac|fl\b|sciropp|\bsci\.?\b|\bsoluz|\bsol\.?\b|\bsosp/.test(t)) {
    return /sciropp|\bsci\.?\b|\bsoluz|\bsol\.?\b|\bsosp/.test(t) ? 'LIQUIDI' : 'FL_FIALE';
  }
  if (/suppost/.test(t)) return 'SUPPOSTE';
  if (/\bcp\b|\bcpr\b|\bcps\b|compres|capsul/.test(t)) return 'COMPRESSE';
  return '';
}

function formeCompatibiliMatch(formaPresc, formaDb) {
  if (!formaPresc || !formaDb) return true;
  if (formaPresc === formaDb) return true;
  if ((formaPresc === 'GOCCE' && formaDb === 'LIQUIDI') || (formaPresc === 'LIQUIDI' && formaDb === 'GOCCE')) return true;
  if ((formaPresc === 'FL_FIALE' && formaDb === 'INIETTABILI') || (formaPresc === 'INIETTABILI' && formaDb === 'FL_FIALE')) return true;
  if ((formaPresc === 'FL_FIALE' && formaDb === 'LIQUIDI') || (formaPresc === 'LIQUIDI' && formaDb === 'FL_FIALE')) return true;
  return false;
}

function estraiTokenNomiMatch(raw) {
  return String(raw || '')
    .toLowerCase()
    .split(/[\/(),+]/)
    .map(t => t.trim())
    .filter(t => t && t !== '—' && t.length >= 3);
}

function trovaFarmacoInArmadio(nomePrescrizione, medications) {
  if (!Array.isArray(medications) || medications.length === 0) return null;
  const prescClean = normalizzaDosaggioMatch(nomePrescrizione);
  const prescLower = String(nomePrescrizione || '').toLowerCase();
  const formaPresc = rilevaCategoriaFormaMatch(prescLower);
  const prescHaUnita = /\d+(?:\.\d+)?(?:mg\/ml|mcg\/ml|ui\/ml|mg|mcg|ml|g|ui)\b/i.test(prescClean);
  const prescHaNumeri = /\d/.test(prescClean);

  const matchTokenNelTesto = (token, testo) => {
    if (!token) return false;
    if (token.length <= 3) {
      return new RegExp(`(^|[^a-z0-9])${escapeRegexMatch(token)}(?![a-z0-9])`, 'i').test(testo);
    }
    return testo.includes(token);
  };

  // Espansione sinonimi unificati dal Prontuario (con isolamento combinati vs monocomponenti)
  const prescCombinata = testoSembraCombinato(prescLower);
  const gruppiSinonimi = getGruppiSinonimiUnificati(SINONIMI_FARMACI_RSA);
  const sinonimiPresc = new Set();
  for (const gruppo of gruppiSinonimi) {
    const gruppoCombinato = gruppo.some(
      (term) => term.includes('+') || testoSembraCombinato(term)
    );
    if (prescCombinata && !gruppoCombinato) continue;
    if (gruppo.some(term => matchTokenNelTesto(term, prescLower))) {
      gruppo.forEach(term => sinonimiPresc.add(term));
    }
  }

  const candidati = [];
  medications.forEach((m, idx) => {
    if (!m || m.category === 'presidio') return;
    const paRaw = String(m.active_ingredient || m.principio_attivo || '');
    const ncRaw = String(m.commercial_name || m.nome_commerciale || '');
    if (prescCombinata) {
      const paIsCombinato = paRaw.includes('+') || testoSembraCombinato(paRaw);
      const ncIsCombinato = testoSembraCombinato(ncRaw);
      const testoDbPre = `${paRaw} ${ncRaw}`.toLowerCase();
      const dbHaSinonimoCombinato = Array.from(sinonimiPresc).some((syn) =>
        matchTokenNelTesto(syn, testoDbPre)
      );
      if (!paIsCombinato && !ncIsCombinato && !dbHaSinonimoCombinato) return;
    }
    const nomiPa = estraiTokenNomiMatch(paRaw);
    const nomiNc = estraiTokenNomiMatch(ncRaw);
    const tuttiNomiDb = [...nomiPa, ...nomiNc];
    const testoDbNomi = `${paRaw} ${ncRaw}`.toLowerCase();

    const matchDiretto = tuttiNomiDb.some(tok => matchTokenNelTesto(tok, prescLower));
    const matchSinonimo = !matchDiretto && Array.from(sinonimiPresc).some(syn => matchTokenNelTesto(syn, testoDbNomi));
    if (!matchDiretto && !matchSinonimo) return;

    // Blocco rigido forma farmaceutica (es. Gocce != Compresse)
    const formaDb = rilevaCategoriaFormaMatch(
      `${m.item_type || m.type || m.tipo || m.form || m.forma || ''} ${paRaw} ${ncRaw}`
    );
    if (!formeCompatibiliMatch(formaPresc, formaDb)) return;

    // Blocco rigido dosaggio (es. 6,25 mg != 25 mg)
    const dosRaw = String(m.dosage || m.dosaggio || '').trim();
    const dosClean = normalizzaDosaggioMatch(dosRaw);
    let score = matchDiretto ? 10 : 5;

    if (dosClean && dosClean !== '—') {
      const rxEsatto = new RegExp(`(^|[^0-9.])${escapeRegexMatch(dosClean)}(?![0-9/.,])`, 'i');
      if (rxEsatto.test(prescClean)) {
        score += 20;
      } else {
        // Fallback solo se la prescrizione ha omesso l'unità (es. "LASIX 25 CP")
        const mNumDos = /^(\d+(?:\.\d+)?)/.exec(dosClean);
        if (!prescHaUnita && prescHaNumeri && mNumDos) {
          const rxNum = new RegExp(`(^|[^0-9.])${escapeRegexMatch(mNumDos[1])}(?![0-9/.,])`, 'i');
          if (!rxNum.test(prescClean)) return;
          score += 10;
        } else {
          return;
        }
      }
    } else if (prescHaNumeri) {
      // Se in DB manca il dosaggio ma ci sono più dosaggi dello stesso PA, penalizziamo
      score += 1;
    }

    if (formaPresc && formaDb && formaPresc === formaDb) score += 5;

    const medKey = m.id !== undefined && m.id !== null ? String(m.id) : `idx_${idx}`;
    candidati.push({ med: m, medKey, score });
  });

  if (candidati.length === 0) return null;
  candidati.sort((a, b) => b.score - a.score);
  return { med: candidati[0].med, medKey: candidati[0].medKey };
}

function getGiacenzaTotaleMed(m) {
  if (!m) return 0;
  if (typeof m.tot === 'number' && isFinite(m.tot)) return Math.max(0, m.tot);
  return Math.max(
    0,
    Number(m.qty_mc || 0) +
      Number(m.qty_pt || 0) +
      Number(m.qty_1 || 0) +
      Number(m.qty_2 || 0) +
      Number(m.qty_3 || 0) +
      Number(m.qty_pl || 0)
  );
}

// Estrae i giorni della settimana (0=Dom..6=Sab) da testo o note tra parentesi "(...)"
function estraiGiorniSettimanaDaTesto(testo) {
  const t = String(testo || '').toLowerCase();
  const giorni = new Set();
  const mappaCompleti = [
    [1, /\bluned[iì]\b/i],
    [2, /\bmarted[iì]\b/i],
    [3, /\bmercoled[iì]\b/i],
    [4, /\bgioved[iì]\b/i],
    [5, /\bvenerd[iì]\b/i],
    [6, /\bsabato\b/i],
    [0, /\bdomenica\b/i],
  ];
  mappaCompleti.forEach(([idx, rx]) => {
    if (rx.test(t)) giorni.add(idx);
  });

  // Abbreviazioni sicure (lun, mar, mer, gio, ven, sab, dom) solo dentro (...) o dopo ogni/il/dal/al/e
  const mappaAbbrev = [
    [1, /\blun\.?\b/i],
    [2, /\bmar\.?\b/i],
    [3, /\bmer\.?\b/i],
    [4, /\bgio\.?\b/i],
    [5, /\bven\.?\b/i],
    [6, /\bsab\.?\b/i],
    [0, /\bdom\.?\b/i],
  ];
  const parentesiMatches = t.match(/\(([^)]+)\)/g) || [];
  parentesiMatches.forEach(blocco => {
    mappaAbbrev.forEach(([idx, rx]) => {
      if (rx.test(blocco)) giorni.add(idx);
    });
  });
  mappaAbbrev.forEach(([idx, rx]) => {
    const rxContesto = new RegExp(`\\b(?:ogni|il|di|e|dal|al)\\s+${rx.source.replace(/^\\b/, '')}`, 'i');
    if (rxContesto.test(t)) giorni.add(idx);
  });

  return giorni;
}

// Conta le occorrenze reali nel calendario per i prossimi `giorniPeriodo` giorni (es. 4 o 5 al mese)
function contaGiorniSettimanaNelPeriodo(targetDayIndices, giorniPeriodo) {
  if (!targetDayIndices || targetDayIndices.size === 0) return 0;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  let count = 0;
  for (let i = 0; i < giorniPeriodo; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    if (targetDayIndices.has(d.getDay())) {
      count++;
    }
  }
  return count;
}

/**
 * Estrae i pazienti Non Acc raggruppati per Medico di Base leggendo in modo compatibile da Schede RSA.
 */
export function estraiPazientiNonAccPerMedici(statoJson, giorniPeriodo = 31, medications = []) {
  if (!statoJson) return { medici: {}, totalePazienti: 0 };

  // Pool scorte reali di struttura al netto della riserva ACC (TOT - targ_acc)
  const scorteResidueMap = new Map();
  if (Array.isArray(medications)) {
    medications.forEach((m, idx) => {
      if (!m) return;
      const medKey = m.id !== undefined && m.id !== null ? String(m.id) : `idx_${idx}`;
      const tot = getGiacenzaTotaleMed(m);
      const riservaAcc = Math.max(0, Number(m.targ_acc) || 0);
      scorteResidueMap.set(medKey, Math.max(0, tot - riservaAcc));
    });
  }

  const pianiNomi = ['Terra', '1° Piano', '2° Piano', '3° Piano'];
  const listaDati = statoJson.liste?.listaDati || statoJson.manuali?.listaDati || {};
  const terapieData = statoJson.manuali?.terapieDati || statoJson.terapie || {};

  const mediciMap = {};
  let totalePazientiNonAcc = 0;

  // Scansiona tutte le chiavi anagrafiche (supporta "0_NOME", "0|NOME" o "NOME")
  Object.keys(listaDati).forEach(chiave => {
    const datiAnagrafici = listaDati[chiave];
    if (!datiAnagrafici) return;

    // Rilevamento regime: esclude con certezza chi è Accreditato (Acc / SI)
    const isAcc = datiAnagrafici.a === 'Acc' || datiAnagrafici.acc === 'SI' || datiAnagrafici.acc === true;
    if (isAcc) return;

    // Estrazione piano e nome ospite
    const sep = chiave.includes('_') ? '_' : chiave.includes('|') ? '|' : '';
    let pi = NaN;
    let nomeOspite = '';

    if (sep) {
      const parts = chiave.split(sep);
      pi = parseInt(parts[0], 10);
      nomeOspite = parts.slice(1).join(sep).trim();
    } else {
      nomeOspite = chiave.trim();
    }

    if (datiAnagrafici.nome || datiAnagrafici.n) {
      nomeOspite = (datiAnagrafici.nome || datiAnagrafici.n).trim();
    }
    if (!nomeOspite) return;

    if (isNaN(pi) && datiAnagrafici.piano !== undefined) {
      pi = parseInt(datiAnagrafici.piano, 10);
    }
    if (isNaN(pi)) pi = 0;

    const medicoBase = (datiAnagrafici.m || 'MEDICO NON SPECIFICATO').trim();
    const codiceFiscale = datiAnagrafici.c || '';
    const esenzione = datiAnagrafici.e || '';
    const pianoNome = pianiNomi[pi] || `Piano ${pi}`;

    // Ricerca robusta della scheda terapie (chiave diretta, con '_' o con '|')
    const tDatiOspite = terapieData[chiave]
      || terapieData[`${pi}_${nomeOspite}`]
      || terapieData[`${pi}|${nomeOspite}`]
      || terapieData[nomeOspite];

const farmaciOspite = [];
    const farmaciMap = new Map();
    const overrides = getStoredOverrides();
    const nMesi = Math.max(1, Math.round(giorniPeriodo / 31));

// Motore clinico centralizzato: calcola il fabbisogno grezzo per singola riga di somministrazione
    const calcolaFabbisognoRiga = (riga, nomeCompletoFarmaco, chiaveNorm) => {
      const lower = nomeCompletoFarmaco.toLowerCase();
      const noteExtra = String(riga.note || riga.nt || riga.posologia || '').trim();
      const testoFreq = `${lower} ${noteExtra.toLowerCase()}`.trim();
      const qBase = parseQuantitaDoseLocale(riga.q || riga.quantita);
      const qNum = estraiQuantitaReale(riga, nomeCompletoFarmaco, qBase);
      const fr = String(riga.fr || '').toLowerCase();

      // Match con Armadio Farmacia (Supabase) per leggere pezzi/confezione reali
      const matchArmadio = trovaFarmacoInArmadio(nomeCompletoFarmaco, medications);
      const numPezziDbRaw = matchArmadio?.med
        ? Number(matchArmadio.med.pack_size || matchArmadio.med.pezzi_confezione || 0)
        : 0;
      const numPezziDb =
        numPezziDbRaw > 1
          ? numPezziDbRaw
          : getPackSizeDaProntuario(matchArmadio?.med);

      // Controllo se l'operatore ha impostato un override per questo farmaco
      const overridePack = trovaOverridePack(overrides, nomeCompletoFarmaco, chiaveNorm);

      // 1. Insuline e penne (accumula UI totali del periodo prima di convertire in penne/scatole)
      if (RX_INSULINA.test(lower)) {
        const uiGiorno = estraiUiInsulina(riga, nomeCompletoFarmaco, qBase);
        const pack = overridePack || (numPezziDb > 1 ? numPezziDb : 5);
        return { modo: 'insulina', fabbisogno: uiGiorno * giorniPeriodo, packSize: pack };
      }

      // 1b. Terapie plurimensili / annuali (es. ENANTONE 1FL OGNI 3 MESI, ogni 2/4/6 mesi, trimestrale, ev >= 60)
      const isPluriMensile =
        /ogni\s*(?:[2-9]|1[0-2])\s*mes[ei]|bimestr|trimestr|quadrimestr|semestr|annual|ogni\s*(?:60|90|120|180|365)\s*(?:gg|giorn)|1\s*(?:v\.?|volta)\s*(?:all['\s]*anno|\/anno)/i.test(testoFreq) ||
        (typeof riga.ev === 'number' && riga.ev >= 60);
      if (isPluriMensile) {
        const isFialaOFlacone = /\d*\s*(?:fl|flac|fial|sir|siring)\b|fiale?|flacone?/i.test(lower);
        const pack = isFialaOFlacone
          ? (overridePack || (numPezziDb > 1 ? numPezziDb : 1))
          : (overridePack || (numPezziDb > 1 ? numPezziDb : getPackSizeLocale(nomeCompletoFarmaco)));
        return { modo: 'fisso', scatoleFisse: 1, fabbisogno: 1, packSize: pack };
      }

      // 2. Dibase / Vitamina D
      if (/dibase|colecalciferolo|vitamina\s*d/i.test(lower)) {
        if (/gtt|gocce/i.test(lower)) {
          return { modo: 'multidose', scatoleFisse: nMesi, fabbisogno: nMesi, packSize: 1 };
        }
        const packDibase = overridePack || (numPezziDb > 1 ? numPezziDb : 1);
        const giorniSettDibase = estraiGiorniSettimanaDaTesto(testoFreq);
        if (giorniSettDibase.size > 0) {
          const occ = contaGiorniSettimanaNelPeriodo(giorniSettDibase, giorniPeriodo);
          return { modo: 'unita', fabbisogno: occ, packSize: packDibase };
        }
        const isSett = /settiman|1\s*v.*sett|ogni\s*7/i.test(testoFreq) || fr === 's1';
        if (isSett) {
          const occ = contaGiorniSettimanaNelPeriodo(new Set([1]), giorniPeriodo);
          return { modo: 'unita', fabbisogno: occ, packSize: packDibase };
        }
        const isQuindic = /quindic|2\s*v.*mese|ogni\s*15|ogni\s*2\s*sett/i.test(testoFreq) || fr === 'm2';
        if (isQuindic) {
          return { modo: 'unita', fabbisogno: 2 * nMesi, packSize: packDibase };
        }
        const mMeseDb = /\b([1-9])\s*(?:volte|v\.?)\s*(?:al|\/|x)\s*mese/i.exec(testoFreq);
        if (mMeseDb) {
          return { modo: 'unita', fabbisogno: parseInt(mMeseDb[1], 10) * nMesi, packSize: packDibase };
        }
        return { modo: 'unita', fabbisogno: 1 * nMesi, packSize: packDibase };
      }

      // 3. Dobetin / B12
      if (/dobetin|cianocobalamina|vitamina\s*b12/i.test(lower)) {
        const fiale = (/mensil|1\s*v.*mese/i.test(lower) || fr === 'm1') ? (1 * nMesi)
          : (/quindic|2\s*v.*mese/i.test(lower) || fr === 'm2') ? (2 * nMesi)
          : (4 * nMesi);
        const pack = overridePack || 5;
        return { modo: 'unita', fabbisogno: fiale, packSize: pack };
      }

      // 4. Clexane ed Eparine
      if (/clexane|enoxaparina|seledie|fraxiparina|innohep/i.test(lower)) {
        const fialeGiorno = qNum > 2 ? 1 : (qNum || 1);
        const fialeTotali = fialeGiorno * giorniPeriodo;
        const pack = overridePack || (/6000|8000|10000/.test(lower) ? 10 : 6);
        return { modo: 'unita', fabbisogno: fialeTotali, packSize: pack };
      }

      // 5. Cerotti transdermici
      if (/cerott|cer\b|transderm|fentanil|fentanyl|buprenorfina|transtec|matrifen|durogesic|catapresan|nitroglic|epinitril|deponit|adesitrin|minitran|exelon|rivastigmin|butrans/i.test(lower)) {
        const pack = overridePack || (numPezziDb > 1 ? numPezziDb : getPackSizeLocale(nomeCompletoFarmaco));
        const giorniSettCer = estraiGiorniSettimanaDaTesto(testoFreq);
        if (giorniSettCer.size > 0) {
          const occ = contaGiorniSettimanaNelPeriodo(giorniSettCer, giorniPeriodo);
          return { modo: 'unita', fabbisogno: occ, packSize: pack };
        }
        // Cerotti settimanali: riconosce la parola "settiman" e Catapresan/Butrans
        const isSettimanaleCerotto =
          /settiman|ogni\s*7|1\s*v.*sett/i.test(testoFreq) ||
          fr === 's1' ||
          /catapresan|butrans/i.test(lower);

        if (isSettimanaleCerotto) {
          const occ = contaGiorniSettimanaNelPeriodo(new Set([1]), giorniPeriodo);
          return { modo: 'unita', fabbisogno: occ, packSize: pack };
        }
        // Cerotti a 72 ore: 10 cerotti al mese
        if (/72\s*h|3\s*giorn|ogni\s*3|ogni\s*72/i.test(lower) || fr === 'm10' || fr === 't3' || /transtec|durogesic|matrifen|fentanil|fentanyl/i.test(lower)) {
          return { modo: 'unita', fabbisogno: 10 * nMesi, packSize: pack };
        }
        // Cerotti giornalieri (Nitroglicerina, Exelon): 1 al giorno
        const cerGiorno = qNum > 2 ? 1 : (qNum || 1);
        return { modo: 'unita', fabbisogno: cerGiorno * giorniPeriodo, packSize: pack };
      }

      // 6. Lattulosio sciroppo (200 ml)
      if (/lattulosio|lattulac|portolac|duphalac|laevolac/i.test(lower) && !/bust|sachet|polv/i.test(lower)) {
        return { modo: 'lattulosio', mlTotali: qNum >= 5 ? (qNum * giorniPeriodo) : 0, packSize: 1 };
      }

      // 7. Tutte le forme multidose: gocce, colliri (COLL./COLLIR), spray, inalatori, creme, pomate, sciroppi, clismi
      if (/gtt|gocce|puff|spray|inalat|respimat|aerosol|\bneb\.?(?:\s|$)|\bcoll(?:\.|\b)|collir|oftalm|crema|pomata|\bpom\.?(?:\s|$)|unguento|\bung\.?(?:\s|$)|\bgel\b|clism|microclism|peretta|sciropp|\bsci\.?(?:\s|$)|\bscir\.?(?:\s|$)|\bsoluz|\bsol\.(?:\s|$)|\bsosp/i.test(lower)) {
        return { modo: 'multidose', scatoleFisse: nMesi, fabbisogno: nMesi, packSize: 1 };
      }

// 8. Compresse, capsule e bustine orali con calcolo dei giorni effettivi
      const calcolaGiorniEffettivi = () => {
        if (typeof riga.gs === 'string' && /^[01]{7}$/.test(riga.gs)) {
          const mappaBitDay = [1, 2, 3, 4, 5, 6, 0]; // Lun..Dom
          const giorniSet = new Set();
          for (let i = 0; i < 7; i++) {
            if (riga.gs[i] === '1') giorniSet.add(mappaBitDay[i]);
          }
          return giorniSet.size > 0 ? contaGiorniSettimanaNelPeriodo(giorniSet, giorniPeriodo) : 0;
        }
        if (typeof riga.ev === 'number' && riga.ev > 0) return Math.ceil(giorniPeriodo / riga.ev);
        if (Array.isArray(riga.gd) && riga.gd.length > 0) return riga.gd.length * nMesi;
        if (typeof riga.vm === 'number' && riga.vm > 0) return riga.vm * nMesi;
        if (fr === 'alt' || fr === 'g2') return Math.ceil(giorniPeriodo / 2);
        if (fr === 'g3' || fr === 'h72') return Math.ceil(giorniPeriodo / 3);
        if (fr === 's1' || fr === 'g7') return contaGiorniSettimanaNelPeriodo(new Set([1]), giorniPeriodo);
        if (fr === 's2') return Math.ceil((2 * giorniPeriodo) / 7);
        if (fr === 'm1') return 1 * nMesi;
        if (fr === 'm2') return 2 * nMesi;

        // Intervalli testuali e parentesi (...)
        if (/gg\s*altern|giorni\s*altern|1\s*giorno\s*s[iì]\s*e\s*1\s*no|ogni\s*2\s*giorn/i.test(testoFreq)) return Math.ceil(giorniPeriodo / 2);
        if (/ogni\s*72\s*or/i.test(testoFreq)) return Math.ceil(giorniPeriodo / 3);
        const mOgniNGg = /\bogni\s*(\d{1,2})\s*(?:gg|giorn[io]?)\b/i.exec(testoFreq);
        if (mOgniNGg) {
          const step = parseInt(mOgniNGg[1], 10);
          if (step === 15) return 2 * nMesi;
          if (step === 30 || step === 31) return 1 * nMesi;
          if (step > 0) return Math.ceil(giorniPeriodo / step);
        }
        if (/quindic|ogni\s*2\s*sett/i.test(testoFreq)) return 2 * nMesi;
        if (/ogni\s*mese|mensil|1\s*(?:v\.?|volta)\s*(?:al|\/)\s*mese/i.test(testoFreq)) return 1 * nMesi;

        // Intervalli settimanali "dal X al Y"
        if (/dal\s*lun(?:ed[iì])?\s*al\s*mar/i.test(testoFreq)) return Math.ceil((2 * giorniPeriodo) / 7);
        if (/dal\s*lun(?:ed[iì])?\s*al\s*mer/i.test(testoFreq)) return Math.ceil((3 * giorniPeriodo) / 7);
        if (/dal\s*lun(?:ed[iì])?\s*al\s*gio/i.test(testoFreq)) return Math.ceil((4 * giorniPeriodo) / 7);
        if (/dal\s*lun(?:ed[iì])?\s*al\s*ven/i.test(testoFreq)) return Math.ceil((5 * giorniPeriodo) / 7);
        if (/dal\s*lun(?:ed[iì])?\s*al\s*sab/i.test(testoFreq)) return Math.ceil((6 * giorniPeriodo) / 7);
        if (/dal\s*ven(?:erd[iì])?\s*al\s*dom/i.test(testoFreq)) return Math.ceil((3 * giorniPeriodo) / 7);

        // Giorni specifici della settimana dentro (...) o nel testo (es. "(Giovedì)", "(Lunedì)", "(Lun, Mer, Ven)")
        const giorniSpecifici = estraiGiorniSettimanaDaTesto(testoFreq);
        if (giorniSpecifici.size > 0 && giorniSpecifici.size <= 6) {
          return contaGiorniSettimanaNelPeriodo(giorniSpecifici, giorniPeriodo);
        }

        const mSett = /\b([1-7])\s*(?:gg|giorni|volte|v\.?)\s*(?:a(?:lla)?|\/|x)\s*sett/i.exec(testoFreq);
        if (mSett) {
          const nVolte = parseInt(mSett[1], 10);
          if (nVolte === 1) return contaGiorniSettimanaNelPeriodo(new Set([1]), giorniPeriodo);
          return Math.ceil((nVolte * giorniPeriodo) / 7);
        }
        if (/settimanal/i.test(testoFreq)) return contaGiorniSettimanaNelPeriodo(new Set([1]), giorniPeriodo);

        const mMese = /\b([1-9])\s*(?:volte|v\.?)\s*(?:al|\/|x)\s*mese/i.exec(testoFreq);
        if (mMese) return parseInt(mMese[1], 10) * nMesi;
        return giorniPeriodo;
      };

      const ggEff = calcolaGiorniEffettivi();
      if (ggEff <= 0) return null;

      const fabb = Math.round(qNum * ggEff * 100) / 100;
      const pack = overridePack || (numPezziDb > 1 ? numPezziDb : getPackSizeLocale(nomeCompletoFarmaco));
      return { modo: 'unita', fabbisogno: fabb, packSize: pack };
    };

    const aggiungiRigaFarmaco = (riga, nomeCompletoFarmaco) => {
      const chiave = normalizzaChiaveFarmaco(nomeCompletoFarmaco);
      if (!chiave) return;

      const resFabb = calcolaFabbisognoRiga(riga, nomeCompletoFarmaco, chiave);
      if (!resFabb) return;

      const existing = farmaciMap.get(chiave);
      if (!existing) {
        farmaciMap.set(chiave, {
          farmaco: nomeCompletoFarmaco.replace(/\s+/g, ' ').trim(),
          count: 1,
          modo: resFabb.modo,
          packSize: resFabb.packSize,
          totFabbisogno: resFabb.fabbisogno || 0,
          mlTotali: resFabb.mlTotali || 0,
          scatoleFisse: resFabb.scatoleFisse || 0
        });
        return;
      }

      existing.count += 1;
      existing.farmaco = pulisciNomeDisplayAggregato(existing.farmaco) || existing.farmaco;

      if (resFabb.modo === 'unita' || resFabb.modo === 'insulina') {
        existing.totFabbisogno = Math.round((existing.totFabbisogno + (resFabb.fabbisogno || 0)) * 100) / 100;
      } else if (resFabb.modo === 'lattulosio') {
        existing.mlTotali = Math.round((existing.mlTotali + (resFabb.mlTotali || 0)) * 100) / 100;
      } else if (resFabb.modo === 'multidose' || resFabb.modo === 'fisso') {
        existing.scatoleFisse = Math.max(existing.scatoleFisse, resFabb.scatoleFisse || 0);
      }
    };

    if (tDatiOspite && tDatiOspite.grid) {
      const isBandaEsclusa = (bRiga) => {
        if (!bRiga || bRiga.k !== 'b') return false;
        if (bRiga.so === 1) return true;
        const tit = String(bRiga.t || '').toUpperCase();
        return /\bS\.?\s*O(?:\.|\b)|AL\s+BISOGNO|ENTERALE|FORTIMEL/i.test(tit);
      };
      const isProdottoEscluso = (nomeUp) =>
        /FORTIMEL|ENTERALE|NUTRISON|FRESUBIN|NUTRIDRINK|CUBITAN|MERITENE|DIASIP|RESOURCE|ENSURE|SONDINO/.test(nomeUp);

      // 1. Terapie Fronte (Orali - escluso S.O. ed Enterale)
      const terapieF = Array.isArray(tDatiOspite.grid.f)
        ? tDatiOspite.grid.f
        : Object.values(tDatiOspite.grid.f || {});

      let isSezioneEsclusaF = false;
      terapieF.forEach(riga => {
        if (!riga) return;
        if (riga.k === 'b') {
          isSezioneEsclusaF = isBandaEsclusa(riga);
          return;
        }
        if (isSezioneEsclusaF || (riga.k && riga.k !== 'd')) return;
        if (isTerapiaScaduta(riga.f)) return;
        const nomeFarmaco = (riga.n || riga.nome || '').trim();
        if (!nomeFarmaco) return;

        const nomeUpper = nomeFarmaco.toUpperCase();
        if (isProdottoEscluso(nomeUpper)) return;

        const dosaggio = (riga.d || riga.dosaggio || '').trim();
        const nomeCompletoFarmaco = `${nomeFarmaco} ${dosaggio}`.trim();

        aggiungiRigaFarmaco(riga, nomeCompletoFarmaco);
      });

      // 2. Terapie Retro (Altre vie - escluso S.O. ed Enterale)
      const terapieR = Array.isArray(tDatiOspite.grid.r)
        ? tDatiOspite.grid.r
        : Object.values(tDatiOspite.grid.r || {});

      let isSezioneSO = false;
      terapieR.forEach(riga => {
        if (!riga) return;
        if (riga.k === 'b') {
          isSezioneSO = isBandaEsclusa(riga);
          return;
        }
        if (isSezioneSO || (riga.k && riga.k !== 'd')) return;
        if (isTerapiaScaduta(riga.f)) return;

        const nomeFarmaco = (riga.n || riga.nome || '').trim();
        if (!nomeFarmaco) return;

        const nomeUpper = nomeFarmaco.toUpperCase();
        if (isProdottoEscluso(nomeUpper)) return;

        const dosaggio = (riga.d || riga.dosaggio || '').trim();
        const nomeCompletoFarmaco = `${nomeFarmaco} ${dosaggio}`.trim();

        aggiungiRigaFarmaco(riga, nomeCompletoFarmaco);
      });
    }

farmaciMap.forEach((item) => {
      let scatoleLorde = 0;
      let fabbisognoCp = item.totFabbisogno;

      if (item.modo === 'insulina') {
        const penne = Math.max(1, Math.ceil(item.totFabbisogno / 300));
        scatoleLorde = Math.ceil(penne / item.packSize);
        fabbisognoCp = penne;
      } else if (item.modo === 'lattulosio') {
        const fl = item.mlTotali > 0 ? Math.max(1, Math.ceil(item.mlTotali / 200)) : (1 * nMesi);
        scatoleLorde = fl;
        fabbisognoCp = fl;
      } else if (item.modo === 'multidose' || item.modo === 'fisso') {
        scatoleLorde = item.scatoleFisse;
        fabbisognoCp = item.scatoleFisse;
      } else {
        scatoleLorde = Math.ceil(item.totFabbisogno / item.packSize);
      }

      if (scatoleLorde > 0) {
        const matchArmadio = trovaFarmacoInArmadio(item.farmaco, medications);
        let scatole = scatoleLorde;
        let giacenzaArmadio = 0;
        let riservaAcc = 0;
        let giacenzaLibera = 0;
        let disponibileOspite = 0;

        if (matchArmadio) {
          giacenzaArmadio = getGiacenzaTotaleMed(matchArmadio.med);
          riservaAcc = Math.max(0, Number(matchArmadio.med?.targ_acc) || 0);
          giacenzaLibera = Math.max(0, giacenzaArmadio - riservaAcc);
          const disponibile = scorteResidueMap.get(matchArmadio.medKey) ?? 0;
          disponibileOspite = disponibile;
          const coperte = Math.min(disponibile, scatoleLorde);
          scatole = Math.max(0, scatoleLorde - coperte);
          scorteResidueMap.set(matchArmadio.medKey, Math.max(0, disponibile - coperte));
        }

        // Esporta sempre la riga: se coperta dall'armadio avrà scatole: 0 per verifica clinica
        farmaciOspite.push({
          farmaco: item.farmaco,
          scatole,
          scatoleLorde,
          giacenzaArmadio,
          riservaAcc,
          giacenzaLibera,
          disponibileOspite,
          packSize: item.packSize,
          fabbisognoCp
        });
      }
    });

    if (!mediciMap[medicoBase]) {
      mediciMap[medicoBase] = {
        medico: medicoBase,
        pazienti: []
      };
    }

    mediciMap[medicoBase].pazienti.push({
      nome: nomeOspite,
      piano: pianoNome,
      codiceFiscale,
      esenzione,
      farmaci: farmaciOspite
    });

    totalePazientiNonAcc++;
  });

  return {
    medici: mediciMap,
    totalePazienti: totalePazientiNonAcc
  };
}