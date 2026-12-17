/**
 * src/distributionAlerts.js
 * Logica di calcolo distribuzione e avvisi per reparto RSA
 * Piani di degenza: PT, 1, 2, 3
 * Magazzino / Scorta centrale: PL
 */

import { calcolaFabbisognoDaTerapie } from './calcScorte';

const STORAGE_KEY_CONFERMA = 'rsa_distribuzione_ack_v1';

/**
 * Verifica se l'avviso è stato già confermato dall'utente per il ciclo corrente.
 * Ritorna false (quindi l'avviso RESTA VISIBILE) finché non si clicca OK.
 */
export function getStatoConfermaDistribuzione() {
  try {
    const salvato = localStorage.getItem(STORAGE_KEY_CONFERMA);
    if (!salvato) return false;

    const { timestamp, ciclo } = JSON.parse(salvato);
    const oggi = new Date();
    const cicloCorrente = `${oggi.getFullYear()}-${oggi.getMonth() + 1}-${oggi.getDate() <= 15 ? 'Q1' : 'Q2'}`;

    // Se il ciclo (quindicina/mese) è lo stesso, la conferma è valida e non disturba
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

/**
 * Reset manuale della conferma (utile se si vuole forzare la riapertura dell'avviso)
 */
export function resetConfermaDistribuzione() {
  try {
    localStorage.removeItem(STORAGE_KEY_CONFERMA);
  } catch (e) {}
}

/**
 * Calcola le criticità di distribuzione per i singoli piani (PT, 1, 2, 3)
 * @param {Array} medications - Array farmaci dalla tabella medications
 * @param {Object} consumiPiani - Oggetto { [medKey]: { pt: n, 1: n, 2: n, 3: n } }
 */
// Logica di calcolo posologia (identica a FabbisognoTerapiePage)
function calcolaDoseFarmaco(item) {
  const nome = (item.n || '').trim();
  const nomeUpper = nome.toUpperCase();
  const qNum = Number(item.q) || 1;
  const fr = (item.fr || '').toLowerCase();

  if (nomeUpper.includes('FORTIMEL') || nomeUpper.includes('ENTERALE')) return null;

  if (/insulina|lantus|novorapid|humalog|toujeo|tresiba|abasaglar|fiasp|apidra|levemir|solostar|flexpen|kwikpen/i.test(nome)) {
    const uiGiorno = qNum > 0 ? qNum : 10;
    const uiMese = uiGiorno * 31;
    const penne = Math.max(1, Math.ceil(uiMese / 300));
    return { quantita_31gg: penne, unita: 'penne' };
  }

  const isSettimanale = /settiman|1\s*v.*sett|ogni\s*7|luned[iì]|marted[iì]|mercoled[iì]|gioved[iì]|venerd[iì]|sabato|domenica/i.test(nome) || fr === 's1';

  if (/dibase|colecalciferolo|vitamina\s*d/i.test(nome)) {
    if (/gtt|gocce/i.test(nome)) return { quantita_31gg: 1, unita: 'fl' };
    if (isSettimanale) return { quantita_31gg: 4, unita: 'fl' };
    if (/quindic|2\s*v.*mese|ogni\s*15/i.test(nome) || fr === 'm2') return { quantita_31gg: 2, unita: 'fl' };
    if (/mensil|1\s*v.*mese/i.test(nome) || fr === 'm1') return { quantita_31gg: 1, unita: 'fl' };
    return { quantita_31gg: 1, unita: 'fl' };
  }

  if (/dobetin|cianocobalamina|vitamina\s*b12/i.test(nome)) {
    if (isSettimanale) return { quantita_31gg: 4, unita: 'fiale' };
    if (/quindic|2\s*v.*mese|ogni\s*15/i.test(nome) || fr === 'm2') return { quantita_31gg: 2, unita: 'fiale' };
    if (/mensil|1\s*v.*mese/i.test(nome) || fr === 'm1') return { quantita_31gg: 1, unita: 'fiale' };
    return { quantita_31gg: 4, unita: 'fiale' };
  }

  if (/clexane|enoxaparina|seledie|fraxiparina|innohep/i.test(nome)) {
    const fialeGiorno = (qNum > 2) ? 1 : (qNum || 1);
    return { quantita_31gg: fialeGiorno * 31, unita: 'fiale' };
  }

  if (/cerott|cer\b|transderm/i.test(nome)) {
    if (isSettimanale) return { quantita_31gg: 4, unita: 'cer' };
    if (/72\s*h|3\s*giorn|ogni\s*3/i.test(nome) || fr === 'm10' || fr === 't3') {
      return { quantita_31gg: 10, unita: 'cer' };
    }
    return { quantita_31gg: qNum * 31, unita: 'cer' };
  }

  if (/gtt|gocce|puff|spray|inalat|collir|sciropp/i.test(nome)) {
    return { quantita_31gg: 1, unita: 'confez' };
  }

  if (fr === 'm1' || /1\s*volta\s*al\s*mese/i.test(nome)) {
    return { quantita_31gg: 1, unita: 'pz' };
  }

  return { quantita_31gg: qNum * 31, unita: 'cp' };
}

/**
 * Estrae le terapie dal payload Appwrite leggendo i 73 ospiti e i rispettivi piani (PT, 1, 2, 3)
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

    cercaOspitiProfondo(rawData);

    ospitiTrovati.forEach(({ key, data: val }) => {
      const pianoRaw = String(key.split('|')[0] || '').trim();
      let pianoCodice = 'PL';
      if (pianoRaw === '0') pianoCodice = 'PT';
      else if (pianoRaw === '1') pianoCodice = '1';
      else if (pianoRaw === '2') pianoCodice = '2';
      else if (pianoRaw === '3') pianoCodice = '3';

      const rawAcc = String(val.acc || val.a || '').trim().toUpperCase();
      const regimeOspite = (rawAcc === 'SI' || rawAcc === 'SÌ' || rawAcc === 'ACC') ? 'ACC' : 'NON_ACC';

      (val.grid?.f || []).forEach(item => {
        if (item.k === 'd' && item.n && item.n.trim()) {
          const dose = calcolaDoseFarmaco(item);
          if (dose) {
            terapieEstratte.push({
              farmaco: item.n.trim().toUpperCase(),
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
          isSezioneSO = Boolean(item.so === 1 || (item.t && item.t.toUpperCase().includes('S.O.')));
          return;
        }
        if (isSezioneSO) return;

        if (item.k === 'd' && item.n && item.n.trim()) {
          const dose = calcolaDoseFarmaco(item);
          if (dose) {
            terapieEstratte.push({
              farmaco: item.n.trim().toUpperCase(),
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

  medications.forEach(med => {
    const pa = (med.active_ingredient || '').trim().toUpperCase();
    const nc = (med.commercial_name || '').trim().toUpperCase();
    const packSize = Number(med.pack_size) > 0 ? Number(med.pack_size) : 30;

    const fabb = fabbisogno[pa] || fabbisogno[nc] || null;
    if (!fabb) return;

    const consumoTotale31gg = fabb.fabbisognoTotale || 0;
    if (consumoTotale31gg <= 0) return;

    const scortaMagazzinoPL = Number(med.qty_pl) || 0;

    const isAltoConsumo = (consumoTotale31gg / 31) >= 2 || (consumoTotale31gg / packSize) >= 2;

    pianiDegenza.forEach(p => {
      const fabbPiano31gg = Number(fabb.piani?.[p.id]) || 0;
      if (fabbPiano31gg <= 0) return;

      const consumoGgPiano = fabbPiano31gg / 31;
      const scatolePiano = Number(med[p.field]) || 0;
      const unitaDisponibili = scatolePiano * packSize;
      const giorniAutonomia = Math.floor(unitaDisponibili / (consumoGgPiano || 0.001));

      if (isAltoConsumo && giorniAutonomia < 14) {
        const fabbScatole14gg = Math.ceil((consumoGgPiano * 14) / packSize);
        const daConsegnare = Math.max(1, fabbScatole14gg - scatolePiano);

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
      }

      if (isPrimaSettimana && !isAltoConsumo && giorniAutonomia < 31) {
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
  const oggi = new Date();
  const giorno = oggi.getDate();
  const isPrimaSettimana = giorno >= 1 && giorno <= 7;

  // I 4 veri piani di degenza
  const pianiDegenza = [
    { id: 'pt', label: 'PT', field: 'qty_pt' },
    { id: '1',  label: 'Piano 1', field: 'qty_1' },
    { id: '2',  label: 'Piano 2', field: 'qty_2' },
    { id: '3',  label: 'Piano 3', field: 'qty_3' }
  ];

  const avvisiQuindicinali = []; // Farmaci alto consumo con scorta < 14 giorni
  const avvisiMensili = [];       // Farmaci normale consumo (1ª settimana) < 31 giorni

  medications.forEach(med => {
    const nome = (med.commercial_name || med.active_ingredient || '').trim().toUpperCase();
    const dosaggio = (med.dosage || '').trim();
    const key = `${nome}_${dosaggio}`;
    const packSize = Number(med.pack_size) > 0 ? Number(med.pack_size) : 1;

    // Giacenza nel magazzino centrale PL
    const scortaMagazzinoPL = Number(med.qty_pl) || 0;

    // Consumi estratti per questo farmaco nei vari piani
    const consumoFarmaco = consumiPiani[key] || consumiPiani[nome] || { pt: 0, '1': 0, '2': 0, '3': 0 };
    const consumoTotale = Object.values(consumoFarmaco).reduce((acc, val) => acc + (Number(val) || 0), 0);

    if (consumoTotale <= 0) return; // Se non usato da nessun ospite, salta

    // Criterio Alto Consumo: consumo totale reparto >= 2 unità/die o >= 2 scatole/mese
    const isAltoConsumo = consumoTotale >= 2 || ((consumoTotale * 31) / packSize) >= 2;

    pianiDegenza.forEach(p => {
      const consumoGgPiano = Number(consumoFarmaco[p.id]) || 0;
      if (consumoGgPiano <= 0) return; // Piano senza consumo per questo farmaco

      const scatolePiano = Number(med[p.field]) || 0;
      const unitaDisponibili = scatolePiano * packSize;
      const giorniAutonomia = Math.floor(unitaDisponibili / consumoGgPiano);

      // CASO 1: Alto consumo — controllo quindicinale (14 giorni)
      if (isAltoConsumo && giorniAutonomia < 14) {
        const fabbisognoScatole14gg = Math.ceil((consumoGgPiano * 14) / packSize);
        const daConsegnare = Math.max(0, fabbisognoScatole14gg - scatolePiano);

        avvisiQuindicinali.push({
          farmaco: med.commercial_name || med.active_ingredient,
          principioAttivo: med.active_ingredient || '',
          dosaggio: med.dosage || '',
          tipo: med.type || '',
          piano: p.label,
          scatoleAttuali: scatolePiano,
          giorniAutonomia,
          fabbisognoScatole: fabbisognoScatole14gg,
          daConsegnare,
          disponibiliInPL: scortaMagazzinoPL,
          tipoAvviso: 'ALTO_CONSUMO_14GG'
        });
      }

      // CASO 2: Normale consumo — prima settimana del mese (31 giorni)
      if (isPrimaSettimana && !isAltoConsumo && giorniAutonomia < 31) {
        const fabbisognoScatole31gg = Math.ceil((consumoGgPiano * 31) / packSize);
        const daConsegnare = Math.max(0, fabbisognoScatole31gg - scatolePiano);

        avvisiMensili.push({
          farmaco: med.commercial_name || med.active_ingredient,
          principioAttivo: med.active_ingredient || '',
          dosaggio: med.dosage || '',
          tipo: med.type || '',
          piano: p.label,
          scatoleAttuali: scatolePiano,
          giorniAutonomia,
          fabbisognoScatole: fabbisognoScatole31gg,
          daConsegnare,
          disponibiliInPL: scortaMagazzinoPL,
          tipoAvviso: 'MENSILE_31GG'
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