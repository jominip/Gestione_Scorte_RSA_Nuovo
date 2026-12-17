// src/lib/mediciBaseExcel.js
import XLSX from 'xlsx-js-style';

/**
 * Genera e scarica un file Excel per un Medico di Base specifico.
 * Struttura identica alla richiesta (Colonna A per etichette/farmaci, Colonna B per valori/scatole).
 */
export function esportaExcelMedico(medicoObj, onError) {
  if (!medicoObj || !medicoObj.pazienti || medicoObj.pazienti.length === 0) {
    if (typeof onError === 'function') {
      onError('Nessun paziente trovato per questo medico.');
    }
    return;
  }

  const workbook = XLSX.utils.book_new();

  medicoObj.pazienti.forEach((paziente, index) => {
    // Struttura righe:
    // Riga 1: Cognome e nome | [Nome Paziente]
    // Riga 2: Codice fiscale | [Codice Fiscale]
    // Riga 3: Codice esenzione | [Codice Esenzione]
    // Riga 4: (Vuota)
    // Riga 5: Farmaco | Scatole
    // Riga 6+: [Nome Farmaco] | [Numero Scatole]
    const wsData = [
      ["Cognome e nome", paziente.nome || ""],
      ["Codice fiscale", paziente.codiceFiscale || ""],
      ["Codice esenzione", paziente.esenzione || ""],
      [], // Riga 4 vuota
      ["Farmaco", "Scatole"] // Riga 5 intestazioni tabella
    ];

    // Inserimento farmaci calcolati per il paziente
    if (paziente.farmaci && paziente.farmaci.length > 0) {
      paziente.farmaci.forEach(f => {
        wsData.push([f.farmaco, Number(f.scatole) || 0]);
      });
    } else {
      wsData.push(["Nessun farmaco attivo", 0]);
    }

    const ws = XLSX.utils.aoa_to_sheet(wsData);

    // Misure esatte delle colonne come da immagine (nessun testo tagliato)
    ws['!cols'] = [
      { wch: 38 }, // Colonna A: accoglie etichette e nomi farmaci per intero
      { wch: 22 }  // Colonna B: proporzionata per anagrafica e colonna Scatole
    ];

    // Misure altezze righe: righe dati 19pt, riga 4 di stacco 12pt, riga 5 intestazione 22pt
    const altezzeRighe = [{ hpt: 19 }, { hpt: 19 }, { hpt: 19 }, { hpt: 12 }, { hpt: 22 }];
    const numFarmaci = (paziente.farmaci && paziente.farmaci.length > 0) ? paziente.farmaci.length : 1;
    for (let r = 0; r < numFarmaci; r++) {
      altezzeRighe.push({ hpt: 19 });
    }
    ws['!rows'] = altezzeRighe;

    // Stili grafici: bordi sottili neri identici alla tabella di riferimento
    const borderThin = {
      top: { style: 'thin', color: { rgb: '000000' } },
      bottom: { style: 'thin', color: { rgb: '000000' } },
      left: { style: 'thin', color: { rgb: '000000' } },
      right: { style: 'thin', color: { rgb: '000000' } }
    };

    // 1. Grassetto sul nome dell'ospite in B1
    if (ws['B1']) {
      ws['B1'].s = { font: { name: 'Calibri', sz: 11, bold: true }, alignment: { vertical: 'center' } };
    }

    // 2. Intestazione tabella (riga 5): Grassetto + Sfondo Grigio (#D9D9D9) + Bordi
    if (ws['A5']) {
      ws['A5'].s = {
        font: { name: 'Calibri', sz: 11, bold: true },
        fill: { fgColor: { rgb: 'D9D9D9' } },
        border: borderThin,
        alignment: { vertical: 'center' }
      };
    }
    if (ws['B5']) {
      ws['B5'].s = {
        font: { name: 'Calibri', sz: 11, bold: true },
        fill: { fgColor: { rgb: 'D9D9D9' } },
        border: borderThin,
        alignment: { horizontal: 'center', vertical: 'center' }
      };
    }

    // 3. Tabella dei farmaci (dalla riga 6 in giù): Bordi visibili e colonna Scatole CENTRATA
    for (let r = 5; r < 5 + numFarmaci; r++) {
      const cellA = ws[XLSX.utils.encode_cell({ r, c: 0 })];
      if (cellA) {
        cellA.s = { font: { name: 'Calibri', sz: 11 }, border: borderThin, alignment: { vertical: 'center' } };
      }
      const cellB = ws[XLSX.utils.encode_cell({ r, c: 1 })];
      if (cellB) {
        cellB.s = { font: { name: 'Calibri', sz: 11 }, border: borderThin, alignment: { horizontal: 'center', vertical: 'center' } };
      }
    }

    // Nome del foglio per paziente (massimo 31 caratteri consentiti da Excel)
    let nomeFoglio = (paziente.nome || `Paziente ${index + 1}`).substring(0, 31);
    nomeFoglio = nomeFoglio.replace(/[\/\\?\*\[\]:]/g, '_');

    // Assicuriamoci che ogni foglio abbia un nome unico
    let sheetNameUnique = nomeFoglio;
    let counter = 1;
    while (workbook.SheetNames.includes(sheetNameUnique)) {
      sheetNameUnique = `${nomeFoglio.substring(0, 27)}_${counter}`;
      counter++;
    }

    XLSX.utils.book_append_sheet(workbook, ws, sheetNameUnique);
  });

  // Nome del file Excel con il nome del Medico
  const nomeMedicoPulito = (medicoObj.medico || "Medico").replace(/[\/\\?\*\[\]:]/g, '_');
  const fileName = `Ricette_${nomeMedicoPulito}.xlsx`;

  // Download del file Excel
  XLSX.writeFile(workbook, fileName);
}