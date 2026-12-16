// src/statoService.js
import { appwriteSupabase } from './lib/appwrite';

/**
 * Legge la tabella 'stato' da Appwrite in SOLA LETTURA
 * per ricavare i dati del Foglio Terapie (ospiti e terapie).
 */
export async function caricaStatoTerapie() {
  try {
    const { data, error } = await appwriteSupabase
      .from('stato')
      .select('*');

    if (error) {
      console.error("Errore lettura stato terapie:", error);
      return { success: false, error: error.message, data: null };
    }

    return { success: true, data: data, error: null };
  } catch (err) {
    console.error("Errore imprevisto durante la lettura dello stato:", err);
    return { success: false, error: err.message || 'Errore sconosciuto', data: null };
  }
}