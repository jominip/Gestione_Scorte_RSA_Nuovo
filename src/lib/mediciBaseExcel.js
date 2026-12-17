// src/mediciBaseService.js

/**
 * Standardizza il nome del farmaco nel formato richiesto (es. LASIX 25mg CP, DIBASE 25000ui FL).
 */
function formattaNomeStandard(nome) {
  if (!nome) return '';
  let f = String(nome).trim().toUpperCase();

  f = f.replace(/\bCOMPRESSE\b|\bCOMPRESSA\b/g, 'CP');
  f = f.replace(/\bGOCCE\b/g, 'GTT');
  f = f.replace(/\bFLACONI\b|\bFLACONE\b/g, 'FL');
  f = f.replace(/\bFIALE\b|\bFIALA\b/g, 'F');
  f = f.replace(/\bCEROTTI\b|\bCEROTTO\b/g, 'CER');

  f = f.replace(/(\d+(?:[.,]\d+)?)\s*(MG\/ML|MCG\/ML)\b/g, '$1$2'.toLowerCase());
  f = f.replace(/(\d+(?:[.,]\d+)?)\s*(MG|ML|MCG|G)\b/g, (_, n, u) => `${n}${u.toLowerCase()}`);
  f = f.replace(/(\d+(?:[.,]\d+)?)\s*(?:U\.?I\.?|UI)\b/g, '$1ui');

  return f;
}

/**
 * Calcola i pezzi per scatola e le quantità mensili in base alla forma del farmaco.
 */
function calcolaDoseEPackSize(item, giorniPeriodo) {
  const nome = (item.n || item.nome || '').trim();
  const nomeUpper = nome.toUpperCase();
  const qNum = Number(item.q || item.quantita) || 1;
  const fr = String(item.fr || item.frequenza || '').toLowerCase();

  if (nomeUpper.includes('FORTIMEL') || nomeUpper.includes('ENTERALE')) return null;

  let fabbisognoTotale = qNum * giorniPeriodo;
  let packSize = 30; // default compresse

  // Insuline
  if (/insulina|lantus|novorapid|humalog|toujeo|tresiba|abasaglar|fiasp|apidra|levemir|solostar|flexpen|kwikpen/i.test(nome)) {
    const uiGiorno = qNum > 0 ? qNum : 10;
    const uiPeriodo = uiGiorno * giorniPeriodo;
    const penne = Math.max(1, Math.ceil(uiPeriodo / 300));
    fabbisognoTotale = penne;
    packSize = 5;
  }
  // Dibase / Vitamina D
  else if (/dibase|colecalciferolo|vitamina\s*d/i.test(nome)) {
    packSize = 1;
    const isSettimanale = /settiman|1\s*v.*sett|ogni\s*7/i.test(nome) || fr === 's1';
    if (/gtt|gocce/i.test(nome)) fabbisognoTotale = 1;
    else if (isSettimanale) fabbisognoTotale = Math.ceil(giorniPeriodo / 7);
    else fabbisognoTotale = Math.ceil(giorniPeriodo / 31);
  }
  // Dobetin / B12
  else if (/dobetin|cianocobalamina|vitamina\s*b12/i.test(nome)) {
    packSize = 5;
    fabbisognoTotale = Math.ceil(giorniPeriodo / 7);
  }
  // Clexane / Eparina
  else if (/clexane|enoxaparina|seledie|fraxiparina|innohep/i.test(nome)) {
    packSize = 6;
    fabbisognoTotale = (qNum > 2 ? 1 : (qNum || 1)) * giorniPeriodo;
  }
  // Cerotti
  else if (/cerott|cer\b|transderm|fentanil|buprenorfina|transtec|matrifen/i.test(nome)) {
    packSize = 5;
    if (/72\s*h|3\s*giorn|ogni\s*3/i.test(nome) || fr === 'm10' || fr === 't3') {
      fabbisognoTotale = Math.ceil(giorniPeriodo / 3);
    } else {
      fabbisognoTotale = qNum * giorniPeriodo;
    }
  }
  // Gocce, sciroppi, flaconi
  else if (/gtt|gocce|puff|spray|inalat|collir|sciropp|fl\b|flacone/i.test(nome)) {
    packSize = 1;
    fabbisognoTotale = Math.ceil(giorniPeriodo / 31);
  }

  const scatole = Math.max(1, Math.ceil(fabbisognoTotale / packSize));

  return {
    farmaco: formattaNomeStandard(nome),
    scatole: scatole
  };
}

/**
 * Estrae i pazienti Non Acc raggruppati per Medico di Base usando la ricerca profonda delle terapie.
 */
export function estraiPazientiNonAccPerMedici(statoJson, giorniPeriodo = 31) {
  if (!statoJson) return { medici: {}, totalePazienti: 0 };

  const pianiNomi = ['Terra', '1° Piano', '2° Piano', '3° Piano'];
  const listaDati = statoJson.manuali?.listaDati || {};

  // 1. Ricerca ricorsiva profonda di tutti i fogli terapie presenti nel JSON
  const ospitiTrovati = [];
  const cercaOspitiProfondo = (obj, path = '') => {
    if (!obj || typeof obj !== 'object') return;
    if (obj.grid && (Array.isArray(obj.grid.f) || Array.isArray(obj.grid.r))) {
      ospitiTrovati.push({ key: path, data: obj });
      return;
    }
    Object.entries(obj).forEach(([k, v]) => {
      if (v && typeof v === 'object' && !Array.isArray(v) && k !== 'grid') {
        cercaOspitiProfondo(v, k);
      }
    });
  };

  cercaOspitiProfondo(statoJson);

  const mediciMap = {};
  let totalePazientiNonAcc = 0;

  // 2. Analizza ogni ospite individuato
  ospitiTrovati.forEach(({ key, data: val }) => {
    const parti = String(key || '').split('|');
    const piRaw = parti[0] || '0';
    const pi = parseInt(piRaw, 10);
    const nomeOspite = parti.slice(1).join('|').trim();

    if (!nomeOspite) return;

    // Recupera dati anagrafici da listaDati
    const datiAnagrafici = listaDati[key] || listaDati[`${pi}|${nomeOspite}`] || {};

    // Determina se l'ospite è "Non Acc"
    const rawAcc = String(val.acc || val.a || datiAnagrafici.a || '').trim().toUpperCase();
    const isAccreditato = rawAcc === 'ACC' || rawAcc === 'SI' || rawAcc === 'SÌ';

    if (isAccreditato) return; // Saltiamo gli accreditati

    const medicoBase = (datiAnagrafici.m || 'MEDICO NON SPECIFICATO').trim();
    const codiceFiscale = datiAnagrafici.c || '';
    const esenzione = datiAnagrafici.e || '';
    const pianoNome = pianiNomi[pi] || `Piano ${pi}`;

    // 3. Estrazione dei farmaci attivi da grid.f (orali fissi) e grid.r (altre vie)
    const farmaciMappa = new Map();

    const processaRiga = (riga) => {
      if (!riga || riga.k !== 'd' || !riga.n) return;
      const res = calcolaDoseEPackSize(riga, giorniPeriodo);
      if (!res || !res.farmaco) return;

      const farmacoNome = res.farmaco;
      if (farmaciMappa.has(farmacoNome)) {
        farmaciMappa.set(farmacoNome, farmaciMappa.get(farmacoNome) + res.scatole);
      } else {
        farmaciMappa.set(farmacoNome, res.scatole);
      }
    };

    // Terapie fisse
    (val.grid.f || []).forEach(processaRiga);

    // Altre vie (escludendo al bisogno / S.O.)
    let isSO = false;
    (val.grid.r || []).forEach(item => {
      if (item.k === 'b') {
        isSO = Boolean(item.so === 1 || (item.t && item.t.toUpperCase().includes('S.O.')));
        return;
      }
      if (!isSO) processaRiga(item);
    });

    const listaFarmaci = Array.from(farmaciMappa.entries()).map(([farmaco, scatole]) => ({
      farmaco,
      scatole
    }));

    // Ordinamento alfabetico dei farmaci per il foglio del paziente
    listaFarmaci.sort((a, b) => a.farmaco.localeCompare(b.farmaco, 'it', { sensitivity: 'base' }));

    // Raggruppamento per Medico di Base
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
      farmaci: listaFarmaci
    });

    totalePazientiNonAcc++;
  });

  return {
    medici: mediciMap,
    totalePazienti: totalePazientiNonAcc
  };
}