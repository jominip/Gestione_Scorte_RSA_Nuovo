// src/mediciBaseService.js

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
  if (/fl|flacone|flaconi|gtt|gocce|puff|spray|inalat|aerosol|neb|\bcoll(?:\.|\b)|collir|oftalm|crema|pomata|\bpom\.?|unguento|\bung\.?|gel|clism|microclism|peretta|sciropp|\bsci\.?(?:\s|$)|\bscir\.?(?:\s|$)|\bsoluz|\bsol\.(?:\s|$)|\bsosp/i.test(lower)) return 1;
  if (/insulina|lantus|novorapid|humalog|toujeo|tresiba|abasaglar|fiasp|apidra|levemir|solostar|flexpen|kwikpen/i.test(lower)) return 5;
  if (/clexane|enoxaparina/i.test(lower)) return /6000|8000|10000/.test(lower) ? 10 : 6;
  if (/dobetin|cianocobalamina|b12/i.test(lower)) return 5;
  if (/cerott|cer\b|transderm|fentanil|buprenorfina|transtec|matrifen/i.test(lower)) return 5;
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

/**
 * Estrae i pazienti Non Acc raggruppati per Medico di Base leggendo in modo compatibile da Schede RSA.
 */
export function estraiPazientiNonAccPerMedici(statoJson, giorniPeriodo = 31) {
  if (!statoJson) return { medici: {}, totalePazienti: 0 };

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

    if (tDatiOspite && tDatiOspite.grid) {
      // 1. Terapie Fronte (Orali)
      const terapieF = Array.isArray(tDatiOspite.grid.f)
        ? tDatiOspite.grid.f
        : Object.values(tDatiOspite.grid.f || {});

      terapieF.forEach(riga => {
        if (!riga || (riga.k && riga.k !== 'd')) return;
        const nomeFarmaco = (riga.n || riga.nome || '').trim();
        if (!nomeFarmaco) return;

        const nomeUpper = nomeFarmaco.toUpperCase();
        if (nomeUpper.includes('FORTIMEL') || nomeUpper.includes('ENTERALE')) return;

        const dosaggio = (riga.d || riga.dosaggio || '').trim();
        const nomeCompletoFarmaco = `${nomeFarmaco} ${dosaggio}`.trim();

        const qtaGiornaliera = parseQuantitaDoseLocale(riga.q || riga.quantita);
        const packSize = getPackSizeLocale(nomeCompletoFarmaco);
        const fabbisognoTotaleCp = Math.round(qtaGiornaliera * giorniPeriodo * 100) / 100;
        const scatoleNecessarie = Math.ceil(fabbisognoTotaleCp / packSize);

        if (scatoleNecessarie > 0) {
          farmaciOspite.push({
            farmaco: nomeCompletoFarmaco,
            scatole: scatoleNecessarie,
            packSize,
            fabbisognoCp: fabbisognoTotaleCp
          });
        }
      });

      // 2. Terapie Retro (Altre vie - escluso S.O.)
      const terapieR = Array.isArray(tDatiOspite.grid.r)
        ? tDatiOspite.grid.r
        : Object.values(tDatiOspite.grid.r || {});

      let isSezioneSO = false;
      terapieR.forEach(riga => {
        if (!riga) return;
        if (riga.k === 'b') {
          isSezioneSO = Boolean(riga.so === 1 || (riga.t && riga.t.toUpperCase().includes('S.O.')));
          return;
        }
        if (isSezioneSO || (riga.k && riga.k !== 'd')) return;

        const nomeFarmaco = (riga.n || riga.nome || '').trim();
        if (!nomeFarmaco) return;

        const nomeUpper = nomeFarmaco.toUpperCase();
        if (nomeUpper.includes('FORTIMEL') || nomeUpper.includes('ENTERALE')) return;

        const dosaggio = (riga.d || riga.dosaggio || '').trim();
        const nomeCompletoFarmaco = `${nomeFarmaco} ${dosaggio}`.trim();

        const qtaGiornaliera = parseQuantitaDoseLocale(riga.q || riga.quantita);
        const packSize = getPackSizeLocale(nomeCompletoFarmaco);
        const fabbisognoTotaleCp = Math.round(qtaGiornaliera * giorniPeriodo * 100) / 100;
        const scatoleNecessarie = Math.ceil(fabbisognoTotaleCp / packSize);

        if (scatoleNecessarie > 0) {
          farmaciOspite.push({
            farmaco: nomeCompletoFarmaco,
            scatole: scatoleNecessarie,
            packSize,
            fabbisognoCp: fabbisognoTotaleCp
          });
        }
      });
    }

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