import React, { useState, useEffect } from 'react';
import { caricaStatoTerapie } from '../statoService';
import { calcolaFabbisognoDaTerapie } from '../calcScorte';
import { estraiPazientiNonAccPerMedici } from '../mediciBaseService';
import { esportaExcelMedico } from '../lib/mediciBaseExcel';
import { isTerapiaScaduta } from '../distributionAlerts';
import { supabase } from '../lib/supabase';
import { 
  ArrowLeft, 
  RefreshCw, 
  Search, 
  Pill, 
  ShieldCheck, 
  AlertCircle, 
  ChevronDown, 
  ChevronRight,
  Boxes,
  FileSpreadsheet,
  Layers,
  RotateCcw
} from 'lucide-react';

interface FabbisognoTerapiePageProps {
  medications?: any[];
  onBack: () => void;
}

export default function FabbisognoTerapiePage({ medications = [], onBack }: FabbisognoTerapiePageProps) {
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [risultati, setRisultati] = useState<Record<string, any> | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [regimeFilter, setRegimeFilter] = useState<'TUTTI' | 'ACC' | 'NON_ACC'>('TUTTI');
  const [expandedDrug, setExpandedDrug] = useState<string | null>(null);

  // Stati per i 2 sub-tab interni alla pagina a tutto schermo
  const [activeSubTab, setActiveSubTab] = useState<'fabbisogno' | 'medici'>('fabbisogno');
  const [rawStato, setRawStato] = useState<any>(null);
  const [liveMedications, setLiveMedications] = useState<any[]>(medications);
  const [mediciGiorni, setMediciGiorni] = useState<number>(31);
  const [mediciError, setMediciError] = useState<string | null>(null);
  const [verificaMedico, setVerificaMedico] = useState<any | null>(null);

  useEffect(() => {
    if (Array.isArray(medications) && medications.length > 0) {
      setLiveMedications(prev => (prev.length > 0 ? prev : medications));
    }
  }, [medications]);

// Categorie standard Armadio Farmacia
  const CATEGORIE_CONFIG: Record<string, { id: string; label: string; icon: string; ordine: number }> = {
    COMPRESSE: { id: 'COMPRESSE', label: 'Compresse & Capsule', icon: '💊', ordine: 1 },
    GOCCE: { id: 'GOCCE', label: 'Gocce, Colliri & Sciroppi', icon: '💧', ordine: 2 },
    BUSTINE: { id: 'BUSTINE', label: 'Bustine & Polveri', icon: '📦', ordine: 3 },
    INIETTABILI: { id: 'INIETTABILI', label: 'Fiale, Flaconi & Insuline', icon: '💉', ordine: 4 },
    ALTRO: { id: 'ALTRO', label: 'Altro (Cerotti, Inalatori, Presidi)', icon: '🩹', ordine: 5 },
  };

  // Gestione Persistenza Override Manuali (Categoria, Pezzi/Scatola e Scatole Piani)
  const STORAGE_KEY = 'fabbisogno_manual_overrides_v1';
  const [manualOverrides, setManualOverrides] = useState<Record<string, { categoria?: string; packSize?: number; scatolePiani?: Record<string, number> }>>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });

  const aggiornaOverride = (farmacoKey: string, campo: 'categoria' | 'packSize', valore: any) => {
    setManualOverrides(prev => {
      const nuovo = {
        ...prev,
        [farmacoKey]: {
          ...(prev[farmacoKey] || {}),
          [campo]: valore
        }
      };
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(nuovo));
      } catch (e) {
        console.error('Errore salvataggio override fabbisogno:', e);
      }
      return nuovo;
    });
  };

  const aggiornaScatolePiano = (farmacoKey: string, piano: string, valore: number | null) => {
    setManualOverrides(prev => {
      const farmacoData = prev[farmacoKey] || {};
      const pianiAttuali = { ...(farmacoData.scatolePiani || {}) };
      if (valore === null || isNaN(valore) || valore < 0) {
        delete pianiAttuali[piano];
      } else {
        pianiAttuali[piano] = valore;
      }
      const nuovo = {
        ...prev,
        [farmacoKey]: {
          ...farmacoData,
          scatolePiani: pianiAttuali
        }
      };
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(nuovo));
      } catch (e) {
        console.error('Errore salvataggio override scatole piano:', e);
      }
      return nuovo;
    });
  };

  const resetOverride = (farmacoKey: string) => {
    setManualOverrides(prev => {
      const nuovo = { ...prev };
      delete nuovo[farmacoKey];
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(nuovo));
      } catch (e) {
        console.error('Errore reset override fabbisogno:', e);
      }
      return nuovo;
    });
  };

// Trova i pezzi per scatola da medications (match nome + dosaggio, ignora default DB = 1)
  const getPackSize = (nomePrescrizione: string, unita: string) => {
    // 0. Priorità assoluta ad eventuale correzione manuale salvata
    const overridePack = manualOverrides[nomePrescrizione]?.packSize;
    if (typeof overridePack === 'number' && overridePack > 0) {
      return overridePack;
    }

    const lower = (nomePrescrizione || '').toLowerCase();
    const unitLower = (unita || '').toLowerCase();

    // Flaconi/confezioni multidose sono già conteggiati a flacone/scatola
    if (unitLower === 'fl' || unitLower === 'confez') return 1;

    const normDos = (s: string) =>
      String(s || '')
        .toLowerCase()
        .replace(/\s+/g, '')
        .replace(/,/g, '.')
        .replace(/u\.?i\.?/g, 'ui');
    const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const lowerDos = normDos(lower);

    const estraiNomi = (raw: string) =>
      String(raw || '')
        .toLowerCase()
        .split(/[\/(),]/)
        .map(t => t.trim())
        .filter(t => t && t !== '—' && t.length >= 4);

    // 1. Verifica in medications sia nome che dosaggio (es. AKINETON 4mg ≠ 2mg)
    const medTrovato = medications.find(m => {
      const nomiPa = estraiNomi(m.active_ingredient || m.principio_attivo || '');
      const nomiNc = estraiNomi(m.commercial_name || m.nome_commerciale || '');
      const matchNome =
        nomiPa.some(t => lower.includes(t)) ||
        nomiNc.some(t => lower.includes(t));
      if (!matchNome) return false;

      const dosRaw = String(m.dosage || m.dosaggio || '').trim();
      if (!dosRaw || dosRaw === '—') return true;
      const dosClean = normDos(dosRaw);
      if (!dosClean) return true;
      const dosRegex = new RegExp(`(^|[^0-9.])${escapeRx(dosClean)}(?![0-9/])`, 'i');
      return dosRegex.test(lowerDos);
    });

    const numPezziDb = medTrovato ? Number(medTrovato.pack_size || medTrovato.pezzi_confezione || 0) : 0;
    if (numPezziDb > 1) {
      return numPezziDb;
    }

    // 2. Fallback clinici standard da prontuario
    if (unitLower === 'penne' || /insulina|lantus|humalog|novorapid|tresiba|toujeo|abasaglar|fiasp|apidra|levemir|solostar/i.test(lower)) return 5;
    if (/clexane|enoxaparina/i.test(lower)) return /6000|8000|10000/.test(lower) ? 10 : 6;
    if (/dobetin|cianocobalamina|b12/i.test(lower) || unitLower === 'fiale') return 5;
    // Cerotti giornalieri (Exelon/Rivastigmina, Nitroglicerina): confezione commerciale da 30 cerotti
    if (/exelon|rivastigmin|deponit|epinitril|adesitrin|nitroglic/i.test(lower)) return 30;
    // Cerotti settimanali (Butrans): confezione commerciale da 4 cerotti
    if (/butrans/i.test(lower)) return 4;
    // Cerotti a 72 ore (Fentanyl, Transtec, Matrifen, Durogesic) e generici: confezione commerciale da 5 cerotti
    if (/fentanil|fentanyl|buprenorfina|transtec|matrifen|durogesic|cerott/i.test(lower) || unitLower === 'cer') return 5;
    // Bustine lassative osmotiche standard (Movicol, Macrogol, Regolint): confezione da 20 bustine
    if (/movicol|macrogol|regolint|molaxole/i.test(lower)) return 20;
    // Riconosce tutte le forme multidose (colliri abbreviati COLL./COLL, gocce, spray, inalatori, creme, sciroppi, clismi)
    if (/gtt|gocce|puff|spray|inalat|respimat|aerosol|\bneb\.?(?:\s|$)|\bcoll(?:\.|\b)|collir|oftalm|crema|pomata|\bpom\.?(?:\s|$)|unguento|\bung\.?(?:\s|$)|\bgel\b|clism|microclism|peretta|sciropp|\bsci\.?(?:\s|$)|\bscir\.?(?:\s|$)|\bsoluz|\bsol\.(?:\s|$)|\bsosp/i.test(lower)) return 1;

    // 3. Default compresse/capsule/bustine: 30 pezzi (impedisce 31/1 = 31 SC)
    return 30;
  };

  // Formattazione: Nome e Tipo in MAIUSCOLO, Dosaggi numerici, Unità in minuscolo (mg, ml, u.i.)
  const formattaNomeFarmaco = (nome: string) => {
    if (!nome) return '';
    let f = nome.trim().toUpperCase();

    // Riconosce forme comuni e le standardizza in maiuscolo
    f = f.replace(/\bCOMPRESSE\b|\bCOMPRESSA\b/g, 'CP');
    f = f.replace(/\bGOCCE\b/g, 'GTT');
    f = f.replace(/\bFLACONI\b|\bFLACONE\b/g, 'FL');

    // Unifica righe duplicate che differiscono solo per la quantità somministrata (es. 1PUFF / 2PUFF -> PUFF, 1CER. -> CER, 1 FIALA / 1FIALA -> F)
    f = f.replace(/(^|[^\d.,/\-])(?:[1-9]|1[0-9]|20)\s*(PUFF|SPRAY|CP|CPR|CPS|CER|CEROTT[IO]?|FL|FIAL[AE]?|BUST|GTT|SIR)(?:\.|\b)/gi, '$1$2');

    f = f.replace(/\bFIALE\b|\bFIALA\b/g, 'F');

    // Unità di dosaggio combinate in minuscolo (es. 2mg/ml)
    f = f.replace(/(\d+(?:[.,]\d+)?)\s*(MG\/ML|MCG\/ML)\b/g, '$1$2'.toLowerCase());

    // Unità di dosaggio standard in minuscolo (es. 100mg, 20ml, 1g)
    f = f.replace(/(\d+(?:[.,]\d+)?)\s*(MG|ML|MCG|G)\b/g, (_, n, u) => `${n}${u.toLowerCase()}`);

    // Unità Internazionali (es. 10000u.i. o 10.000u.i.)
    f = f.replace(/(\d+(?:[.,]\d+)?)\s*(?:U\.?I\.?|UI)\b/g, '$1u.i.');

    return f;
  };

  // Parser sicuro per dosaggi frazionati (1/2, 1/4), decimali (0,5) e orari
  const parseQuantitaDose = (raw: any): number => {
    if (typeof raw === 'number' && !isNaN(raw) && raw > 0) return raw;
    const s = String(raw ?? '').trim().toLowerCase();
    if (!s) return 1;
    // Se è un orario (es. 08:00, 20:00) sul retro, conta come 1 somministrazione
    if (/^\d{1,2}:\d{2}$/.test(s)) return 1;
    // Frazioni (es. "1/2", "1/4", "3/4", "1/2 cp")
    const mFrac = /^(\d+)\s*\/\s*(\d+)/.exec(s);
    if (mFrac) {
      const num = parseInt(mFrac[1], 10);
      const den = parseInt(mFrac[2], 10);
      if (den > 0 && num > 0) return Math.round((num / den) * 100) / 100;
    }
    // Decimali o interi (es. "0,5", "1.5", "2")
    const mNum = /^(\d+(?:[.,]\d+)?)/.exec(s);
    if (mNum) {
      const val = parseFloat(mNum[1].replace(',', '.'));
      if (isFinite(val) && val > 0) return Math.round(val * 100) / 100;
    }
    return 1;
  };

const estraiGiorniSettimana31 = (testo: string): Set<number> => {
    const t = String(testo || '').toLowerCase();
    const giorni = new Set<number>();
    const completi: [number, RegExp][] = [
      [1, /\bluned[iì]\b/i],
      [2, /\bmarted[iì]\b/i],
      [3, /\bmercoled[iì]\b/i],
      [4, /\bgioved[iì]\b/i],
      [5, /\bvenerd[iì]\b/i],
      [6, /\bsabato\b/i],
      [0, /\bdomenica\b/i],
    ];
    completi.forEach(([idx, rx]) => {
      if (rx.test(t)) giorni.add(idx);
    });
    const abbrev: [number, RegExp][] = [
      [1, /\blun\.?\b/i],
      [2, /\bmar\.?\b/i],
      [3, /\bmer\.?\b/i],
      [4, /\bgio\.?\b/i],
      [5, /\bven\.?\b/i],
      [6, /\bsab\.?\b/i],
      [0, /\bdom\.?\b/i],
    ];
    const parentesi = t.match(/\(([^)]+)\)/g) || [];
    parentesi.forEach((bl) => {
      abbrev.forEach(([idx, rx]) => {
        if (rx.test(bl)) giorni.add(idx);
      });
    });
    abbrev.forEach(([idx, rx]) => {
      const rxC = new RegExp(`\\b(?:ogni|il|di|e|dal|al)\\s+${rx.source.replace(/^\\b/, '')}`, 'i');
      if (rxC.test(t)) giorni.add(idx);
    });
    return giorni;
  };

  const contaGiorniSettimana31 = (targetDayIndices: Set<number>): number => {
    if (!targetDayIndices || targetDayIndices.size === 0) return 0;
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    let count = 0;
    for (let i = 0; i < 31; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      if (targetDayIndices.has(d.getDay())) count++;
    }
    return count;
  };

  const calcolaDoseFarmaco = (item: any) => {
    const nome = (item.n || '').trim();
    const nomeUpper = nome.toUpperCase();
    const noteExtra = String(item.note || item.nt || item.posologia || '').trim();
    const testoFreq = `${nome.toLowerCase()} ${noteExtra.toLowerCase()}`.trim();
    const qNum = parseQuantitaDose(item.q);
    const fr = (item.fr || '').toLowerCase();

    if (/FORTIMEL|ENTERALE|NUTRISON|FRESUBIN|NUTRIDRINK|CUBITAN|MERITENE|DIASIP|RESOURCE|ENSURE|SONDINO/.test(nomeUpper)) return null;

    if (/insulina|lantus|novorapid|humalog|toujeo|tresiba|abasaglar|fiasp|apidra|levemir|solostar|flexpen|kwikpen/i.test(nome)) {
      const uiGiorno = qNum > 0 ? qNum : 10;
      const uiMese = uiGiorno * 31;
      const penne = Math.max(1, Math.ceil(uiMese / 300));
      return { quantita_31gg: penne, unita: 'penne' };
    }

    // Terapie plurimensili / annuali (es. ENANTONE 1FL OGNI 3 MESI, ogni 4/6 mesi, trimestrale, ev >= 60)
    const isPluriMensile =
      /ogni\s*(?:[2-9]|1[0-2])\s*mes[ei]|bimestr|trimestr|quadrimestr|semestr|annual|ogni\s*(?:60|90|120|180|365)\s*(?:gg|giorn)|1\s*(?:v\.?|volta)\s*(?:all['\s]*anno|\/anno)/i.test(testoFreq) ||
      (typeof item.ev === 'number' && item.ev >= 60);
    if (isPluriMensile) {
      const isFialaOFlacone = /\d*\s*(?:fl|flac|fial|sir|siring)\b|fiale?|flacone?/i.test(nome);
      return { quantita_31gg: 1, unita: isFialaOFlacone ? 'fl' : 'cp' };
    }

    const giorniSettTesto = estraiGiorniSettimana31(testoFreq);
    const isSettimanale = /settiman|1\s*v.*sett|ogni\s*7/i.test(testoFreq) || giorniSettTesto.size === 1 || fr === 's1';

    if (/dibase|colecalciferolo|vitamina\s*d/i.test(nome)) {
      if (/gtt|gocce/i.test(nome)) return { quantita_31gg: 1, unita: 'fl' };
      if (giorniSettTesto.size > 0) return { quantita_31gg: contaGiorniSettimana31(giorniSettTesto), unita: 'fl' };
      if (isSettimanale) {
        return { quantita_31gg: contaGiorniSettimana31(new Set([1])), unita: 'fl' };
      }
      if (/quindic|2\s*v.*mese|ogni\s*15|ogni\s*2\s*sett/i.test(testoFreq) || fr === 'm2') {
        return { quantita_31gg: 2, unita: 'fl' };
      }
      if (/mensil|1\s*v.*mese/i.test(testoFreq) || fr === 'm1') {
        return { quantita_31gg: 1, unita: 'fl' };
      }
      return { quantita_31gg: 1, unita: 'fl' };
    }

    // Dobetin / B12 fiale intramuscolo
    if (/dobetin|cianocobalamina|vitamina\s*b12/i.test(nome)) {
      if (giorniSettTesto.size > 0) return { quantita_31gg: contaGiorniSettimana31(giorniSettTesto), unita: 'fiale' };
      if (isSettimanale) return { quantita_31gg: contaGiorniSettimana31(new Set([1])), unita: 'fiale' };
      if (/quindic|2\s*v.*mese|ogni\s*15|ogni\s*2\s*sett/i.test(testoFreq) || fr === 'm2') return { quantita_31gg: 2, unita: 'fiale' };
      if (/mensil|1\s*v.*mese/i.test(testoFreq) || fr === 'm1') return { quantita_31gg: 1, unita: 'fiale' };
      return { quantita_31gg: 4, unita: 'fiale' };
    }

if (/clexane|enoxaparina|seledie|fraxiparina|innohep/i.test(nome)) {
      // In RSA l'eparina è 1 fiala/die (max 2). Se qNum > 2 è un refuso di inserimento nel foglio terapie
      const fialeGiorno = (qNum > 2) ? 1 : (qNum || 1);
      return { quantita_31gg: fialeGiorno * 31, unita: 'fiale' };
    }

// Cerotti transdermici (riconoscimento sia per dicitura generica che per molecola/marchio commerciale)
    if (/cerott|cer\b|transderm|fentanil|fentanyl|matrifen|durogesic|transtec|butrans|catapresan|exelon|rivastigmin|deponit|epinitril|adesitrin/i.test(nome)) {
      if (giorniSettTesto.size > 0) {
        return { quantita_31gg: contaGiorniSettimana31(giorniSettTesto), unita: 'cer' };
      }
      // 1. Cerotti settimanali (es. Butrans, Catapresan o prescrizioni a frequenza 7 giorni)
      if (isSettimanale || /butrans|catapresan|ogni\s*7\s*giorn/i.test(testoFreq)) {
        return { quantita_31gg: contaGiorniSettimana31(new Set([1])), unita: 'cer' };
      }
      // 2. Cerotti a 72 ore (Fentanyl, Durogesic, Matrifen, Transtec, Buprenorfina): cambio ogni 3 giorni = 10 cerotti/mese
      if (/72\s*h|3\s*giorn|ogni\s*3|ogni\s*72/i.test(testoFreq) || fr === 'm10' || fr === 't3' || /fentanil|fentanyl|matrifen|durogesic|transtec|buprenorfin/i.test(nome)) {
        return { quantita_31gg: 10, unita: 'cer' };
      }
      // 3. Cerotti giornalieri (Rivastigmina/Exelon, Nitroglicerina/Deponit/Epinitril): 1 al giorno (max 2)
      const cerGiorno = qNum > 2 ? 1 : (qNum || 1);
      return { quantita_31gg: cerGiorno * 31, unita: 'cer' };
    }

    // Lattulosio sciroppo (Prontuario: flacone 200 ml)
    if (/lattulosio|lattulac|portolac|duphalac|laevolac/i.test(nome) && !/bust|sachet|polv/i.test(nome)) {
      const flaconi = qNum >= 5 ? Math.max(1, Math.ceil((qNum * 31) / 200)) : 1;
      return { quantita_31gg: flaconi, unita: 'fl' };
    }

    // Tutte le forme multidose non iniettabili: unita 'confez' (MAI 'fl', riservato a fiale/flaconi iniettabili)
    // Include anche farmaci in gocce orali scritti con concentrazione mg/ml (Haldol, Delorazepam, Minias, En, Lexotan, Xanax)
    if (
      /gtt|gocce|puff|spray|inalat|respimat|aerosol|\bneb\.?(?:\s|$)|\bcoll(?:\.|\b)|collir|oftalm|crema|pomata|\bpom\.?(?:\s|$)|unguento|\bung\.?(?:\s|$)|\bgel\b|clism|microclism|peretta|sciropp|\bsci\.?(?:\s|$)|\bscir\.?(?:\s|$)|\bsoluz|\bsol\.(?:\s|$)|\bsosp/i.test(nome) ||
      (/\b(?:delorazepam|haloperidol|haldol|minias|lorazepam|alprazolam|lexotan|en\b)\b/i.test(nome) && /mg\/ml/i.test(nome))
    ) {
      return { quantita_31gg: 1, unita: 'confez' };
    }

if (fr === 'm1' || /1\s*volta\s*al\s*mese/i.test(nome)) {
      return { quantita_31gg: 1, unita: 'pz' };
    }

    // Calcolo giorni effettivi su base 31 utilizzando i campi reali di Schede RSA e note (...)
    const calcolaGiorni31 = (): number => {
      // 1. Giorni della settimana (gs: 7 caratteri Lun..Dom, es. "1111100" = 5 gg/sett)
      if (typeof item.gs === 'string' && /^[01]{7}$/.test(item.gs)) {
        const mappaBitDay = [1, 2, 3, 4, 5, 6, 0];
        const gSet = new Set<number>();
        for (let i = 0; i < 7; i++) {
          if (item.gs[i] === '1') gSet.add(mappaBitDay[i]);
        }
        return gSet.size > 0 ? contaGiorniSettimana31(gSet) : 0;
      }
      // 2. Ogni N giorni (ev: es. 2 alterni, 3 ogni 3gg, 7 ogni 7gg)
      if (typeof item.ev === 'number' && item.ev > 0) {
        return Math.ceil(31 / item.ev);
      }
      // 3. Giorni specifici del mese (gd: es. [1, 15])
      if (Array.isArray(item.gd) && item.gd.length > 0) {
        return item.gd.length;
      }
      // 4. Volte al mese (vm: es. 2)
      if (typeof item.vm === 'number' && item.vm > 0) {
        return item.vm;
      }
      // 5. Sigle predefinite TER_FREQ
      if (fr === 'alt' || fr === 'g2') return Math.ceil(31 / 2); // 16
      if (fr === 'g3' || fr === 'h72') return Math.ceil(31 / 3); // 11
      if (fr === 's1' || fr === 'g7') return contaGiorniSettimana31(new Set([1]));
      if (fr === 's2') return Math.ceil((2 * 31) / 7); // 9
      if (fr === 'm2') return 2;

      // 6. Fallback da testo e parentesi (...)
      if (/gg\s*altern|giorni\s*altern|1\s*giorno\s*s[iì]\s*e\s*1\s*no|ogni\s*2\s*giorn/i.test(testoFreq)) return Math.ceil(31 / 2);
      if (/ogni\s*72\s*or/i.test(testoFreq)) return Math.ceil(31 / 3);
      const mOgniNGg = /\bogni\s*(\d{1,2})\s*(?:gg|giorn[io]?)\b/i.exec(testoFreq);
      if (mOgniNGg) {
        const step = parseInt(mOgniNGg[1], 10);
        if (step === 15) return 2;
        if (step === 30 || step === 31) return 1;
        if (step > 0) return Math.ceil(31 / step);
      }
      if (/quindic|ogni\s*2\s*sett/i.test(testoFreq)) return 2;
      if (/ogni\s*mese|mensil|1\s*(?:v\.?|volta)\s*(?:al|\/)\s*mese/i.test(testoFreq)) return 1;

      if (/dal\s*lun(?:ed[iì])?\s*al\s*mar/i.test(testoFreq)) return Math.ceil((2 * 31) / 7);
      if (/dal\s*lun(?:ed[iì])?\s*al\s*mer/i.test(testoFreq)) return Math.ceil((3 * 31) / 7);
      if (/dal\s*lun(?:ed[iì])?\s*al\s*gio/i.test(testoFreq)) return Math.ceil((4 * 31) / 7);
      if (/dal\s*lun(?:ed[iì])?\s*al\s*ven/i.test(testoFreq)) return Math.ceil((5 * 31) / 7);
      if (/dal\s*lun(?:ed[iì])?\s*al\s*sab/i.test(testoFreq)) return Math.ceil((6 * 31) / 7);
      if (/dal\s*ven(?:erd[iì])?\s*al\s*dom/i.test(testoFreq)) return Math.ceil((3 * 31) / 7);

      if (giorniSettTesto.size > 0 && giorniSettTesto.size <= 6) {
        return contaGiorniSettimana31(giorniSettTesto);
      }

      const mSett = /\b([1-7])\s*(?:gg|giorni|volte|v\.?)\s*(?:a(?:lla)?|\/|x)\s*sett/i.exec(testoFreq);
      if (mSett) {
        const nVolte = parseInt(mSett[1], 10);
        if (nVolte === 1) return contaGiorniSettimana31(new Set([1]));
        return Math.ceil((nVolte * 31) / 7);
      }
      if (/settimanal/i.test(testoFreq)) return contaGiorniSettimana31(new Set([1]));

      const mMese = /\b([1-9])\s*(?:volte|v\.?)\s*(?:al|\/|x)\s*mese/i.exec(testoFreq);
      if (mMese) return parseInt(mMese[1], 10);

      return 31;
    };

    const giorni31 = calcolaGiorni31();
    if (giorni31 <= 0) return null;

    return { quantita_31gg: Math.round(qNum * giorni31 * 100) / 100, unita: 'cp' };
  };

  const eseguiSincronizzazione = async () => {
    setLoading(true);
    setErrorMsg(null);

    try {
      const [res, medsRes] = await Promise.all([
        caricaStatoTerapie(),
        supabase.from('medications').select('*'),
      ]);
      if (!medsRes.error && Array.isArray(medsRes.data)) {
        setLiveMedications(medsRes.data);
      }

      if (!res.success) {
        setErrorMsg("Impossibile caricare i dati: " + (res.error || 'Errore sconosciuto'));
        setLoading(false);
        return;
      }

      const righe = Array.isArray(res.data)
        ? res.data
        : (res.data?.documents || (res.data ? [res.data] : []));

      let terapieEstratte: any[] = [];

      righe.forEach((row: any) => {
        let rawData = row?.dati !== undefined ? row.dati : row;
        if (typeof rawData === 'string') {
          try {
            rawData = JSON.parse(rawData);
          } catch (e) {
            rawData = null;
          }
        }

        if (!rawData || typeof rawData !== 'object') return;
        setRawStato(rawData); // Salviamo lo stato grezzo per i medici di base

        const normNome = (s: any) => String(s || '').trim().toUpperCase().replace(/\s+/g, ' ');
        const nomeDaChiave = (ch: string) => {
          const s = String(ch || '').trim();
          return /^[0-3][_|]/.test(s) ? normNome(s.slice(2)) : normNome(s);
        };

        const attiviSet = new Set<string>();
        const listaDatiObj = rawData?.liste?.listaDati || rawData?.manuali?.listaDati || {};
        if (listaDatiObj && typeof listaDatiObj === 'object') {
          Object.entries(listaDatiObj).forEach(([k, v]: [string, any]) => {
            const nk = nomeDaChiave(k);
            if (nk) attiviSet.add(nk);
            const vn = normNome(v?.nome || v?.n || '');
            if (vn) attiviSet.add(vn);
          });
        }
        if (Array.isArray(rawData?.liste?.listaospiti)) {
          rawData.liste.listaospiti.forEach((o: any) => {
            const on = normNome(o?.nome || '');
            if (on) attiviSet.add(on);
          });
        }

        const archiviatiSet = new Set<string>();
        if (Array.isArray(rawData?.manuali?.archivioDati)) {
          rawData.manuali.archivioDati.forEach((rec: any) => {
            if (!rec || (rec.tipo !== 'dimesso' && rec.tipo !== 'decesso')) return;
            const an = normNome(rec.nome || '');
            if (an && !attiviSet.has(an)) archiviatiSet.add(an);
          });
        }

        const ospitiTrovati: { key: string; data: any }[] = [];
        const cercaOspitiProfondo = (obj: any, path = '') => {
          if (!obj || typeof obj !== 'object') return;
          if (obj.grid && (Array.isArray(obj.grid.f) || Array.isArray(obj.grid.r))) {
            ospitiTrovati.push({ key: path, data: obj });
            return;
          }
          Object.entries(obj).forEach(([k, v]) => {
            if (k === 'grid' || k === 'archivioDati' || k === 'archivio' || k === 'storico') return;
            if (v && typeof v === 'object' && !Array.isArray(v)) {
              cercaOspitiProfondo(v, k);
            }
          });
        };

        cercaOspitiProfondo(rawData);

        ospitiTrovati.forEach(({ key, data: val }) => {
          const nomeOspiteCheck = nomeDaChiave(key);
          if (nomeOspiteCheck && archiviatiSet.has(nomeOspiteCheck)) return;

          // Riconoscimento piano: gestisce sia '0_NOME' (Schede RSA) che '0|NOME'
          let pianoCodice = 'PL';
          const matchPiano = key.match(/^([0-3])[_|]/) || key.match(/^([0-3])$/);
          if (matchPiano) {
            pianoCodice = matchPiano[1] === '0' ? 'PT' : matchPiano[1];
          } else if (['0', '1', '2', '3'].includes(key.charAt(0))) {
            pianoCodice = key.charAt(0) === '0' ? 'PT' : key.charAt(0);
          }

          const anonOspiteId = `Ospite (${pianoCodice})`;

          // Rilevamento regime ACC vs NON ACC (su scheda o anagrafica centrale listaDati/listaospiti)
          let isAcc = false;
          const rawAcc = String(val.acc || val.a || '').trim().toUpperCase();
          if (rawAcc === 'SI' || rawAcc === 'SÌ' || rawAcc === 'ACC') {
            isAcc = true;
          } else {
            // Estrazione nome ospite dalla chiave (es. "0_ROSSI MARIO" -> "ROSSI MARIO")
            const nomeOspite = key.includes('_') ? key.split('_').slice(1).join('_').trim().toUpperCase()
              : key.includes('|') ? key.split('|').slice(1).join('|').trim().toUpperCase()
              : '';
            if (nomeOspite && rawData?.liste?.listaDati) {
              const ldMatch = (Object.entries(rawData.liste.listaDati) as [string, any][]).find(([k, v]) => {
                const kUp = k.toUpperCase();
                const vNome = String(v?.nome || v?.n || '').toUpperCase();
                return kUp.includes(nomeOspite) || vNome === nomeOspite;
              });
              if (ldMatch && (ldMatch[1]?.a === 'Acc' || ldMatch[1]?.acc === 'SI' || ldMatch[1]?.acc === true)) {
                isAcc = true;
              }
            }
            if (!isAcc && nomeOspite && Array.isArray(rawData?.liste?.listaospiti)) {
              const osp = rawData.liste.listaospiti.find((o: any) =>
                String(o?.nome || '').trim().toUpperCase() === nomeOspite
              );
              if (osp && (osp.acc === true || osp.acc === 'SI' || osp.acc === 'ACC' || osp.a === 'Acc')) {
                isAcc = true;
              }
            }
          }
          const regimeOspite = isAcc ? 'ACC' : 'NON_ACC';

const isBandaEsclusa = (bItem: any) => {
            if (!bItem || bItem.k !== 'b') return false;
            if (bItem.so === 1) return true;
            const tit = String(bItem.t || '').toUpperCase();
            return /\bS\.?\s*O(?:\.|\b)|AL\s+BISOGNO|ENTERALE|FORTIMEL/i.test(tit);
          };

// Terapie Orali fisse
          const terapieF = val.grid.f || [];
          let isSezioneEsclusaF = false;
          terapieF.forEach((item: any) => {
            if (item.k === 'b') {
              isSezioneEsclusaF = isBandaEsclusa(item);
              return;
            }
            if (isSezioneEsclusaF) return;

            if (item.k === 'd' && item.n && item.n.trim()) {
              if (isTerapiaScaduta(item.f)) return;
              const resDose = calcolaDoseFarmaco(item);
              if (!resDose) return;

              terapieEstratte.push({
                farmaco: formattaNomeFarmaco(item.n),
                quantita_31gg: resDose.quantita_31gg,
                unita: resDose.unita,
                regime: regimeOspite,
                piano: pianoCodice,
                ospite_id: anonOspiteId
              });
            }
          });

          // Altre vie (Escluso S.O. ed Enterale)
          const terapieR = val.grid.r || [];
          let isSezioneSO = false;

          terapieR.forEach((item: any) => {
            if (item.k === 'b') {
              isSezioneSO = isBandaEsclusa(item);
              return;
            }
            if (isSezioneSO) return;

            if (item.k === 'd' && item.n && item.n.trim()) {
              if (isTerapiaScaduta(item.f)) return;
              const resDose = calcolaDoseFarmaco(item);
              if (!resDose) return;

              terapieEstratte.push({
                farmaco: formattaNomeFarmaco(item.n),
                quantita_31gg: resDose.quantita_31gg,
                unita: resDose.unita,
                regime: regimeOspite,
                piano: pianoCodice,
                ospite_id: anonOspiteId
              });
            }
          });
        });
      });

      const fabbisognoCalcolato = calcolaFabbisognoDaTerapie(terapieEstratte);
      setRisultati(fabbisognoCalcolato);

    } catch (err: any) {
      setErrorMsg("Errore elaborazione: " + (err.message || 'Errore imprevisto'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    eseguiSincronizzazione();
  }, []);

  const listaCompleta = risultati ? Object.values(risultati) : [];

  const listaFiltrata = listaCompleta.filter(item => {
    const matchQuery = item.principioAttivo.toLowerCase().includes(searchQuery.toLowerCase());
    if (!matchQuery) return false;

    if (regimeFilter === 'ACC') return (item.fabbisognoACC || 0) > 0;
    if (regimeFilter === 'NON_ACC') return (item.fabbisognoNonACC || 0) > 0;
    return true;
  });

// Classificazione in gruppi dell'Armadio Farmacia
  const getCategoriaFarmaco = (item: any) => {
    // 0. Priorità assoluta ad eventuale spostamento manuale salvato
    const overrideCat = manualOverrides[item.principioAttivo]?.categoria;
    if (overrideCat && CATEGORIE_CONFIG[overrideCat]) {
      return CATEGORIE_CONFIG[overrideCat];
    }

    const nome = (item.principioAttivo || '').toUpperCase();
    const unita = (item.unita || '').toLowerCase();

    if (nome.includes('BUST') || nome.includes('SACHET') || nome.includes('POLV')) {
      return CATEGORIE_CONFIG.BUSTINE;
    }
    if (
      nome.includes('GTT') || nome.includes('GOCCE') || nome.includes('SCIR') || nome.includes('SOLUZIONE') ||
      /\bSCI\.?(?:\s|$)|\bSOL\.(?:\s|$)|\bSOSP|\bCOLL(?:\.|\b)|COLLIR|OFTALM|LATTULOSIO|LATTULAC|PORTOLAC|DUPHALAC|LAEVOLAC/i.test(nome)
    ) {
      return CATEGORIE_CONFIG.GOCCE;
    }
    // Cerotti, inalatori, puff, spray, creme, pomate, unguenti, gel, clismi vanno in Altro (PRIMA di INIETTABILI)
    if (
      /\bCER(?:\.|\b)|CEROTT/i.test(nome) || unita === 'cer' ||
      /PUFF|SPRAY|INALAT|RESPIMAT|AEROSOL|\bNEB\.?(?:\s|$)|CREMA|POMATA|\bPOM\.?(?:\s|$)|UNGUENTO|\bUNG\.?(?:\s|$)|\bgel\b|CLISM|MICROCLISM|PERETTA/i.test(nome)
    ) {
      return CATEGORIE_CONFIG.ALTRO;
    }
    if (
      /\bFIAL[AE]\b|\bFL\b/.test(nome) || unita === 'fiale' || unita === 'penne' || unita === 'fl' ||
      /INSULINA|CLEXANE|ENOXAPARINA|SOLOSTAR|TRESIBA|LANTUS|HUMALOG|NOVORAPID/i.test(nome)
    ) {
      return CATEGORIE_CONFIG.INIETTABILI;
    }
    // I cerotti vanno nella sezione Altro (non in compresse)
    if (nome.includes('CER') || nome.includes('CEROTT') || unita === 'cer') {
      return CATEGORIE_CONFIG.ALTRO;
    }

    if (nome.includes('CP') || nome.includes('CPR') || nome.includes('CPS') || nome.includes('CAPS') || unita === 'cp') {
      return CATEGORIE_CONFIG.COMPRESSE;
    }
    return CATEGORIE_CONFIG.ALTRO;
  };

  // Raggruppamento e ordinamento alfabetico A-Z (reattivo agli override manuali)
  const gruppiFarmaci = React.useMemo(() => {
    const map = new Map<string, { id: string; label: string; icon: string; ordine: number; items: any[] }>();

    listaFiltrata.forEach(item => {
      const cat = getCategoriaFarmaco(item);
      if (!map.has(cat.id)) {
        map.set(cat.id, { ...cat, items: [] });
      }
      map.get(cat.id)!.items.push(item);
    });

    // Ordine Alfabetico A-Z all'interno di ogni categoria
    map.forEach(gruppo => {
      gruppo.items.sort((a, b) => (a.principioAttivo || '').localeCompare(b.principioAttivo || '', 'it', { sensitivity: 'base' }));
    });

    // Ordina i gruppi (Compresse -> Gocce -> Bustine -> Iniezioni -> Altro)
    return Array.from(map.values()).sort((a, b) => a.ordine - b.ordine);
  }, [listaFiltrata, manualOverrides]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-50 overflow-y-auto">
      {/* Floating Back Button fisso in alto */}
      <div className="sticky top-4 left-4 z-50 px-4 pt-3 pb-1">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 px-4 py-2 bg-white/95 hover:bg-slate-100 text-slate-800 text-xs font-bold rounded-full shadow-md border border-slate-200 backdrop-blur transition-all active:scale-95"
        >
          <ArrowLeft className="h-4 w-4 text-teal-600" />
          <span>Torna agli Ordini</span>
        </button>
      </div>

      <div className="max-w-7xl mx-auto px-4 pb-12 pt-2 space-y-6">
        {/* Intestazione */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center gap-3">
            <span className="p-3 bg-teal-600 text-white rounded-2xl shadow-sm">
              <Pill className="h-6 w-6" />
            </span>
            <div>
              <h1 className="text-xl font-black text-slate-900 tracking-tight flex items-center gap-2">
                <span>Fabbisogno Terapie Diviso per Piano (31 Giorni)</span>
                <span className="text-[11px] bg-teal-100 text-teal-800 font-extrabold px-2.5 py-0.5 rounded-full">
                  Conteggio in Scatole
                </span>
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Consumi calcolati a scatole per i ripiani dell'Armadio Farmacia (PT, 1, 2, 3, PL).
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={eseguiSincronizzazione}
            disabled={loading}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-bold rounded-xl shadow-sm transition-all"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Elaborazione in corso...' : 'Ricarica da Foglio Terapie'}
          </button>
        </div>

        {errorMsg && (
          <div className="flex items-center gap-3 p-4 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs">
            <AlertCircle className="h-5 w-5 text-red-500 shrink-0" />
            <span><strong>Attenzione:</strong> {errorMsg}</span>
          </div>
        )}

        {/* 2 Sub-Tab Interni */}
        <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
          <button
            type="button"
            onClick={() => setActiveSubTab('fabbisogno')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all ${
              activeSubTab === 'fabbisogno'
                ? 'bg-teal-600 text-white shadow-sm'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <Layers className="h-4 w-4" />
            <span>Fabbisogno Terapie per Piano</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('medici')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all ${
              activeSubTab === 'medici'
                ? 'bg-teal-600 text-white shadow-sm'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <FileSpreadsheet className="h-4 w-4" />
            <span>Ricette Medici di Base (Non Acc)</span>
          </button>
        </div>

        {/* CONTENUTO TAB 2: MEDICI DI BASE */}
        {activeSubTab === 'medici' && (
          <div className="space-y-6 bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
            <div>
              <h2 className="text-lg font-bold text-slate-900">Esportazione Ricette per Medico di Base</h2>
              <p className="text-xs text-slate-500 mt-1">
                Pazienti in regime "Non Acc" raggruppati per medico. Ciascun file Excel generato conterrà un foglio Excel separato per ciascun paziente.
              </p>
            </div>

            {/* Selettore Periodo */}
            <div className="flex flex-wrap items-center gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200">
              <span className="text-xs font-bold text-slate-700">Durata prescrizione:</span>
              <button
                type="button"
                onClick={() => setMediciGiorni(31)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  mediciGiorni === 31 ? 'bg-teal-600 text-white' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                }`}
              >
                1 Mese (31 giorni)
              </button>
              <button
                type="button"
                onClick={() => setMediciGiorni(62)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  mediciGiorni === 62 ? 'bg-teal-600 text-white' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                }`}
              >
                2 Mesi (62 giorni)
              </button>
            </div>

            {mediciError && (
              <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs font-medium">
                {mediciError}
              </div>
            )}

            {(() => {
              const medsAttive = liveMedications.length > 0 ? liveMedications : medications;
              const resMedici = rawStato ? estraiPazientiNonAccPerMedici(rawStato, mediciGiorni, medsAttive) : { medici: {}, totalePazienti: 0 };
              const listaMedici = Object.values(resMedici.medici) as any[];

              return (
                <div>
                  <div className="text-xs font-bold text-slate-700 mb-4 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span>
                      Totale ospiti Non Acc trovati: <span className="text-teal-600">{resMedici.totalePazienti}</span>
                    </span>
                    <span className="text-slate-300">|</span>
                    <span>
                      Medici di riferimento: <span className="text-teal-600">{listaMedici.length}</span>
                    </span>
                    <span className="text-slate-300">|</span>
                    <span className="text-emerald-700">
                      Giacenze Armadio collegate: <span className="font-black">{medsAttive.length}</span> farmaci
                    </span>
                  </div>

                  {listaMedici.length === 0 ? (
                    <div className="text-center py-12 bg-slate-50 rounded-xl border border-dashed border-slate-300 text-slate-400 text-xs">
                      Nessun ospite "Non Acc" con medico assegnato trovato nel sistema.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                      {listaMedici.map((mObj, idx) => (
                        <div key={idx} className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 flex flex-col justify-between hover:shadow-md transition-shadow">
                          <div>
                            <h3 className="font-bold text-slate-900 text-base mb-1">{mObj.medico}</h3>
                            <p className="text-xs text-slate-500 mb-3">
                              Pazienti in carico: <span className="font-semibold text-slate-800">{mObj.pazienti.length}</span>
                            </p>
                            <div className="space-y-1 mb-4 max-h-32 overflow-y-auto text-xs text-slate-600 border-t border-b border-slate-100 py-2">
                              {mObj.pazienti.map((p: any, pIdx: number) => (
                                <div key={pIdx} className="flex justify-between items-center">
                                  <span className="font-medium text-slate-800">{p.nome}</span>
                                  <span className="text-slate-400">({p.piano})</span>
                                </div>
                              ))}
                            </div>
                          </div>

                          <div className="space-y-2 mt-2">
                            <button
                              type="button"
                              onClick={() => setVerificaMedico(mObj)}
                              className="w-full bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 font-bold py-2 px-4 rounded-xl text-xs transition-colors flex items-center justify-center gap-2"
                            >
                              <span>👁️ Verifica Calcoli (Fabbisogno / Giacenza)</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setMediciError(null);
                                esportaExcelMedico(mObj, (errText) => {
                                  setMediciError(errText);
                                });
                              }}
                              className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2 px-4 rounded-xl text-xs transition-colors flex items-center justify-center gap-2 shadow-sm"
                            >
                              <span>📥 Scarica Excel Ricette</span>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Modale custom di verifica prima dell'invio al medico */}
            {verificaMedico && (
              <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
                <div className="bg-white rounded-2xl shadow-xl border border-slate-200 max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden">
                  <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
                    <div>
                      <h2 className="text-base font-bold text-slate-900">
                        Verifica Calcoli — {verificaMedico.medico}
                      </h2>
                      <p className="text-xs text-slate-600">
                        Periodo: {mediciGiorni === 31 ? '1 Mese (31 giorni)' : '2 Mesi (62 giorni)'} · Giacenza libera al netto della Riserva ACC (TOT − targ_acc)
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setVerificaMedico(null)}
                      className="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-200 transition-colors"
                    >
                      ✕
                    </button>
                  </div>

                  <div className="p-6 overflow-y-auto space-y-5">
                    {(verificaMedico.pazienti || []).map((paz: any, pIdx: number) => (
                      <div key={pIdx} className="border border-slate-200 rounded-xl overflow-hidden">
                        <div className="bg-slate-100 px-4 py-2.5 flex items-center justify-between border-b border-slate-200">
                          <span className="font-bold text-slate-900 text-xs">{paz.nome}</span>
                          <span className="text-xs font-medium text-slate-600">{paz.piano}</span>
                        </div>

                        {!paz.farmaci || paz.farmaci.length === 0 ? (
                          <div className="p-4 text-xs text-slate-500 italic">Nessun farmaco attivo</div>
                        ) : (
                          <div className="overflow-x-auto">
                            <table className="w-full text-xs text-left">
                              <thead className="bg-slate-50 border-b border-slate-200 text-slate-700 font-bold">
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
                              <tbody className="divide-y divide-slate-100">
                                {paz.farmaci.map((f: any, fIdx: number) => {
                                  const lordo = f.scatoleLorde ?? f.scatole ?? 0;
                                  const giac = f.giacenzaArmadio ?? 0;
                                  const risAcc = f.riservaAcc ?? 0;
                                  const libera = f.giacenzaLibera ?? Math.max(0, giac - risAcc);
                                  const disp = f.disponibileOspite ?? libera;
                                  const netto = f.scatole ?? 0;
                                  return (
                                    <tr key={fIdx} className="hover:bg-slate-50">
                                      <td className="px-3 py-2 font-medium text-slate-900">{f.farmaco}</td>
                                      <td className="px-3 py-2 text-center text-slate-700">{f.fabbisognoCp ?? '—'}</td>
                                      <td className="px-3 py-2 text-center text-slate-700">{f.packSize ?? '—'}</td>
                                      <td className="px-3 py-2 text-center font-semibold text-slate-800">{lordo}</td>
                                      <td className="px-3 py-2 text-center font-semibold text-blue-700">{giac}</td>
                                      <td className="px-3 py-2 text-center font-semibold text-teal-700">{risAcc}</td>
                                      <td className="px-3 py-2 text-center">
                                        <div className="font-semibold text-indigo-700">{disp}</div>
                                        {disp < libera && (
                                          <div className="text-[10px] text-slate-500 font-normal">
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

                  <div className="px-6 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-3">
                    <button
                      type="button"
                      onClick={() => setVerificaMedico(null)}
                      className="px-4 py-2 rounded-xl text-xs font-bold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100"
                    >
                      Chiudi
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMediciError(null);
                        esportaExcelMedico(verificaMedico, (errText) => {
                          setMediciError(errText);
                        });
                      }}
                      className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 shadow-sm"
                    >
                      📥 Scarica Excel Ricette
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* CONTENUTO TAB 1: FABBISOGNO PER PIANO (visibile solo se activeSubTab è 'fabbisogno') */}
        {activeSubTab === 'fabbisogno' && (
          <>
            {/* Barra Ricerca e Filtri */}
            <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cerca farmaco..."
              className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
          </div>

          <div className="flex items-center gap-1.5 w-full sm:w-auto">
            <span className="text-xs text-slate-500 font-medium mr-1">Regime:</span>
            {(['TUTTI', 'ACC', 'NON_ACC'] as const).map(regime => (
              <button
                key={regime}
                type="button"
                onClick={() => setRegimeFilter(regime)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  regimeFilter === regime
                    ? 'bg-teal-600 text-white shadow-sm'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {regime === 'TUTTI' ? 'Tutti' : regime === 'ACC' ? 'Solo ACC' : 'Solo NON ACC'}
              </button>
            ))}
          </div>
        </div>

        {/* Tabella con le stesse colonne dell'Armadio Farmacia */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 font-bold text-slate-700">
                  <th className="px-4 py-3">Principio Attivo / Farmaco</th>
                  <th className="px-2 py-3 text-center text-slate-400">Pz/Scat.</th>
                  <th className="px-3 py-3 text-center bg-slate-100/60 font-black text-slate-800">PT</th>
                  <th className="px-3 py-3 text-center bg-slate-100/60 font-black text-slate-800">1</th>
                  <th className="px-3 py-3 text-center bg-slate-100/60 font-black text-slate-800">2</th>
                  <th className="px-3 py-3 text-center bg-slate-100/60 font-black text-slate-800">3</th>
                  <th className="px-3 py-3 text-center bg-slate-100/60 font-black text-slate-800">PL</th>
                  <th className="px-4 py-3 text-center text-teal-800 font-black bg-teal-50/60">TOT Scatole</th>
                  <th className="px-3 py-3 text-center text-blue-700 font-bold">Scat. ACC</th>
                  <th className="px-3 py-3 text-center text-amber-700 font-bold">Scat. NON ACC</th>
                  <th className="px-3 py-3 text-center">Dettaglio</th>
                </tr>
              </thead>
<tbody className="divide-y divide-slate-100">
                {gruppiFarmaci.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="px-4 py-8 text-center text-slate-400 italic">
                      {loading ? 'Calcolo scorte per piano in corso...' : 'Nessun farmaco trovato.'}
                    </td>
                  </tr>
                ) : (
                  gruppiFarmaci.map(gruppo => (
                    <React.Fragment key={gruppo.id}>
                      {/* Intestazione Sezione Categoria */}
                      <tr className="bg-slate-100/90 border-y border-slate-200">
                        <td colSpan={11} className="px-4 py-2 font-black text-slate-800 text-xs tracking-wider uppercase">
                          <span className="mr-2">{gruppo.icon}</span>
                          <span>{gruppo.label}</span>
                          <span className="ml-2 px-2 py-0.5 text-[10px] font-bold bg-white text-slate-600 rounded-full border border-slate-200 shadow-xs">
                            {gruppo.items.length} {gruppo.items.length === 1 ? 'farmaco' : 'farmaci'}
                          </span>
                        </td>
                      </tr>

{/* Farmaci della Categoria in Ordine Alfabetico */}
                      {gruppo.items.map((item, index) => {
                        const isExpanded = expandedDrug === item.principioAttivo;
                        const packSize = getPackSize(item.principioAttivo, item.unita);

                        // Calcoli automatici base (Regola A)
                        const cAccPT = Math.ceil((item.pianiAcc?.PT || 0) / packSize);
                        const cAcc1 = Math.ceil((item.pianiAcc?.['1'] || 0) / packSize);
                        const cAcc2 = Math.ceil((item.pianiAcc?.['2'] || 0) / packSize);
                        const cAcc3 = Math.ceil((item.pianiAcc?.['3'] || 0) / packSize);
                        const cAccPL = Math.ceil((item.pianiAcc?.PL || 0) / packSize);

                        const cNonPT = Math.ceil((item.pianiNonAcc?.PT || 0) / packSize);
                        const cNon1 = Math.ceil((item.pianiNonAcc?.['1'] || 0) / packSize);
                        const cNon2 = Math.ceil((item.pianiNonAcc?.['2'] || 0) / packSize);
                        const cNon3 = Math.ceil((item.pianiNonAcc?.['3'] || 0) / packSize);
                        const cNonPL = Math.ceil((item.pianiNonAcc?.PL || 0) / packSize);

                        // Applicazione override per singolo piano (se impostato manualmente dall'operatore)
                        const scatoleOverrides = manualOverrides[item.principioAttivo]?.scatolePiani || {};

                        const risolviPiano = (calcAcc: number, calcNon: number, pianoKey: string) => {
                          const overrideVal = scatoleOverrides[pianoKey];
                          const hasPlanOverride = typeof overrideVal === 'number';
                          const totCalc = calcAcc + calcNon;
                          const totSc = hasPlanOverride ? overrideVal : totCalc;

                          let accFinal = calcAcc;
                          let nonFinal = calcNon;

                          if (hasPlanOverride) {
                            if (totCalc > 0) {
                              const ratio = calcAcc / totCalc;
                              accFinal = Math.round(overrideVal * ratio);
                              nonFinal = overrideVal - accFinal;
                            } else {
                              if ((item.fabbisognoACC || 0) > 0 && (item.fabbisognoNonACC || 0) === 0) {
                                accFinal = overrideVal;
                                nonFinal = 0;
                              } else {
                                nonFinal = overrideVal;
                                accFinal = 0;
                              }
                            }
                          }
                          return { sc: totSc, acc: accFinal, non: nonFinal, isOverridden: hasPlanOverride, totCalc };
                        };

                        const pPT = risolviPiano(cAccPT, cNonPT, 'PT');
                        const p1 = risolviPiano(cAcc1, cNon1, '1');
                        const p2 = risolviPiano(cAcc2, cNon2, '2');
                        const p3 = risolviPiano(cAcc3, cNon3, '3');
                        const pPL = risolviPiano(cAccPL, cNonPL, 'PL');

                        const scPT = pPT.sc;
                        const sc1 = p1.sc;
                        const sc2 = p2.sc;
                        const sc3 = p3.sc;
                        const scPL = pPL.sc;

                        const scACC = pPT.acc + p1.acc + p2.acc + p3.acc + pPL.acc;
                        const scNonACC = pPT.non + p1.non + p2.non + p3.non + pPL.non;
                        const scTot = scPT + sc1 + sc2 + sc3 + scPL;

                        const overrideData = manualOverrides[item.principioAttivo];
                        const hasOverride = Boolean(
                          overrideData?.categoria ||
                          overrideData?.packSize ||
                          (overrideData?.scatolePiani && Object.keys(overrideData.scatolePiani).length > 0)
                        );

                        return (
                          <React.Fragment key={`${gruppo.id}-${index}`}>
                            <tr className="hover:bg-slate-50/80 transition-colors">
                              <td className="px-4 py-2.5">
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                  <span className="font-semibold text-slate-900 leading-tight">
                                    {item.principioAttivo}
                                  </span>

                                  {/* Selettore rapido categoria + tasto reset */}
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    <select
                                      value={manualOverrides[item.principioAttivo]?.categoria || gruppo.id}
                                      onChange={(e) => aggiornaOverride(item.principioAttivo, 'categoria', e.target.value)}
                                      className="text-[11px] font-medium bg-white border border-slate-200 hover:border-teal-400 text-slate-700 rounded-md px-1.5 py-0.5 focus:outline-none focus:ring-1 focus:ring-teal-500 cursor-pointer shadow-xs"
                                      title="Cambia categoria armadio (salvato per sempre)"
                                    >
                                      {Object.values(CATEGORIE_CONFIG).map(c => (
                                        <option key={c.id} value={c.id}>
                                          {c.icon} {c.label}
                                        </option>
                                      ))}
                                    </select>

                                    {hasOverride && (
                                      <button
                                        type="button"
                                        onClick={() => resetOverride(item.principioAttivo)}
                                        className="p-1 text-slate-400 hover:text-red-500 rounded transition-colors"
                                        title="Ripristina valori automatici (categoria, pezzi e scatole)"
                                      >
                                        <RotateCcw className="h-3 w-3" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                              </td>

                              {/* Pezzi per scatola modificabili al volo */}
                              <td className="px-2 py-2.5 text-center">
                                <input
                                  type="number"
                                  min="1"
                                  max="999"
                                  value={packSize}
                                  onChange={(e) => {
                                    const val = parseInt(e.target.value, 10);
                                    if (!isNaN(val) && val > 0) {
                                      aggiornaOverride(item.principioAttivo, 'packSize', val);
                                    }
                                  }}
                                  className={`w-12 text-center font-mono text-xs py-0.5 px-1 rounded border transition-colors ${
                                    manualOverrides[item.principioAttivo]?.packSize
                                      ? 'border-teal-500 bg-teal-50/70 text-teal-900 font-black ring-1 ring-teal-400'
                                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 focus:bg-white focus:border-teal-500'
                                  }`}
                                  title="Pezzi per scatola (modifica e salva per sempre)"
                                />
                              </td>

                              {/* Colonne Scatole per Piano modificabili con salvataggio permanente */}
                              {[
                                { piano: 'PT', data: pPT },
                                { piano: '1', data: p1 },
                                { piano: '2', data: p2 },
                                { piano: '3', data: p3 },
                                { piano: 'PL', data: pPL },
                              ].map(({ piano, data }) => (
                                <td key={piano} className="px-1.5 py-2.5 text-center">
                                  <input
                                    type="number"
                                    min="0"
                                    max="999"
                                    value={data.isOverridden ? data.sc : (data.sc > 0 ? data.sc : '')}
                                    placeholder="—"
                                    onChange={(e) => {
                                      const val = e.target.value === '' ? null : parseInt(e.target.value, 10);
                                      aggiornaScatolePiano(item.principioAttivo, piano, val);
                                    }}
                                    className={`w-11 text-center font-bold text-xs py-0.5 px-0.5 rounded border transition-colors ${
                                      data.isOverridden
                                        ? 'border-teal-500 bg-teal-50 text-teal-900 font-black ring-1 ring-teal-400 shadow-xs'
                                        : data.sc > 0
                                        ? 'border-transparent hover:border-slate-300 bg-transparent text-slate-900 focus:bg-white focus:border-teal-500'
                                        : 'border-transparent hover:border-slate-200 bg-transparent text-slate-300 placeholder:text-slate-300 focus:bg-white focus:border-teal-500'
                                    }`}
                                    title={`Piano ${piano}: ${data.sc} SC (calcolo automatico: ${data.totCalc} SC). Clicca per modificare e salvare.`}
                                  />
                                </td>
                              ))}
                          <td className="px-4 py-3 text-center font-black text-teal-700 bg-teal-50/60 text-sm">
                            {scTot} SC
                          </td>
                          <td className="px-3 py-3 text-center font-bold text-blue-700">
                            {scACC > 0 ? `${scACC} SC` : '0'}
                          </td>
                          <td className="px-3 py-3 text-center font-bold text-amber-700">
                            {scNonACC > 0 ? `${scNonACC} SC` : '0'}
                          </td>
                          <td className="px-3 py-3 text-center">
                            <button
                              type="button"
                              onClick={() => setExpandedDrug(isExpanded ? null : item.principioAttivo)}
                              className="inline-flex items-center gap-1 text-[11px] text-teal-700 font-semibold hover:underline"
                            >
                              {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                              <span>{isExpanded ? 'Chiudi' : 'Ospiti'}</span>
                            </button>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-slate-50/70 border-b border-slate-200">
                            <td colSpan={11} className="px-6 py-3">
                              <div className="space-y-1.5">
                                <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                                  Dettaglio Ospiti e Piano:
                                </span>
                                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2 pt-1">
                                  {item.dettaglioOspiti.map((osp: any, i: number) => (
                                    <div key={i} className="flex items-center justify-between p-2 bg-white rounded-lg border border-slate-200 text-xs">
                                      <span className="font-semibold text-slate-700">{osp.ospiteId}</span>
                                      <div className="flex items-center gap-2">
                                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                          osp.regime === 'ACC' ? 'bg-blue-100 text-blue-700' : 'bg-amber-100 text-amber-700'
                                        }`}>
                                          {osp.regime}
                                        </span>
                                        <span className="font-black text-slate-900">{osp.quantita31GG} {(item.unita || 'PZ').toUpperCase()}</span>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </React.Fragment>
              ))
            )}
          </tbody>
            </table>
          </div>
        </div>
      </>
    )}

        </div>
      </div>
    );
}