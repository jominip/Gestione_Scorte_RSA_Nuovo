// src/components/MediciBaseTab.tsx
import React, { useState, useEffect } from 'react';
import { caricaStatoTerapie } from '../statoService';
import { estraiPazientiNonAccPerMedici } from '../mediciBaseService';
import { esportaExcelMedico } from '../lib/mediciBaseExcel';
import { supabase, type Medication } from '../lib/supabase';

interface MediciBaseTabProps {
  medications?: Medication[];
}

export const MediciBaseTab: React.FC<MediciBaseTabProps> = ({ medications: medicationsProp = [] }) => {
  const [loading, setLoading] = useState(true);
  const [statoData, setStatoData] = useState<any>(null);
  const [medications, setMedications] = useState<Medication[]>(medicationsProp);
  const [giorni, setGiorni] = useState<number>(31); // 31 = 1 mese, 62 = 2 mesi
  const [bannerMsg, setBannerMsg] = useState<{ text: string; type: 'error' | 'success' } | null>(null);
  const [verificaMedico, setVerificaMedico] = useState<any | null>(null);

  useEffect(() => {
    caricaDatiStato();
  }, []);

  const caricaDatiStato = async () => {
    setLoading(true);
    setBannerMsg(null);

    const [res, medsRes] = await Promise.all([
      caricaStatoTerapie(),
      supabase.from('medications').select('*'),
    ]);

    if (medsRes.error) {
      if (medicationsProp.length > 0) {
        setMedications(medicationsProp);
      } else {
        setBannerMsg({
          text: 'Attenzione: impossibile caricare le giacenze dell’armadio da Supabase.',
          type: 'error',
        });
      }
    } else {
      setMedications((medsRes.data || []) as Medication[]);
    }

    if (res.success && res.data && res.data.length > 0) {
      setStatoData(res.data[0]);
    } else {
      setBannerMsg({ text: 'Errore nel caricamento dei dati da Appwrite.', type: 'error' });
    }
    setLoading(false);
  };

  const risultato = statoData
    ? estraiPazientiNonAccPerMedici(statoData, giorni, medications)
    : { medici: {}, totalePazienti: 0 };
  const listaMedici = Object.values(risultato.medici) as any[];

  return (
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-6">
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
        <h1 className="text-2xl font-bold text-gray-900 mb-2">Prescrizioni Medici di Base (Ospiti Non Acc)</h1>
        <p className="text-gray-600 text-sm mb-4">
          Genera i file Excel per i medici di base dei pazienti in regime "Non Acc". Ogni file conterrà un foglio Excel separato per ciascun paziente associato a quel medico.
        </p>

        {/* Selettore Periodo */}
        <div className="flex flex-wrap items-center gap-4 bg-gray-50 p-4 rounded-lg border border-gray-200 mb-4">
          <span className="font-semibold text-gray-700 text-sm">Durata prescrizione:</span>
          <button
            type="button"
            onClick={() => setGiorni(31)}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
              giorni === 31 ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 border border-gray-300 hover:bg-gray-100'
            }`}
          >
            1 Mese (31 giorni)
          </button>
          <button
            type="button"
            onClick={() => setGiorni(62)}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
              giorni === 62 ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 border border-gray-300 hover:bg-gray-100'
            }`}
          >
            2 Mesi (62 giorni)
          </button>
          <button
            type="button"
            onClick={caricaDatiStato}
            className="ml-auto px-4 py-2 bg-gray-800 text-white rounded-lg text-sm font-medium hover:bg-gray-700 transition-colors"
          >
            Aggiorna Dati
          </button>
        </div>

        {/* Banner Messaggi */}
        {bannerMsg && (
          <div className={`p-4 rounded-lg mb-4 text-sm font-medium ${
            bannerMsg.type === 'error' ? 'bg-red-50 text-red-800 border border-red-200' : 'bg-green-50 text-green-800 border border-green-200'
          }`}>
            {bannerMsg.text}
          </div>
        )}

        {loading ? (
          <div className="text-center py-12 text-gray-500 font-medium">Caricamento dati in corso...</div>
        ) : (
          <div>
            <div className="mb-4 text-sm font-semibold text-gray-700 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                Totale ospiti Non Acc trovati: <span className="text-blue-600">{risultato.totalePazienti}</span>
              </span>
              <span className="text-gray-300">|</span>
              <span>
                Medici di riferimento: <span className="text-blue-600">{listaMedici.length}</span>
              </span>
              <span className="text-gray-300">|</span>
              <span className="text-emerald-700">
                Giacenze Armadio collegate: <span className="font-bold">{medications.length}</span> farmaci
              </span>
            </div>

            {listaMedici.length === 0 ? (
              <div className="text-center py-12 bg-gray-50 rounded-lg border border-dashed border-gray-300 text-gray-500">
                Nessun ospite "Non Acc" con medico assegnato trovato nel sistema.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {listaMedici.map((mObj, idx) => (
                  <div key={idx} className="bg-white rounded-xl border border-gray-200 shadow-sm p-5 flex flex-col justify-between hover:shadow-md transition-shadow">
                    <div>
                      <h3 className="font-bold text-gray-900 text-lg mb-1">{mObj.medico}</h3>
                      <p className="text-sm text-gray-600 mb-3">
                        Pazienti in carico: <span className="font-semibold text-gray-800">{mObj.pazienti.length}</span>
                      </p>
                      <div className="space-y-1 mb-4 max-h-32 overflow-y-auto text-xs text-gray-500 border-t border-b border-gray-100 py-2">
                        {mObj.pazienti.map((p: any, pIdx: number) => (
                          <div key={pIdx} className="flex justify-between items-center">
                            <span className="font-medium text-gray-700">{p.nome}</span>
                            <span className="text-gray-400">({p.piano})</span>
                          </div>
                        ))}
                      </div>
                    </div>

<div className="space-y-2 mt-2">
                      <button
                        type="button"
                        onClick={() => setVerificaMedico(mObj)}
                        className="w-full bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 font-medium py-2 px-4 rounded-lg text-sm transition-colors flex items-center justify-center gap-2"
                      >
                        <span>👁️ Verifica Calcoli (Fabbisogno / Giacenza)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          esportaExcelMedico(mObj, (errText) => {
                            setBannerMsg({ text: errText, type: 'error' });
                          });
                        }}
                        className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-medium py-2 px-4 rounded-lg text-sm transition-colors flex items-center justify-center gap-2 shadow-sm"
                      >
                        <span>📥 Scarica Excel Ricette</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modale custom di verifica prima dell'invio al medico */}
      {verificaMedico && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl border border-gray-200 max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 bg-gray-50">
              <div>
                <h2 className="text-lg font-bold text-gray-900">
                  Verifica Calcoli — {verificaMedico.medico}
                </h2>
                <p className="text-xs text-gray-600">
                  Periodo: {giorni === 31 ? '1 Mese (31 giorni)' : '2 Mesi (62 giorni)'} · Giacenza libera calcolata al netto della Riserva ACC (TOT − targ_acc)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setVerificaMedico(null)}
                className="px-3 py-1.5 rounded-lg text-sm font-bold text-gray-600 hover:bg-gray-200 transition-colors"
              >
                ✕
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-6">
              {(verificaMedico.pazienti || []).map((paz: any, pIdx: number) => (
                <div key={pIdx} className="border border-gray-200 rounded-xl overflow-hidden">
                  <div className="bg-gray-100 px-4 py-2.5 flex items-center justify-between border-b border-gray-200">
                    <span className="font-bold text-gray-900 text-sm">{paz.nome}</span>
                    <span className="text-xs font-medium text-gray-600">{paz.piano}</span>
                  </div>

                  {!paz.farmaci || paz.farmaci.length === 0 ? (
                    <div className="p-4 text-xs text-gray-500 italic">Nessun farmaco attivo</div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-gray-50 border-b border-gray-200 text-gray-700 font-semibold">
                          <tr>
                            <th className="px-3 py-2">Farmaco</th>
                            <th className="px-3 py-2 text-center">Consumo (pz)</th>
                            <th className="px-3 py-2 text-center">Pz / Scat</th>
                            <th className="px-3 py-2 text-center">Fabb. Lordo</th>
                            <th className="px-3 py-2 text-center">Giacenza TOT</th>
                            <th className="px-3 py-2 text-center">Riserva ACC</th>
                            <th className="px-3 py-2 text-center">Libera Non-ACC</th>
                            <th className="px-3 py-2 text-center">Da Richiedere</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {paz.farmaci.map((f: any, fIdx: number) => {
                            const lordo = f.scatoleLorde ?? f.scatole ?? 0;
                            const giac = f.giacenzaArmadio ?? 0;
                            const risAcc = f.riservaAcc ?? 0;
                            const libera = f.giacenzaLibera ?? Math.max(0, giac - risAcc);
                            const disp = f.disponibileOspite ?? libera;
                            const netto = f.scatole ?? 0;
                            return (
                              <tr key={fIdx} className="hover:bg-gray-50">
                                <td className="px-3 py-2 font-medium text-gray-900">{f.farmaco}</td>
                                <td className="px-3 py-2 text-center text-gray-700">{f.fabbisognoCp ?? '—'}</td>
                                <td className="px-3 py-2 text-center text-gray-700">{f.packSize ?? '—'}</td>
                                <td className="px-3 py-2 text-center font-semibold text-gray-800">{lordo}</td>
                                <td className="px-3 py-2 text-center font-semibold text-blue-700">{giac}</td>
                                <td className="px-3 py-2 text-center font-semibold text-teal-700">{risAcc}</td>
                                <td className="px-3 py-2 text-center">
                                  <div className="font-semibold text-indigo-700">{disp}</div>
                                  {disp < libera && (
                                    <div className="text-[10px] text-gray-500 font-normal">
                                      su {libera} ({libera - disp} già ass.)
                                    </div>
                                  )}
                                </td>
                                <td className="px-3 py-2 text-center">
                                  <span
                                    className={`inline-block px-2 py-0.5 rounded font-bold ${
                                      netto > 0
                                        ? 'bg-amber-100 text-amber-800'
                                        : 'bg-emerald-100 text-emerald-800'
                                    }`}
                                  >
                                    {netto}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="px-6 py-3 border-t border-gray-200 bg-gray-50 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setVerificaMedico(null)}
                className="px-4 py-2 rounded-lg text-sm font-medium text-gray-700 bg-white border border-gray-300 hover:bg-gray-100"
              >
                Chiudi
              </button>
              <button
                type="button"
                onClick={() => {
                  esportaExcelMedico(verificaMedico, (errText) => {
                    setBannerMsg({ text: errText, type: 'error' });
                  });
                }}
                className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-700 shadow-sm"
              >
                📥 Scarica Excel Ricette
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};