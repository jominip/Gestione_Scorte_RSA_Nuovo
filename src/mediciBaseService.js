// src/mediciBaseService.js

/**
 * Calcola il numero di pezzi per scatola in base al nome del farmaco.
 */
function getPackSizeLocale(nomeFarmaco) {
  const lower = (nomeFarmaco || '').toLowerCase();
  if (/fl|flacone|flaconi|gtt|gocce|spray|inalat|collir|sciropp/i.test(lower)) return 1;
  if (/insulina|lantus|novorapid|humalog|toujeo|tresiba|abasaglar|fiasp|apidra|levemir|solostar|flexpen|kwikpen/i.test(lower)) return 5;
  if (/clexane|enoxaparina/i.test(lower)) return 6;
  if (/dobetin|cianocobalamina|b12/i.test(lower)) return 5;
  if (/cerott|cer\b|transderm|fentanil|buprenorfina|transtec|matrifen/i.test(lower)) return 5;
  return 30; // Default compresse
}

/**
 * Estrae i pazienti Non Acc raggruppati per Medico di Base leggendo direttamente da manuali.listaDati e terapie.
 */
export function estraiPazientiNonAccPerMedici(statoJson, giorniPeriodo = 31) {
  if (!statoJson) return { medici: {}, totalePazienti: 0 };

  const pianiNomi = ['Terra', '1° Piano', '2° Piano', '3° Piano'];
  const listaDati = statoJson.manuali?.listaDati || {};
  const terapieData = statoJson.terapie || {};

  const mediciMap = {};
  let totalePazientiNonAcc = 0;

  // Scansiona tutte le chiavi in listaDati (es. "0|ROSSI MARIO")
  Object.keys(listaDati).forEach(chiave => {
    const parts = chiave.split('|');
    if (parts.length < 2) return;

    const pi = parseInt(parts[0], 10);
    const nomeOspite = parts.slice(1).join('|').trim();
    if (!nomeOspite || isNaN(pi)) return;

    const datiAnagrafici = listaDati[chiave];
    // Filtriamo solo i "Non Acc"
    if (!datiAnagrafici || datiAnagrafici.a !== 'Non Acc') return;

    const medicoBase = (datiAnagrafici.m || 'MEDICO NON SPECIFICATO').trim();
    const codiceFiscale = datiAnagrafici.c || '';
    const esenzione = datiAnagrafici.e || '';
    const pianoNome = pianiNomi[pi] || `Piano ${pi}`;

    // Recupera le terapie dell'ospite dalla stessa chiave esatta
    const tDatiOspite = terapieData[chiave];
    const farmaciOspite = [];

    if (tDatiOspite && tDatiOspite.grid) {
      const griglie = [tDatiOspite.grid.f, tDatiOspite.grid.r];
      
      griglie.forEach(grid => {
        if (!grid || typeof grid !== 'object') return;
        Object.keys(grid).forEach(rowKey => {
          const riga = grid[rowKey];
          if (!riga) return;
          
          const nomeFarmaco = (riga.n || riga.nome || '').trim();
          const dosaggio = (riga.d || riga.dosaggio || '').trim();
          if (!nomeFarmaco) return;

          const qtaGiornaliera = parseFloat(riga.q || riga.quantita || 1) || 1;
          const nomeCompletoFarmaco = `${nomeFarmaco} ${dosaggio}`.trim();
          
          const packSize = getPackSizeLocale(nomeCompletoFarmaco);
          const fabbisognoTotaleCp = qtaGiornaliera * giorniPeriodo;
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