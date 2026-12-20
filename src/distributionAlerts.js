/**
 * src/distributionAlerts.js
 * Logica di calcolo distribuzione e avvisi per reparto RSA
 * Piani di degenza: PT, 1, 2, 3
 * Magazzino / Scorta centrale: PL
 */

import { calcolaFabbisognoDaTerapie } from './calcScorte';
import { formattaNomeStandard } from './medicationMapping';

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

// Logica di calcolo posologia (identica a FabbisognoTerapiePage)
function calcolaDoseFarmaco(item) {
  const nome = (item.n || '').trim();
  const nomeUpper = nome.toUpperCase();
  const qNum = parseQuantitaDose(item.q);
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

(val.grid?.f || []).forEach(item => {
        if (item.k === 'd' && item.n && item.n.trim()) {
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
          isSezioneSO = Boolean(item.so === 1 || (item.t && item.t.toUpperCase().includes('S.O.')));
          return;
        }
        if (isSezioneSO) return;

        if (item.k === 'd' && item.n && item.n.trim()) {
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

  const getPackSizeSicuro = (med, unita) => {
    const info = `${med.active_ingredient || ''} ${med.commercial_name || ''} ${med.item_type || ''}`.toLowerCase();
    if (unita === 'fl' || unita === 'confez' || /gocce|gtt|sciropp|collir|crema|pomata|spray|inalat|puff/i.test(info)) return 1;
    if (unita === 'penne' || /insulina|lantus|humalog|novorapid|tresiba|toujeo/i.test(info)) return 5;
    if (/clexane|enoxaparina/i.test(info)) return 6;
    if (/dobetin|cianocobalamina/i.test(info) || unita === 'fiale' || /fial/i.test(info)) return 5;
    if (/fentanil|buprenorfina|transtec|matrifen|cerott/i.test(info) || unita === 'cer') return 5;
    const pSize = Number(med.pack_size || med.pezzi_confezione || 0);
    if (pSize > 1) return pSize;
    return 30;
  };

  medications.forEach(med => {
    if (med.category && med.category !== 'farmaco') return;

    const pa = formattaNomeStandard(med.active_ingredient || '');
    const ncRaw = med.commercial_name && med.commercial_name !== '—' ? med.commercial_name : '';
    const nc = formattaNomeStandard(ncRaw);
    const dosRaw = med.dosage && med.dosage !== '—' ? med.dosage : '';
    const dos = formattaNomeStandard(dosRaw);

    if (!pa && !nc) return;

    // Cerca nel fabbisogno tutte le voci che corrispondono a questo farmaco + dosaggio
    const corrispondenze = vociFabbisogno.filter(([chiave]) => {
      const ch = chiave.toUpperCase();
      const dosLower = dos.toLowerCase();

      const matchNome = (nc && nc.length > 2 && ch.includes(nc)) || (pa && pa.length > 2 && ch.includes(pa));
      if (!matchNome) return false;

      // Se il farmaco in armadio ha un dosaggio specifico (es. 100mg vs 400mg), deve combaciare
      if (dosLower && dosLower !== '—') {
        return ch.toLowerCase().includes(dosLower);
      }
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