// src/components/SincronizzazioneTerapieCard.jsx
import React, { useState } from 'react';
import { caricaStatoTerapie } from '../statoService';
import { calcolaFabbisognoDaTerapie } from '../utils/calcScorte';

export default function SincronizzazioneTerapieCard() {
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const [risultati, setRisultati] = useState(null);

  const handleSincronizza = async () => {
    setLoading(true);
    setErrorMsg(null);
    
    try {
      // 1. Carica lo stato da Appwrite in sola lettura
      const res = await caricaStatoTerapie();
      
      if (!res.success) {
        setErrorMsg("Impossibile caricare i dati dal Foglio Terapie: " + (res.error || 'Errore sconosciuto'));
        setLoading(false);
        return;
      }

      // 2. Estrai la lista delle terapie dal JSON globale
      const datiStato = res.data;
      let terapieEstratte = [];

      if (Array.isArray(datiStato)) {
        datiStato.forEach(row => {
          if (row.payload && typeof row.payload === 'string') {
            try {
              const parsed = JSON.parse(row.payload);
              if (parsed.terapie) terapieEstratte.push(...parsed.terapie);
            } catch (e) {}
          } else if (row.terapie && Array.isArray(row.terapie)) {
            terapieEstratte.push(...row.terapie);
          }
        });
      }

      // 3. Calcola il fabbisogno a 31 giorni
      const fabbisognoCalcolato = calcolaFabbisognoDaTerapie(terapieEstratte);
      setRisultati(fabbisognoCalcolato);

    } catch (err) {
      setErrorMsg("Errore imprevisto durante l'elaborazione: " + (err.message || 'Errore'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ background: '#fff', padding: '20px', borderRadius: '8px', boxShadow: '0 2px 4px rgba(0,0,0,0.1)', margin: '20px 0' }}>
      <h3>Controllo Fabbisogno Terapie (31 Giorni)</h3>
      <p style={{ color: '#666', fontSize: '14px' }}>
        Sincronizza i dati dal Foglio Terapie per calcolare le scorte necessarie.
      </p>

      {/* Banner Rosso per gli Errori */}
      {errorMsg && (
        <div style={{ background: '#ffebee', color: '#c62828', padding: '12px', borderRadius: '4px', margin: '10px 0', border: '1px solid #ef9a9a' }}>
          <strong>Attenzione:</strong> {errorMsg}
        </div>
      )}

      <button 
        type="button"
        onClick={handleSincronizza} 
        disabled={loading}
        style={{ background: '#1976d2', color: '#fff', border: 'none', padding: '10px 20px', borderRadius: '4px', cursor: 'pointer', fontWeight: 'bold' }}
      >
        {loading ? 'Elaborazione in corso...' : 'Calcola Fabbisogno Terapie'}
      </button>

      {/* Visualizzazione dei risultati */}
      {risultati && (
        <div style={{ marginTop: '20px' }}>
          <h4>Risultati Calcolati:</h4>
          <pre style={{ background: '#f5f5f5', padding: '10px', borderRadius: '4px', maxHeight: '200px', overflowY: 'auto', fontSize: '12px' }}>
            {JSON.stringify(risultati, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}