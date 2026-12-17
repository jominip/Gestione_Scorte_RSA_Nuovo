// src/lib/mediciBaseExcel.js
import * as XLSX from 'xlsx';

/**
 * Genera e scarica un file Excel per un Medico di Base specifico.
 * Il file contiene un foglio per ogni paziente del medico, con il tracciato richiesto.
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
    // Tracciato record richiesto:
    const wsData = [
      ["Cognome e nome", paziente.nome || ""],
      ["Codice fiscale", paziente.codiceFiscale || ""],
      ["Codice esenzione", paziente.esenzione || ""],
      [], // Riga vuota
      ["Farmaco", "Scatole"]
    ];

    // Aggiungiamo i farmaci del paziente
    if (paziente.farmaci && paziente.farmaci.length > 0) {
      paziente.farmaci.forEach(f => {
        wsData.push([f.farmaco, f.scatole]);
      });
    } else {
      wsData.push(["Nessun farmaco attivo", 0]);
    }

    const ws = XLSX.utils.aoa_to_sheet(wsData);

    // Nome del foglio (massimo 31 caratteri, senza caratteri non validi per Excel)
    let nomeFoglio = (paziente.nome || `Paziente ${index + 1}`).substring(0, 31);
    nomeFoglio = nomeFoglio.replace(/[\/\\?\*\[\]:]/g, '_');

    // Assicuriamoci che il nome del foglio sia unico nel workbook
    let sheetNameUnique = nomeFoglio;
    let counter = 1;
    while (workbook.SheetNames.includes(sheetNameUnique)) {
      sheetNameUnique = `${nomeFoglio.substring(0, 27)}_${counter}`;
      counter++;
    }

    XLSX.utils.book_append_sheet(workbook, ws, sheetNameUnique);
  });

  // Nome del file Excel basato sul medico
  const nomeMedicoPulito = (medicoObj.medico || "Medico").replace(/[\/\\?\*\[\]:]/g, '_');
  const fileName = `Ricette_${nomeMedicoPulito}.xlsx`;

  // Download del file Excel
  XLSX.writeFile(workbook, fileName);
}