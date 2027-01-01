import React, { useState, useEffect, useMemo, useRef, useDeferredValue, useCallback } from 'react';
import { flushSync } from 'react-dom';
import { Search, Plus, Trash2, X, EyeOff, Eye, AlertTriangle, Camera, Download, Filter, Clock, ArrowUpRight, ArrowDownRight, ArrowUpDown, ArrowUp, ArrowDown, Printer, ShoppingCart, CheckCircle2, Lock, Unlock, ArrowRightLeft, Pill, FolderInput, Pencil, Calendar } from 'lucide-react';
import {
  totalQty,
  ITEM_TYPES,
  isBelowThreshold,
  getOrderDeficit,
  supabase,
} from '@/lib/supabase';
import { exportMedicationsExcel } from '@/lib/excel';
import { isAntibiotic } from '@/lib/antibiotics';
import { isTopico } from '@/lib/topici';
import ScannerModal from '@/components/ScannerModal';
import ReceiveModal from '@/components/ReceiveModal';
import NonInUsoTab from '@/components/NonInUsoTab';
import ScadenzeTab from '@/components/ScadenzeTab';
import {
  fetchTuttiLotti,
  rimuoviLottiPerFarmaco,
  trasferisciLottiPLaPiano,
  giorniAllaScadenza,
  classificaUrgenza,
  formatScadenzaItaliana,
  type LottoScadenza,
  type PianoOperativo,
} from '@/lib/lottiService';
import { caricaStatoTerapie } from '../statoService';
import {
  calcolaDistribuzionePianiCompleta,
  getStatoConfermaDistribuzione,
  salvaConfermaDistribuzione,
  calcolaFarmaciNonInUso,
  getIdsConfermatiNonInUso,
  salvaConfermaNonInUso,
  calcolaOrdiniDaGiacenza,
} from '../distributionAlerts';
import {
  getProntuarioSnapshot,
  subscribeProntuario,
  syncProntuarioDaCloud,
  cercaVociProntuario,
  trovaFormulazioneProntuario,
  testoSembraCombinato,
  compattaChiaveProntuario,
  type SchedaProntuarioRsa,
  type FormulazioneProntuarioRsa,
} from '@/lib/prontuarioSync';

const REGEX_DOSAGGIO_TRONCO_INV =
  /\d+[.,](?:\s*(?:mg|mcg|µg|ug|g|gr|ml|ui|%)|$)/i;

const pulisciSegnapostoInv = (raw: unknown): string => {
  const s = String(raw ?? '').trim();
  if (!s || s === '—' || s === '–' || s === '-' || s === '--') return '';
  return s;
};

const TERAPIE_CACHE_TTL_MS = 30_000;
let terapieCacheRes: { success: boolean; data: any } | null = null;
let terapieCacheTs = 0;
let terapieInFlight: Promise<any> | null = null;

async function caricaStatoTerapieConCache() {
  const now = Date.now();
  if (terapieCacheRes && now - terapieCacheTs < TERAPIE_CACHE_TTL_MS) {
    return terapieCacheRes;
  }
  if (terapieInFlight) {
    return terapieInFlight;
  }
  terapieInFlight = caricaStatoTerapie()
    .then((res: any) => {
      if (res && res.success && res.data) {
        terapieCacheRes = { success: true, data: res.data };
        terapieCacheTs = Date.now();
      }
      return res;
    })
    .finally(() => {
      terapieInFlight = null;
    });
  return terapieInFlight;
}

interface SchedaIndexInvItem {
  scheda: SchedaProntuarioRsa;
  isCombinata: boolean;
  parti: { low: string; comp: string }[];
  princLow: string;
  princComp: string;
  aliasCompSet: Set<string>;
  aliasLong: { low: string; comp: string }[];
}

interface SchedeIndexInv {
  byId: Map<string, SchedaProntuarioRsa>;
  byPaBase: Map<string, SchedaProntuarioRsa>;
  items: SchedaIndexInvItem[];
}

const schedeIndexInvCache = new WeakMap<
  SchedaProntuarioRsa[],
  SchedeIndexInv
>();

const getSchedeIndexInv = (schede: SchedaProntuarioRsa[]): SchedeIndexInv => {
  const cached = schedeIndexInvCache.get(schede);
  if (cached) return cached;

  const byId = new Map<string, SchedaProntuarioRsa>();
  const byPaBase = new Map<string, SchedaProntuarioRsa>();
  const items: SchedaIndexInvItem[] = [];

  for (const s of schede) {
    if (!byId.has(s.id)) byId.set(s.id, s);
    const princBase = s.principioAttivo.replace(/\([^)]*\)/g, '').trim();
    const princBaseComp = compattaChiaveProntuario(princBase);
    if (princBaseComp && !byPaBase.has(princBaseComp)) {
      byPaBase.set(princBaseComp, s);
    }

    const isCombinata = s.principioAttivo.includes('+');
    const parti = isCombinata
      ? princBase
          .split('+')
          .map((p) => p.trim().toLowerCase())
          .filter((p) => p.length >= 3)
          .map((p) => ({ low: p, comp: compattaChiaveProntuario(p) }))
      : [];

    const aliasCompSet = new Set<string>();
    const aliasLong: { low: string; comp: string }[] = [];
    for (const a of s.alias) {
      const aComp = compattaChiaveProntuario(a);
      if (aComp) aliasCompSet.add(aComp);
      const al = a.trim().toLowerCase();
      if (al.length >= 4) {
        aliasLong.push({ low: al, comp: compattaChiaveProntuario(al) });
      }
    }

    items.push({
      scheda: s,
      isCombinata,
      parti,
      princLow: princBase.length >= 3 ? princBase.toLowerCase() : '',
      princComp: princBase.length >= 3 ? princBaseComp : '',
      aliasCompSet,
      aliasLong,
    });
  }

  const index: SchedeIndexInv = { byId, byPaBase, items };
  schedeIndexInvCache.set(schede, index);
  return index;
};

const trovaSchedaProntuarioPerMed = (
  med: any,
  schede: SchedaProntuarioRsa[]
): SchedaProntuarioRsa | null => {
  if (!schede || schede.length === 0) return null;
  const index = getSchedeIndexInv(schede);

  if (med?.prontuario_key) {
    const byId = index.byId.get(String(med.prontuario_key));
    if (byId) return byId;
  }

  const ai = pulisciSegnapostoInv(med?.active_ingredient);
  const cn = pulisciSegnapostoInv(med?.commercial_name);
  const aiComp = compattaChiaveProntuario(ai.replace(/\([^)]*\)/g, '').trim());
  const cnComp = compattaChiaveProntuario(cn);

  if (aiComp.length >= 3) {
    const esatta = index.byPaBase.get(aiComp);
    if (esatta) return esatta;
  }

  const unito = `${ai} ${cn}`.toLowerCase();
  if (!unito.trim()) return null;
  const compUnito = compattaChiaveProntuario(unito);
  const docCombinato =
    ai.includes('+') ||
    /[a-zàèéìòù]{3,}\s*\/\s*[a-zàèéìòù]{2,}/i.test(ai) ||
    testoSembraCombinato(ai) ||
    testoSembraCombinato(cn);

  let migliore: SchedaProntuarioRsa | null = null;
  let bestScore = 0;

  for (const item of index.items) {
    if (docCombinato && !item.isCombinata) continue;
    let score = 0;

    if (item.isCombinata) {
      if (
        item.parti.length >= 2 &&
        item.parti.every(
          (p) => unito.includes(p.low) || compUnito.includes(p.comp)
        )
      ) {
        score += 140;
      }
    } else if (
      item.princLow &&
      (unito.includes(item.princLow) || compUnito.includes(item.princComp))
    ) {
      score += 90;
    }

    const matchAliasEsatto =
      cnComp.length >= 3 && item.aliasCompSet.has(cnComp);
    const matchAlias =
      matchAliasEsatto ||
      item.aliasLong.some(
        (a) => unito.includes(a.low) || compUnito.includes(a.comp)
      );
    if (matchAlias) {
      score += matchAliasEsatto ? 155 : 40;
    }

    if (score > bestScore) {
      bestScore = score;
      migliore = item.scheda;
    }
  }

  return bestScore > 0 ? migliore : null;
};

const ADMIN_PIN = '1234'; // Puoi cambiare questo PIN quando vuoi

const PRONTUARIO_CATEGORIZZATO = [
  {
    section: "A: MEDICAZIONI SPECIFICHE",
    items: [
      "Benda Idrofila Mt 0,5 x Cm 10",
      "Bende Cotone X Ingessare (Germania)",
      "Bende Elastiche A Rete Per Medicazione",
      "Cotone Idrofilo 1 Kg",
      "Metalline Allevyn 10 X 10",
      "Telo Sterile Monouso 35X50"
    ]
  },
  {
    section: "B: MEDICAZIONI ASPECIFICHE",
    items: [
      "Cerotti di Carta",
      "Cerotti Premedicati 5x7 Cm",
      "Cerotto in Carta 9x2,5",
      "Compresse Garza Idrofila Sterile 18x40",
      "Compresse Garza Idrofila Sterile 36x40",
      "Eurofix Cerotto Estensibile Aerato Cm 10 X 10",
      "Eurofix Cerotto Estensibile Aerato Cm 10 X 15",
      "Garze Non Sterili 20 X 20 Kg",
      "Medicazione Adesiva Pronta 15 X 8",
      "Medicazione Adesiva Pronta 5 X 7",
      "Medicazione Adesiva Pronta Cerotti 10 X 8",
      "Rete Elastica Tubolare Calibro 5",
      "Rete Elastica Tubolare Calibro 4",
      "Rete Elastica Tubolare Calibro 3",
      "Otattina Germanica 10Cm"
    ]
  },
  {
    section: "C: PRESIDI UROLOGICI",
    items: [
      "Catetere Vescicale Foley Silicone N° 12 3V",
      "Catetere Vescicale Foley Silicone N° 14 3V",
      "Catetere Vescicale Foley Silicone N° 16 3V",
      "Catetere Vescicale Foley Silicone N° 18 3V",
      "Catetere Vescicale Foley Silicone N° 20 3V",
      "Sacca Gamba Urina",
      "Sacca Per Urine Monouso Graduata 130 Cm Con Rubinetto",
      "Supporto Sacca Per Urine (Plastica)",
      "Tappo Per Catetere"
    ]
  },
  {
    section: "D: PRESIDI SPECIALI",
    items: [
      "Bisturi Monouso Lama 10",
      "Bisturi Monouso Lama 11",
      "Bisturi Monouso Lama 15",
      "Cannula di Guedel 80",
      "Carta Per ECG AR 600 Fogli",
      "Carta Per ECG Rotolo (100 G)",
      "Elettrodi Monouso X ECG In Tessuto",
      "Elettrodi Monouso Per ECG REF F9060",
      "Filo Per Sutura Ago 2/0",
      "Filo Per Sutura Ago 3/0",
      "Filo Per Sutura Ago 4/0",
      "Fonendoscopio",
      "Frantumapillole",
      "Ghiaccio Istantaneo",
      "Termometro Digitale Ascellare",
      "Guanti Sterili Chirurgico 6,5",
      "Guanti Sterili Chirurgico 7,5",
      "Guanti Sterili Chirurgico 8,5",
      "Kit Monouso Per Aerosol",
      "Mascherina Chirurgica A 3 Strati",
      "Mascherina Chirurgica A Fazzoletto",
      "Mascherina Ossigeno",
      "Occhialini O2 T",
      "Ossido Di Zinco Da Kg 1",
      "Pinze X Togliere Punti Metallici (Plastica)",
      "Pulsiossimetro",
      "Scovolino Per Tracheocannula 8mm",
      "Sfigmomanometro",
      "Sonda Rettale",
      "Sondini Naso-Gastrici",
      "Taglia Pillole Grande Dimensione",
      "Termometro Da Frigorifero",
      "Termometro Elettronico Istantaneo",
      "Tubo Di Collegamento Per Aspiratore",
      "Vasellina Bianca 1 Kg",
      "Vassoi Inox 40X30 Cm"
    ]
  },
  {
    section: "D1: DISINFETTANTI",
    items: [
      "Acqua Ossigenata",
      "Alcool Etilico Denaturato Lt 1",
      "Amuchina Concentrata Al 3%",
      "Amuchina Gel Antisettico Mani Flacone Da 500 Ml",
      "Prontosan Soluzione 350 Ml",
      "Disinfettante Ambientale",
      "Disinfettante Ferite Spray 250 Ml",
      "Disinfettante Mani Per Lavandino 1 Lt",
      "Disinfettante Per Ferri",
      "Disinfettante Per Mani Senza Acqua",
      "Iodiopovidone 10% Soluzione Cutanea Fl 50 Ml"
    ]
  },
  {
    section: "D2: TRACHEOSTOMIA",
    items: [
      "Metalline Tracheo",
      "Reggi Cannula Tracheale",
      "Sonda X Aspirazione 3,3 Mm CH 16"
    ]
  },
  {
    section: "D3: DIABETE",
    items: [
      "Apparecchio X Curva Glicemica",
      "Glucometer Elit",
      "Lancetta Pungidito Universale Per Penna",
      "Insupen 0,30mm (G30)x8mm",
      "Penna Pungidito Universale (Diab)",
      "Strisce Reattive Per Curva Glicemica"
    ]
  },
  {
    section: "E: PRESIDI ENDOVENOSI",
    items: [
      "Aghi Vacutainer Farfalla 21 G",
      "Aghi A Farfalla 23 G",
      "Aghi A Farfalla 25 G",
      "Catetere Intravenoso 18 G",
      "Catetere Intravenoso 20 G",
      "Catetere Intravenoso 22 G",
      "Catetere Intravenoso 24 G",
      "Cestello Porta Flebo",
      "Deflussore Per Flebolisi",
      "Laccio Emostatico Tubolare",
      "Otturatore X Catetere Intravenoso G 18",
      "Otturatore X Catetere Intravenoso G 20",
      "Otturatore X Catetere Intravenoso G 22",
      "Otturatore X Catetere Intravenoso G 24",
      "Piantane X Flebo (Ruote)",
      "Regolatori Di Flusso Per Flebo",
      "Rubinetto Tre Vie X Con Prolunga Cm10",
      "Siringa Sterile Per Insulina 0,5 Ml Ago 30G",
      "Siringhe 2,5 Ml",
      "Siringhe 5 Ml",
      "Siringhe 10 Ml",
      "Siringhe 20 Ml",
      "Siringhe 60 Ml",
      "Steriblock Veno",
      "Vacumed Holder"
    ]
  },
  {
    section: "F: MEDICAZIONI SPECIALI",
    items: [
      "Bende Ossido Di Zinco",
      "Garza Iodoformica 1 Mt",
      "Garza Iodoformica Rotolo 5 Mt 7 Cm",
      "Garze Auricolare Iodoformica 1 Cm",
      "Garze Iodiopovidone",
      "Garze Sterile 10X10",
      "Idrogel Tubo 15 Gr",
      "Medicazione Alginato 10X10 Cm",
      "Medicazione Alginato Con Argento 10X10 Cm",
      "Medicazione Poliuretano 10X10 Cm",
      "Medicazione Poliuretano 20X20 Cm",
      "Steril Stripes 19X72 Mm",
      "Steril Stripes 6X38 Mm",
      "Steril Stripes 6X75 Mm",
      "Medicazione Paraffina Garza",
      "Farmactive Spray Argento Flaconi"
    ]
  },
  {
    section: "G: PRESIDI ANTI DECUBITO",
    items: [
      "Cuscino Antidecubito (Fibra Cava A 3 Sezioni)",
      "Kit Materasso + Compressore Antidecubito Curativo",
      "Kit Materasso + Compressore Antidecubito Rombi",
      "Parasponde Imbottiti",
      "Talloniere In Fibra Cava (2 Fasce)"
    ]
  },
  {
    section: "H: MEZZI CONTENZIONE",
    items: [
      "Cinture Di Contenimento Per Il Letto Con Fibia",
      "Fascia Fermabraccia / Fermagambe",
      "Fascia Pettorale - Addominale Cotone",
      "Imbragatura Pelvica (Taglia Standard) Cotone",
      "Manopola Di Protezione Con Tessuto A Rete Superiore",
      "Manopola Di Protezione Totalmente Imbottita",
      "Pettorina",
      "Sollevatori Elettrici",
      "Sollevatori Manuali"
    ]
  },
  {
    section: "PRESIDI FUORI PRONTUARIO",
    items: [
      "Allevyn Sacrum Adesivo",
      "Bavaglino Impermeabile Cm 45X90",
      "Sfigmomanometro Digitale",
      "Cuscini Di Postura Ne 44",
      "Talloniere Allevyn",
      "Hydrogel Con Alginato Nu-Gel",
      "Acqua Distillata",
      "Forbici Per Benda Taglia Piccola",
      "Abbassalingua In Legno",
      "Bastoncino Di Spugna X Pulizia Cavo Orale",
      "Bottone Magnetico Segufix",
      "Chiave Magnetica Segufix",
      "Crema Base",
      "Clisma Lax 133Ml",
      "Set Prelievo",
      "Prolunga Per O2 Terapie",
      "Aghi Ipodermici Monouso 18G",
      "Flussimetri Ad Area Per Ossigeno Terapia Qmed",
      "Pinzetta Per Medicazioni"
    ]
  }
];
const PRONTUARIO_NOMI = new Set(
  PRONTUARIO_CATEGORIZZATO.flatMap((g) => g.items.map((i) => i.trim().toLowerCase()))
);
const FARMACI_SECTION_ORDER: { [key: string]: number } = {
  'COMPRESSE / CAPSULE': 1,
  'BUSTINE': 2,
  'GOCCE': 3,
  'CEROTTI': 4,
  'PUFF / INALATORI': 5,
  'COLLIRIO': 6,
  'FIALE / FLACONE / INIETTABILI': 7,
  'SCIROPPI': 8,
  'SUPPOSTE': 9,
  'CREME / POMATE': 10,
  'ALTRI FARMACI': 99
};

type Props = {
  title: string;
  medications: any[];
  category: 'farmaco' | 'presidio';
  onAdd: (med: any) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
    onUpdate: (id: string, updates: any) => Promise<void>;
  onOpenOrdini?: () => void;
};

const DATE_TIME_FMT_INV = new Intl.DateTimeFormat('it-IT', {
  day: '2-digit',
  month: '2-digit',
  year: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const dateTimeCacheInv = new Map<string, string>();

const formatDateTime = (dateString?: string): string => {
  if (!dateString) return '—';
  const cached = dateTimeCacheInv.get(dateString);
  if (cached !== undefined) return cached;
  const date = new Date(dateString);
  if (isNaN(date.getTime())) return '—';
  const formatted = DATE_TIME_FMT_INV.format(date);
  if (dateTimeCacheInv.size >= 1500) {
    dateTimeCacheInv.clear();
  }
  dateTimeCacheInv.set(dateString, formatted);
  return formatted;
};

function EditableText({ value, onSave }: { value: string; onSave: (val: string) => void }) {
  const [val, setVal] = useState(value || '');
  useEffect(() => setVal(value || ''), [value]);
  return (
    <input
      type="text"
      value={val}
      onChange={(e) => setVal(e.target.value)}
      onBlur={() => { if (val !== value) onSave(val); }}
      className="w-full bg-transparent border border-transparent hover:border-slate-300 focus:border-teal-500 focus:bg-white rounded px-1 py-0.5 outline-none text-xs truncate"
    />
  );
}

function ProtectedEditableText({ value, onSave }: { value: string; onSave: (val: string) => void }) {
  const [val, setVal] = useState(value || '');
  const [isEditable, setIsEditable] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    setVal(value || '');
  }, [value]);

  const handleCommit = () => {
    const trimmedNew = val.trim();
    const trimmedOld = (value || '').trim();
    if (trimmedNew !== trimmedOld && trimmedNew.length > 0) {
      onSave(trimmedNew);
    } else {
      setVal(value || '');
    }
    setIsEditable(false);
  };

  return (
    <div className="relative w-full max-w-[170px]">
      {!isEditable ? (
        <div
          onClick={() => setConfirming(true)}
          title={value || ''}
          className="w-full cursor-pointer px-1 py-0.5 text-xs truncate font-medium text-slate-800 hover:bg-slate-100 rounded"
        >
          {value || '—'}
        </div>
      ) : (
        <input
          type="text"
          value={val}
          autoFocus
          onChange={(e) => setVal(e.target.value)}
          onBlur={handleCommit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              handleCommit();
            } else if (e.key === 'Escape') {
              setVal(value || '');
              setIsEditable(false);
            }
          }}
          className="w-full bg-white border border-teal-500 rounded px-1 py-0.5 outline-none text-xs truncate font-medium text-slate-800 shadow-sm"
        />
      )}

      {confirming && (
        <div className="absolute left-0 -top-1 z-50 flex items-center gap-1.5 bg-amber-50 p-1.5 rounded-lg border-2 border-amber-400 shadow-2xl">
          <span className="text-[11px] text-amber-900 font-bold whitespace-nowrap">Confermi modifica?</span>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setConfirming(false);
              setIsEditable(true);
            }}
            className="bg-emerald-600 hover:bg-emerald-700 text-white px-2 py-0.5 rounded text-[11px] font-bold shadow"
          >
            Sì
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setVal(value || '');
              setConfirming(false);
            }}
            className="bg-slate-200 hover:bg-slate-300 text-slate-700 px-2 py-0.5 rounded text-[11px] font-bold"
          >
            No
          </button>
        </div>
      )}
    </div>
  );
}

function EditableType({ value, onSave }: { value: string; onSave: (val: string) => void }) {
  return (
    <select
      value={value || 'Compresse'}
      onChange={(e) => onSave(e.target.value)}
      className="w-full bg-transparent border border-transparent hover:border-slate-300 focus:border-teal-500 focus:bg-white rounded px-1 py-0.5 outline-none text-xs cursor-pointer truncate"
    >
      {ITEM_TYPES.map((t: string) => (
        <option key={t} value={t}>{t}</option>
      ))}
    </select>
  );
}

function EditableQty({ value, onSave }: { value: number; onSave: (val: number) => void }) {
  const [val, setVal] = useState(value?.toString() || '0');
  useEffect(() => setVal(value?.toString() || '0'), [value]);
  return (
    <input
      type="number"
      min="0"
      value={val}
      onChange={(e) => setVal(e.target.value)}
      onBlur={() => {
        const num = parseInt(val, 10);
        if (!isNaN(num) && num !== value) onSave(num);
        else setVal(value?.toString() || '0');
      }}
      className="w-10 text-center bg-transparent border border-transparent hover:border-slate-300 focus:border-teal-500 focus:bg-white rounded px-0.5 py-0.5 outline-none text-xs tabular-nums font-semibold"
    />
  );
}

type InventoryRowProps = {
  med: any;
  category: 'farmaco' | 'presidio';
  floorFilter: string;
  showHeader: boolean;
  displaySectionLabel: string;
  isRenamingSection: boolean;
  renameVal: string;
  isChecked: boolean;
  isConfirming: boolean;
  isPopoverOpen: boolean;
  isSectionEditOpen: boolean;
  ordInfo: any;
  medLotti?: LottoScadenza[];
  change?: { diff: number; type: 'carico' | 'scarico' };
  sectionOptions?: { key: string; label: string }[];
  onToggleSelect: (id: string) => void;
  onUpdateMed: (med: any, updates: any) => void;
  onToggleRowOrder: (med: any) => void;
  onOpenTransfer: (med: any) => void;
  onOpenMoveNonInUso: (med: any) => void;
  onToggleHidden: (med: any) => void;
  onRequestDelete: (id: string) => void;
  onConfirmDelete: (med: any) => void;
  onCancelDelete: () => void;
  onTogglePopoverLotto: (id: string | null) => void;
  onOpenScadenzeTab: () => void;
  onToggleSectionEdit: (id: string | null) => void;
  onSelectSection: (med: any, newSection: string) => void;
  onStartRenameSection: (sectionKey: string, currentLabel: string) => void;
  onRenameValChange: (val: string) => void;
  onSaveRename: () => void;
  onCancelRename: () => void;
};

const InventoryRow = React.memo(function InventoryRow({
  med,
  category,
  floorFilter,
  showHeader,
  displaySectionLabel,
  isRenamingSection,
  renameVal,
  isChecked,
  isConfirming,
  isPopoverOpen,
  isSectionEditOpen,
  ordInfo,
  medLotti,
  change,
  sectionOptions,
  onToggleSelect,
  onUpdateMed,
  onToggleRowOrder,
  onOpenTransfer,
  onOpenMoveNonInUso,
  onToggleHidden,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
  onTogglePopoverLotto,
  onOpenScadenzeTab,
  onToggleSectionEdit,
  onSelectSection,
  onStartRenameSection,
  onRenameValChange,
  onSaveRename,
  onCancelRename,
}: InventoryRowProps) {
  const total = totalQty(med);
  const isLow = isBelowThreshold(med);
  const totDaOrdinare = category === 'farmaco'
    ? (ordInfo ? ordInfo.totalToOrder : getOrderDeficit(med).total)
    : 0;
  const isNonInUsoZero = Boolean(ordInfo?.isNonInUso);
  const inArrivoTot = med.is_ordered
    ? (Number(med.ordered_acc) || 0) + (Number(med.ordered_non_acc) || 0)
    : 0;

  const colSpanCount = category === 'presidio' ? 12 : 13;

  return (
    <React.Fragment>
      {showHeader && (
        <tr className="bg-teal-700 text-white font-bold">
          <td colSpan={colSpanCount} className="px-3 py-1.5 text-xs tracking-wider">
            {isRenamingSection ? (
              <span className="no-print flex flex-wrap items-center gap-1.5">
                <input
                  value={renameVal}
                  onChange={(e) => onRenameValChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') onSaveRename();
                    if (e.key === 'Escape') onCancelRename();
                  }}
                  className="text-slate-800 text-xs rounded px-2 py-1 w-64 max-w-full"
                  autoFocus
                />
                <button onClick={onSaveRename} className="bg-white text-teal-800 px-2 py-0.5 rounded text-[11px] font-bold">
                  Salva
                </button>
                <button onClick={onCancelRename} className="bg-teal-900 text-white px-2 py-0.5 rounded text-[11px]">
                  Annulla
                </button>
              </span>
            ) : (
              <span className="flex items-center gap-2">
                {displaySectionLabel}
                {category === 'presidio' && (
                  <button
                    onClick={() => onStartRenameSection(med.section, displaySectionLabel)}
                    className="no-print p-0.5 rounded text-teal-100 hover:text-white hover:bg-teal-600"
                    title="Cambia nome categoria"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                )}
              </span>
            )}
          </td>
        </tr>
      )}
      <tr
        className={`border-b border-slate-100 last:border-0 transition-colors relative ${
          isChecked ? 'bg-teal-50/60' : med.hidden ? 'bg-slate-200/70 text-slate-500' : (isLow || totDaOrdinare > 0) ? 'bg-amber-100' : 'hover:bg-slate-50/50'
        }`}
      >
        <td className="no-print w-8 px-1.5 py-1 text-center">
          <input
            type="checkbox"
            checked={isChecked}
            onChange={() => onToggleSelect(med.id)}
            className="rounded border-slate-300 text-teal-600 focus:ring-teal-200 cursor-pointer"
          />
        </td>
        <td className="px-2 py-1 w-[170px] relative">
          <div className="flex items-center gap-1.5">
            <div className="flex-1 overflow-visible">
              <ProtectedEditableText
                value={med.active_ingredient}
                onSave={(v: string) => onUpdateMed(med, { active_ingredient: v })}
              />
            </div>

            {category === 'farmaco' && medLotti && medLotti.length > 0 && (() => {
              const firstLotto = medLotti[0];
              const gg = giorniAllaScadenza(firstLotto.scadenza_iso);
              const urg = classificaUrgenza(firstLotto.scadenza_iso);

              const badgeStyle = urg === 'scaduto'
                ? 'bg-rose-100 text-rose-800 border-rose-300'
                : urg === 'entro_30_giorni'
                ? 'bg-orange-100 text-orange-800 border-orange-300'
                : urg === 'entro_60_giorni'
                ? 'bg-amber-100 text-amber-800 border-amber-300'
                : 'bg-emerald-50 text-emerald-700 border-emerald-200';

              const label = urg === 'scaduto'
                ? 'SCADUTO'
                : urg === 'entro_30_giorni'
                ? `${gg} gg`
                : formatScadenzaItaliana(firstLotto.scadenza_iso, firstLotto.scadenza_label);

              return (
                <div className="relative inline-block no-print">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onTogglePopoverLotto(isPopoverOpen ? null : med.id);
                    }}
                    className={`px-1.5 py-0.5 rounded text-[9px] font-bold border whitespace-nowrap cursor-pointer transition-colors ${badgeStyle}`}
                    title={`Lotto: ${firstLotto.lotto || '—'} (Piano ${firstLotto.piano}) - Clicca per dettaglio`}
                  >
                    {label}
                  </button>

                  {isPopoverOpen && (
                    <div
                      className="absolute left-0 top-full mt-1 z-50 bg-white border border-slate-300 rounded-xl shadow-2xl p-2.5 min-w-[250px] text-left text-slate-800 text-[11px] animate-in fade-in zoom-in-95"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-center justify-between border-b pb-1.5 mb-1.5">
                        <span className="font-bold text-slate-900">Lotti Attivi ({medLotti.length})</span>
                        <button
                          type="button"
                          onClick={() => onTogglePopoverLotto(null)}
                          className="text-slate-400 hover:text-slate-600 p-0.5"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                      <div className="max-h-40 overflow-y-auto space-y-1">
                        {medLotti.map((lot) => {
                          const gL = giorniAllaScadenza(lot.scadenza_iso);
                          const uL = classificaUrgenza(lot.scadenza_iso);
                          return (
                            <div key={lot.id} className="flex items-center justify-between gap-2 p-1 rounded bg-slate-50 border border-slate-100">
                              <div>
                                <span className="font-bold text-teal-800">Piano {lot.piano}: </span>
                                <span className="font-mono">{lot.lotto || '—'}</span>
                                <div className="text-[10px] text-slate-500">
                                  Scad: {formatScadenzaItaliana(lot.scadenza_iso, lot.scadenza_label)}
                                </div>
                              </div>
                              <div className="text-right">
                                <span className="font-bold">{lot.quantita} sc</span>
                                <div className={`text-[9px] font-bold ${
                                  uL === 'scaduto' ? 'text-rose-600' : uL === 'entro_30_giorni' ? 'text-orange-600' : 'text-slate-400'
                                }`}>
                                  {uL === 'scaduto' ? 'Scaduto' : `${gL} gg`}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      <div className="pt-1.5 mt-1 border-t text-right">
                        <button
                          type="button"
                          onClick={() => {
                            onTogglePopoverLotto(null);
                            onOpenScadenzeTab();
                          }}
                          className="text-[10px] text-teal-700 font-bold hover:underline"
                        >
                          Apri registro completo →
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            <button
              type="button"
              onClick={() => onToggleRowOrder(med)}
              className={`no-print p-0.5 rounded transition-colors whitespace-nowrap ${
                med.is_ordered
                  ? 'bg-sky-100 text-sky-800 border border-sky-300 font-bold px-1 text-[9px] flex items-center gap-0.5'
                  : isNonInUsoZero
                  ? 'text-slate-200 cursor-not-allowed'
                  : totDaOrdinare > 0
                  ? 'bg-amber-200 text-amber-950 border border-amber-400 font-extrabold px-1 text-[9px] flex items-center gap-0.5 hover:bg-sky-100 hover:text-sky-900'
                  : 'text-slate-300 hover:text-sky-600 hover:bg-sky-50'
              }`}
              title={
                med.is_ordered
                  ? `In Ordine${inArrivoTot > 0 ? ` (${inArrivoTot} sc)` : ''} — clicca per togliere`
                  : isNonInUsoZero
                  ? '0 ospiti attivi: non ordinare (sposta in Non in uso)'
                  : totDaOrdinare > 0
                  ? `Da ordinare: +${totDaOrdinare} sc in base alla giacenza — clicca per segnare IN ORDINE`
                  : 'Segna come IN ORDINE'
              }
            >
              <ShoppingCart className="h-3 w-3" />
              {med.is_ordered && (
                <span>In Ordine{inArrivoTot > 0 ? ` (${inArrivoTot})` : ''}</span>
              )}
              {!med.is_ordered && !isNonInUsoZero && totDaOrdinare > 0 && (
                <span>+{totDaOrdinare}</span>
              )}
            </button>

            {med.hidden && (
              <span className="bg-slate-400 text-white text-[9px] font-bold px-1.5 py-0.5 rounded uppercase tracking-wider whitespace-nowrap shadow-sm">
                Archiviato
              </span>
            )}
          </div>
        </td>

        {category === 'farmaco' ? (
          <>
            <td className="px-2 py-1 w-[75px]">
              <EditableText value={med.dosage} onSave={(v: string) => onUpdateMed(med, { dosage: v })} />
            </td>
            <td className="px-2 py-1 w-[105px]">
              <EditableType value={med.item_type} onSave={(v: string) => onUpdateMed(med, { item_type: v })} />
            </td>
          </>
        ) : (
          <td className="px-2 py-1 text-center w-[90px]">
            <EditableQty value={med.pack_size || 1} onSave={(v: number) => onUpdateMed(med, { pack_size: v })} />
          </td>
        )}

        <td className="px-2 py-1 w-[110px]">
          <EditableText value={med.commercial_name} onSave={(v: string) => onUpdateMed(med, { commercial_name: v })} />
        </td>

        {category === 'presidio' && (
          <td className={`px-2 py-1 w-10 ${floorFilter === 'mc' ? 'bg-amber-50 font-bold' : 'bg-slate-50/50'}`}>
            <EditableQty value={med.qty_mc || 0} onSave={(v: number) => onUpdateMed(med, { qty_mc: v })} />
          </td>
        )}

        <td className={`px-2 py-1 w-10 ${floorFilter === 'pt' ? 'bg-teal-50/60 font-bold' : ''}`}>
          <EditableQty value={med.qty_pt || 0} onSave={(v: number) => onUpdateMed(med, { qty_pt: v })} />
        </td>
        <td className={`px-2 py-1 w-10 ${floorFilter === '1' ? 'bg-teal-50/60 font-bold' : ''}`}>
          <EditableQty value={med.qty_1 || 0} onSave={(v: number) => onUpdateMed(med, { qty_1: v })} />
        </td>
        <td className={`px-2 py-1 w-10 ${floorFilter === '2' ? 'bg-teal-50/60 font-bold' : ''}`}>
          <EditableQty value={med.qty_2 || 0} onSave={(v: number) => onUpdateMed(med, { qty_2: v })} />
        </td>
        <td className={`px-2 py-1 w-10 ${floorFilter === '3' ? 'bg-teal-50/60 font-bold' : ''}`}>
          <EditableQty value={med.qty_3 || 0} onSave={(v: number) => onUpdateMed(med, { qty_3: v })} />
        </td>
        <td className={`px-2 py-1 w-10 ${floorFilter === 'pl' ? 'bg-teal-50/60 font-bold' : ''}`}>
          <EditableQty value={med.qty_pl || 0} onSave={(v: number) => onUpdateMed(med, { qty_pl: v })} />
        </td>
        <td className="px-2 py-1 text-center w-12 font-bold tabular-nums">
          <span className={`px-1.5 py-0.5 rounded ${isLow ? 'bg-amber-200 text-amber-900 font-extrabold' : 'text-slate-700'}`}>
            {total}
          </span>
        </td>
        <td className="no-print px-2 py-1 text-center w-[110px] text-[10px] text-slate-600 whitespace-nowrap">
          <div className="flex flex-col items-center justify-center gap-0.5">
            <span>{formatDateTime(med.updated_at)}</span>
            {change && (
              <span
                className={`inline-flex items-center gap-0.5 px-1 py-0.2 rounded font-extrabold text-[9px] ${
                  change.type === 'carico'
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-rose-100 text-rose-800'
                }`}
              >
                {change.type === 'carico' ? (
                  <>
                    <ArrowUpRight className="h-3 w-3" /> +{change.diff}
                  </>
                ) : (
                  <>
                    <ArrowDownRight className="h-3 w-3" /> {change.diff}
                  </>
                )}
              </span>
            )}
          </div>
        </td>
        <td className="no-print px-2 py-1 text-center w-20 whitespace-nowrap">
          <div className="flex items-center justify-center gap-1">
            {category === 'presidio' && sectionOptions && (
              <>
                <button
                  onClick={() => onToggleSectionEdit(isSectionEditOpen ? null : med.id)}
                  className="p-1 rounded text-slate-400 hover:text-teal-600 hover:bg-slate-200 transition-colors"
                  title="Cambia categoria"
                >
                  <FolderInput className="h-3.5 w-3.5" />
                </button>
                {isSectionEditOpen && (
                  <div className="absolute right-4 z-50 flex items-center gap-1 bg-white p-2 rounded border border-slate-300 shadow-lg">
                    <select
                      value={med.section || 'ALTRI PRESIDI'}
                      onChange={(e) => onSelectSection(med, e.target.value)}
                      className="text-xs border border-slate-300 rounded px-1 py-1 max-w-[220px]"
                    >
                      {sectionOptions.map((opt) => (
                        <option key={opt.key} value={opt.key}>{opt.label}</option>
                      ))}
                    </select>
                    <button
                      onClick={() => onToggleSectionEdit(null)}
                      className="bg-slate-200 text-slate-700 px-1.5 py-0.5 rounded text-[10px]"
                    >
                      Annulla
                    </button>
                  </div>
                )}
              </>
            )}
            {!med.isProntuarioVirtual && (
              <>
                <button
                  onClick={() => onOpenTransfer(med)}
                  className="p-1 rounded text-slate-400 hover:text-teal-600 hover:bg-slate-200 transition-colors"
                  title="Trasferisci tra piani"
                >
                  <ArrowRightLeft className="h-3.5 w-3.5" />
                </button>
                {category === 'farmaco' && (
                  <button
                    onClick={() => onOpenMoveNonInUso(med)}
                    className="p-1 rounded text-slate-400 hover:text-amber-600 hover:bg-slate-200 transition-colors"
                    title="Sposta in Farmaci non in uso"
                  >
                    <FolderInput className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  onClick={() => onToggleHidden(med)}
                  className={`p-1 rounded transition-colors ${
                    med.hidden ? 'text-teal-700 bg-teal-50 hover:bg-teal-100 font-bold' : 'text-slate-400 hover:bg-slate-200'
                  }`}
                  title={med.hidden ? 'Riattiva' : 'Nascondi'}
                >
                  {med.hidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                </button>
              </>
            )}
            {isConfirming ? (
              <div className="absolute right-4 z-50 flex items-center gap-1 bg-red-50 p-1 rounded border border-red-200 shadow-lg">
                <span className="text-[10px] text-red-700 font-bold">Eliminare?</span>
                <button
                  onClick={() => onConfirmDelete(med)}
                  className="bg-red-600 text-white px-1.5 py-0.5 rounded text-[10px] font-bold"
                >
                  Sì
                </button>
                <button
                  onClick={onCancelDelete}
                  className="bg-slate-200 text-slate-700 px-1.5 py-0.5 rounded text-[10px]"
                >
                  No
                </button>
              </div>
            ) : (
              <button
                onClick={() => onRequestDelete(med.id)}
                className="p-1 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors"
                title="Elimina"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </td>
      </tr>
    </React.Fragment>
  );
});

export default function InventoryTab({
  title,
  medications,
  category,
    onAdd,
  onDelete,
  onUpdate,
  onOpenOrdini,
}: Props) {
  const [showForm, setShowForm] = useState(false);
  const [ai, setAi] = useState('');
  const [dos, setDos] = useState('');
  const [type, setType] = useState<any>(
    category === 'presidio' ? 'Presidio' : 'Compresse'
  );
  const [cn, setCn] = useState('');
  const [packStr, setPackStr] = useState('1');
    const [addField, setAddField] = useState<string>(category === 'presidio' ? 'qty_mc' : 'qty_pt');
  const [addQtyStr, setAddQtyStr] = useState('0');
  const [saving, setSaving] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [showHidden, setShowHidden] = useState(false);
  const [showLowOnly, setShowLowOnly] = useState(false);
  const [showAltreOnly, setShowAltreOnly] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [floorFilter, setFloorFilter] = useState<string>('all');
  const [includeCommercialName, setIncludeCommercialName] = useState(true);
  const [includeType, setIncludeType] = useState(true);
  const [showNonInUso, setShowNonInUso] = useState(false);
  const [showScadenzeTab, setShowScadenzeTab] = useState(false);
  const [lottiList, setLottiList] = useState<LottoScadenza[]>([]);
  const [activePopoverLottoId, setActivePopoverLottoId] = useState<string | null>(null);
  const [scadenzeConfermateHash, setScadenzeConfermateHash] = useState<string>(() => {
    try {
      return localStorage.getItem('rsa_scadenze_confermate_hash') || '';
    } catch {
      return '';
    }
  });
  const [moveNonInUso, setMoveNonInUso] = useState<any | null>(null);
    const [moveError, setMoveError] = useState('');
  const [moveFrom, setMoveFrom] = useState('qty_pt');
  const [moveQty, setMoveQty] = useState('1');
  const [moveScad, setMoveScad] = useState('');

  const [totSortOrder, setTotSortOrder] = useState<'none' | 'asc' | 'desc'>('none');

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [lastChanges, setLastChanges] = useState<{ [key: string]: { diff: number; type: 'carico' | 'scarico' } }>({});

// --- STATO AVVISI DISTRIBUZIONE PIANI (PT, 1, 2, 3 - Magazzino PL) ---
  const [avvisoChiuso, setAvvisoChiuso] = useState<boolean>(() => getStatoConfermaDistribuzione());
  const [avvisiCritici, setAvvisiCritici] = useState<any[]>([]);
  const [showDettaglioModal, setShowDettaglioModal] = useState<boolean>(false);

// --- STATO AVVISI FARMACI "NON IN USO" (0 ospiti attivi) ---
  const [nonInUsoAvvisi, setNonInUsoAvvisi] = useState<any[]>([]);
  const [idsNonInUsoConfermati, setIdsNonInUsoConfermati] = useState<string[]>(() => getIdsConfermatiNonInUso());
  const [showNonInUsoModal, setShowNonInUsoModal] = useState<boolean>(false);

  // --- COLLEGAMENTO GIACENZA ARMADIO -> ORDINI ---
  const [ordiniDaGiacenza, setOrdiniDaGiacenza] = useState<{
    byId: Record<string, any>;
    list: any[];
    totalToOrder: number;
    urgentCount: number;
    matchedCount: number;
  }>({ byId: {}, list: [], totalToOrder: 0, urgentCount: 0, matchedCount: 0 });
  const [showDaOrdinareModal, setShowDaOrdinareModal] = useState<boolean>(false);
const [sendingOrders, setSendingOrders] = useState<boolean>(false);
  const [orderActionMsg, setOrderActionMsg] = useState<string | null>(null);

  // --- STATO INTEGRAZIONE PRONTUARIO UNICO (SOLA LETTURA DA APP 3) ---
  const [prontuarioVersion, setProntuarioVersion] = useState(0);
  const [prontuarioQuery, setProntuarioQuery] = useState('');
  const [prontuarioKeyForm, setProntuarioKeyForm] = useState('');
  const [showAllineaModal, setShowAllineaModal] = useState(false);
  const [allineaSoloAnomalie, setAllineaSoloAnomalie] = useState(true);
  const [allineaDrafts, setAllineaDrafts] = useState<
    Record<
      string,
      {
        active_ingredient: string;
        dosage: string;
        item_type: string;
        commercial_name: string;
        pack_size: string;
        prontuario_key: string;
      }
    >
  >({});
  const [allineaSavingId, setAllineaSavingId] = useState<string | null>(null);
  const [allineaFeedback, setAllineaFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (category !== 'farmaco') return;
    return subscribeProntuario(() => {
      setProntuarioVersion((v) => v + 1);
    });
  }, [category]);

  const prontuarioSnapshot = useMemo(
    () => getProntuarioSnapshot(),
    [prontuarioVersion]
  );

  const risultatiProntuarioForm = useMemo(() => {
    if (category !== 'farmaco' || !showForm) return [];
    const q = prontuarioQuery.trim();
    if (q.length < 3) return [];
    return cercaVociProntuario(q, 10);
  }, [category, showForm, prontuarioQuery, prontuarioVersion]);

  const applicaVoceProntuarioForm = (
    scheda: { schedaId: string; principioAttivo: string },
    form?: FormulazioneProntuarioRsa
  ) => {
    setAi(scheda.principioAttivo);
    setProntuarioKeyForm(scheda.schedaId);
    if (form) {
      if (form.dosaggio) setDos(form.dosaggio);
      if (form.nomeCommerciale) setCn(form.nomeCommerciale);
      if (form.tipo) {
        const matchTipo = ITEM_TYPES.find(
          (t: string) => t.toLowerCase() === form.tipo.trim().toLowerCase()
        );
        if (matchTipo) setType(matchTipo);
      }
      if (typeof form.packSize === 'number' && form.packSize > 0) {
        setPackStr(String(Math.round(form.packSize)));
      } else {
        setPackStr('1');
      }
    }
    setProntuarioQuery('');
  };

const countAnomalieAllinea = useMemo(() => {
    if (category !== 'farmaco') return 0;
    let count = 0;

    for (const med of medications) {
      if (!med || med.category !== 'farmaco' || med.hidden) continue;
      const aiRaw = String(med.active_ingredient ?? '');
      const dosRaw = String(med.dosage ?? '');
      const cnRaw = String(med.commercial_name ?? '');
      const dosClean = pulisciSegnapostoInv(dosRaw);

      const dosaggioTronco = Boolean(
        dosClean && REGEX_DOSAGGIO_TRONCO_INV.test(dosClean)
      );
      const dosaggioMancante = !dosClean;
      const spaziAnomali =
        /[\t\r\n]|\s{2,}/.test(aiRaw) ||
        /[\t\r\n]|\s{2,}/.test(dosRaw) ||
        /[\t\r\n]|\s{2,}/.test(cnRaw);

      if (dosaggioTronco || dosaggioMancante || spaziAnomali) {
        count += 1;
        continue;
      }

      if (Number(med.pack_size || 0) <= 1 && dosClean) {
        const aiClean = pulisciSegnapostoInv(aiRaw);
        const cnClean = pulisciSegnapostoInv(cnRaw);
        const formMatch = trovaFormulazioneProntuario({
          prontuarioKey: med.prontuario_key,
          principioAttivo: aiClean,
          nomeCommerciale: cnClean,
          dosaggio: dosClean,
          itemType: med.item_type || '',
        });
        if (formMatch?.packSize && formMatch.packSize > 1) {
          count += 1;
        }
      }
    }

    return count;
  }, [category, medications, prontuarioSnapshot.schede]);

  const vociAllineaProntuario = useMemo(() => {
    if (category !== 'farmaco' || !showAllineaModal) return [];
    const schede = prontuarioSnapshot.schede;
    const out: any[] = [];

    for (const med of medications) {
      if (!med || med.category !== 'farmaco' || med.hidden) continue;
      const aiRaw = String(med.active_ingredient ?? '');
      const dosRaw = String(med.dosage ?? '');
      const cnRaw = String(med.commercial_name ?? '');
      const aiClean = pulisciSegnapostoInv(aiRaw);
      const dosClean = pulisciSegnapostoInv(dosRaw);
      const cnClean = pulisciSegnapostoInv(cnRaw);

      const dosaggioTronco = Boolean(
        dosClean && REGEX_DOSAGGIO_TRONCO_INV.test(dosClean)
      );
      const dosaggioMancante = !dosClean;
      const spaziAnomali =
        /[\t\r\n]|\s{2,}/.test(aiRaw) ||
        /[\t\r\n]|\s{2,}/.test(dosRaw) ||
        /[\t\r\n]|\s{2,}/.test(cnRaw);

      const scheda = trovaSchedaProntuarioPerMed(med, schede);
      const formMatch =
        dosClean && !dosaggioTronco
          ? trovaFormulazioneProntuario({
              prontuarioKey: med.prontuario_key,
              principioAttivo: aiClean,
              nomeCommerciale: cnClean,
              dosaggio: dosClean,
              itemType: med.item_type || '',
            })
          : null;

      const chiaveMancante = Boolean(scheda && med.prontuario_key !== scheda.id);
      const packDaAllineare = Boolean(
        formMatch?.packSize &&
          formMatch.packSize > 1 &&
          Number(med.pack_size || 0) <= 1
      );
      const nomeDaAllineare = Boolean(
        scheda &&
          compattaChiaveProntuario(aiClean) !==
            compattaChiaveProntuario(scheda.principioAttivo)
      );

      const eAnomalia =
        dosaggioTronco || dosaggioMancante || spaziAnomali || packDaAllineare;
      const haProposta = eAnomalia || chiaveMancante || nomeDaAllineare;
      if (!haProposta) continue;

      const priorita = dosaggioTronco
        ? 0
        : dosaggioMancante
        ? 1
        : spaziAnomali
        ? 2
        : packDaAllineare
        ? 3
        : 4;

      out.push({
        med,
        aiClean,
        dosClean,
        cnClean,
        dosaggioTronco,
        dosaggioMancante,
        spaziAnomali,
        packDaAllineare,
        chiaveMancante,
        nomeDaAllineare,
        eAnomalia,
        scheda,
        formMatch,
        priorita,
      });
    }

    out.sort((a, b) => {
      if (a.priorita !== b.priorita) return a.priorita - b.priorita;
      return String(a.med.active_ingredient || '').localeCompare(
        String(b.med.active_ingredient || ''),
        'it'
      );
    });
    return out;
  }, [category, showAllineaModal, medications, prontuarioSnapshot.schede]);

  const getAllineaDraft = (item: any) => {
    const id = String(item.med.id);
    if (allineaDrafts[id]) return allineaDrafts[id];
    const aiDefault =
      item.scheda?.principioAttivo || item.aiClean.replace(/\s+/g, ' ').trim();
    const dosDefault =
      item.formMatch?.formulazione?.dosaggio ||
      item.dosClean.replace(/\s+/g, ' ').trim();
    const tipoDefault =
      item.formMatch?.itemTypeCanonico || item.med.item_type || 'Compresse';
    const cnDefault =
      item.cnClean.replace(/\s+/g, ' ').trim() ||
      item.formMatch?.formulazione?.nomeCommerciale ||
      '';
    const packDefault =
      item.formMatch?.packSize && item.formMatch.packSize > 1
        ? String(Math.round(item.formMatch.packSize))
        : String(item.med.pack_size || 1);
    return {
      active_ingredient: aiDefault,
      dosage: dosDefault,
      item_type: tipoDefault,
      commercial_name: cnDefault,
      pack_size: packDefault,
      prontuario_key: item.scheda?.id || item.med.prontuario_key || '',
    };
  };

  const aggiornaAllineaDraft = (
    item: any,
    patch: Partial<{
      active_ingredient: string;
      dosage: string;
      item_type: string;
      commercial_name: string;
      pack_size: string;
      prontuario_key: string;
    }>
  ) => {
    const id = String(item.med.id);
    const base = getAllineaDraft(item);
    setAllineaDrafts((prev) => ({
      ...prev,
      [id]: { ...base, ...patch },
    }));
  };

  const applicaAllineamentoSingolo = async (item: any) => {
    const id = String(item.med.id);
    const draft = getAllineaDraft(item);
    const aiFinale = draft.active_ingredient.trim();
    const dosFinale = draft.dosage.trim();
    if (!aiFinale) {
      setAllineaFeedback('Principio attivo obbligatorio.');
      return;
    }
    if (dosFinale && REGEX_DOSAGGIO_TRONCO_INV.test(dosFinale)) {
      setAllineaFeedback(
        `"${aiFinale}": il dosaggio "${dosFinale}" è ancora tronco. Completalo prima di salvare.`
      );
      return;
    }
    const packNum = parseInt(draft.pack_size, 10);
    const finalPack = isNaN(packNum) || packNum < 1 ? 1 : packNum;

    try {
      setAllineaSavingId(id);
      setAllineaFeedback(null);
      await onUpdate(id, {
        active_ingredient: aiFinale,
        dosage: dosFinale || '—',
        item_type: draft.item_type || item.med.item_type || 'Compresse',
        commercial_name: draft.commercial_name.trim() || '—',
        pack_size: finalPack,
        ...(draft.prontuario_key
          ? { prontuario_key: draft.prontuario_key }
          : {}),
        updated_at: new Date().toISOString(),
      });
      setAllineaDrafts((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setAllineaFeedback(`Allineato "${aiFinale}" (${dosFinale || '—'}) senza modificare giacenze né lotti.`);
    } catch (err) {
      console.error('Errore allineamento Prontuario:', err);
      setAllineaFeedback('Salvataggio non riuscito. Riprova.');
    } finally {
      setAllineaSavingId(null);
    }
  };

useEffect(() => {
    if (category !== 'farmaco') return;
    let isMounted = true;

    async function checkDistribuzione() {
      try {
        const res = await caricaStatoTerapieConCache();
        if (!res || !res.success || !res.data) return;

        const resDistribuzione = calcolaDistribuzionePianiCompleta(medications, res.data);
        const tuttiGliAvvisi = [...resDistribuzione.avvisiQuindicinali, ...resDistribuzione.avvisiMensili];
        const daSpostare = calcolaFarmaciNonInUso(medications, res.data);
        const resOrdini = calcolaOrdiniDaGiacenza(medications, res.data);

        if (isMounted) {
          setAvvisiCritici(tuttiGliAvvisi);
          setNonInUsoAvvisi(daSpostare);
          setOrdiniDaGiacenza(resOrdini);
          setIdsNonInUsoConfermati(getIdsConfermatiNonInUso());
          // Rilegge lo stato di conferma (se siamo in un nuovo ciclo quindicinale/mensile si riattiva)
          setAvvisoChiuso(getStatoConfermaDistribuzione());
        }
      } catch (err) {
        console.error('Controllo distribuzione piani non riuscito:', err);
      }
    }

    checkDistribuzione();
    return () => { isMounted = false; };
  }, [category, medications, prontuarioVersion]);

  const loadLotti = async () => {
    if (category !== 'farmaco') return;
    try {
      const data = await fetchTuttiLotti();
      setLottiList(data);
    } catch (err) {
      console.warn('[InventoryTab] Errore caricamento lotti:', err);
    }
  };

  const lottiSyncKey = useMemo(() => {
    if (category !== 'farmaco') return '';
    return medications
      .filter((m) => m && m.category === 'farmaco')
      .map(
        (m) =>
          `${m.id}:${m.qty_pt || 0},${m.qty_1 || 0},${m.qty_2 || 0},${m.qty_3 || 0},${m.qty_pl || 0}`
      )
      .join('|');
  }, [category, medications]);

  useEffect(() => {
    if (category === 'farmaco') {
      loadLotti();
    }
  }, [category, lottiSyncKey]);

  const lottiByMedId = useMemo(() => {
    const map = new Map<string, LottoScadenza[]>();
    for (const item of lottiList) {
      const arr = map.get(item.medication_id) || [];
      arr.push(item);
      map.set(item.medication_id, arr);
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => a.scadenza_iso.localeCompare(b.scadenza_iso));
    }
    return map;
  }, [lottiList]);

  const criticiLotti = useMemo(() => {
    return lottiList.filter((item) => giorniAllaScadenza(item.scadenza_iso) <= 30);
  }, [lottiList]);

  const criticiHash = useMemo(() => {
    if (criticiLotti.length === 0) return '';
    return criticiLotti.map((l) => `${l.id}_${l.scadenza_iso}`).sort().join('|');
  }, [criticiLotti]);

  const mostraBannerScadenze = useMemo(() => {
    return criticiLotti.length > 0 && criticiHash !== scadenzeConfermateHash;
  }, [criticiLotti, criticiHash, scadenzeConfermateHash]);

  const handleConfermaScadenze = () => {
    try {
      localStorage.setItem('rsa_scadenze_confermate_hash', criticiHash);
    } catch {}
    setScadenzeConfermateHash(criticiHash);
  };

  const handleConfermaPresaVisione = () => {
    salvaConfermaDistribuzione();
    setAvvisoChiuso(true);
    setShowDettaglioModal(false);
  };

  const nonInUsoDaMostrare = useMemo(
    () => nonInUsoAvvisi.filter((item) => !idsNonInUsoConfermati.includes(item.id)),
    [nonInUsoAvvisi, idsNonInUsoConfermati]
  );

  const handleConfermaNonInUso = () => {
    const tuttiIds = nonInUsoAvvisi.map((item) => item.id);
    salvaConfermaNonInUso(tuttiIds);
    setIdsNonInUsoConfermati(tuttiIds);
    setShowNonInUsoModal(false);
  };

  // Stati per la sicurezza PIN
  const [isUnlocked, setIsUnlockedState] = useState<boolean>(() => {
    try { return sessionStorage.getItem('rsa_unlocked') === '1'; } catch { return false; }
  });
  const setIsUnlocked = (v: boolean) => {
    setIsUnlockedState(v);
    try {
      if (v) sessionStorage.setItem('rsa_unlocked', '1');
      else sessionStorage.removeItem('rsa_unlocked');
    } catch {}
  };
  const [showPinModal, setShowPinModal] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);

  const verifyPin = (e: React.FormEvent) => {
    e.preventDefault();
    if (pinInput === ADMIN_PIN) {
      setIsUnlocked(true);
      setShowPinModal(false);
      setPinInput('');
      setPinError(false);
    } else {
      setPinError(true);
    }
  };

  const handleProtectedAction = (action: () => void) => {
    if (!isUnlocked) {
      setShowPinModal(true);
      return;
    }
    action();
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'SELECT') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
  const [sezioniDb, setSezioniDb] = useState<Record<string, { nome: string; ordine: number | null; custom: boolean }>>({});
  const [renameKey, setRenameKey] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState('');
  const [newSectionOpen, setNewSectionOpen] = useState(false);
  const [newSectionName, setNewSectionName] = useState('');
  const [sectionError, setSectionError] = useState('');

  useEffect(() => {
    if (category !== 'presidio') return;
    (async () => {
      const { data, error } = await supabase.from('sezioni_presidi').select('*');
      if (error || !data) return;
      const map: Record<string, { nome: string; ordine: number | null; custom: boolean }> = {};
      data.forEach((r: any) => {
        map[r.chiave] = { nome: r.nome, ordine: r.ordine, custom: !!r.custom };
      });
      setSezioniDb(map);
    })();
  }, [category]);

  const displayName = (key: string) => sezioniDb[key]?.nome || key;

  const allSectionKeys = useMemo(
    () => [
      ...PRONTUARIO_CATEGORIZZATO.map((g) => g.section),
      ...Object.keys(sezioniDb)
        .filter((k) => sezioniDb[k].custom)
        .sort((a, b) => (sezioniDb[a].ordine ?? 0) - (sezioniDb[b].ordine ?? 0)),
      'ALTRI PRESIDI',
    ],
    [sezioniDb]
  );

  const sectionOptions = useMemo(
    () =>
      category === 'presidio'
        ? allSectionKeys.map((s) => ({ key: s, label: sezioniDb[s]?.nome || s }))
        : undefined,
    [category, allSectionKeys, sezioniDb]
  );

  const nameTaken = (nome: string, exceptKey?: string) =>
    Array.from(new Set([...allSectionKeys, ...Object.keys(sezioniDb)])).some(
      (k) => k !== exceptKey && displayName(k).trim().toLowerCase() === nome.trim().toLowerCase()
    );

  const saveRename = async () => {
    const key = renameKey;
    const nome = renameVal.trim();
    if (!key || !nome) {
      setRenameKey(null);
      return;
    }
    if (nameTaken(nome, key)) {
      setSectionError('Esiste già una categoria con questo nome.');
      return;
    }
    const prev = sezioniDb[key];
    const row = { chiave: key, nome, ordine: prev?.ordine ?? null, custom: prev?.custom ?? false };
    const { error } = await supabase.from('sezioni_presidi').upsert(row);
    if (error) {
      setSectionError('Errore nel salvataggio del nome: ' + error.message);
      return;
    }
    setSezioniDb((p) => ({ ...p, [key]: { nome, ordine: row.ordine, custom: row.custom } }));
    setSectionError('');
    setRenameKey(null);
  };

  const addSection = async () => {
    const nome = newSectionName.trim();
    if (!nome) return;
    if (nameTaken(nome)) {
      setSectionError('Esiste già una categoria con questo nome.');
      return;
    }
    const maxOrd = Math.max(0, ...Object.values(sezioniDb).map((s) => s.ordine ?? 0));
    const row = { chiave: `custom-${Date.now()}`, nome, ordine: maxOrd + 1, custom: true };
    const { error } = await supabase.from('sezioni_presidi').insert(row);
    if (error) {
      setSectionError('Errore nel salvataggio della categoria: ' + error.message);
      return;
    }
    setSezioniDb((p) => ({ ...p, [row.chiave]: { nome, ordine: row.ordine, custom: true } }));
    setNewSectionName('');
    setNewSectionOpen(false);
    setSectionError('');
  };
    const [eliminati, setEliminati] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (category !== 'presidio') return;
    (async () => {
      const { data, error } = await supabase.from('prontuario_eliminati').select('chiave');
      if (error || !data) return;
      setEliminati(new Set(data.map((r: any) => r.chiave)));
    })();
  }, [category]);

  const handleElimina = async (med: any) => {
    setDeleteError('');
    const key = (med.prontuario_key || med.active_ingredient).trim().toLowerCase();
    const daProntuario = category === 'presidio' && PRONTUARIO_NOMI.has(key);
    if (daProntuario) {
      const { error } = await supabase.from('prontuario_eliminati').upsert({ chiave: key });
      if (error) {
        setDeleteError('Errore: ' + error.message);
        return;
      }
      setEliminati((prev) => new Set(prev).add(key));
    }
    if (!med.isProntuarioVirtual) {
      if (category === 'farmaco') {
        try {
          await rimuoviLottiPerFarmaco(med.id);
        } catch (e) {
          console.warn('[InventoryTab] Cleanup lotti farmaco ignorato:', e);
        }
      }
      await onDelete(med.id);
      if (category === 'farmaco') {
        loadLotti();
      }
    }
  };
  const fullList = useMemo(() => {
    const dbItems = medications.filter((m) => m.category === category);
    
    if (category !== 'presidio') {
      const mapped = dbItems.map((m) => {
        let t = (m.item_type || 'Compresse').trim().toLowerCase();
        let sectionName = 'ALTRI FARMACI';
        
        if (t === 'compresse' || t === 'capsule') {
          sectionName = 'COMPRESSE / CAPSULE';
        } else if (t === 'bustine') {
          sectionName = 'BUSTINE';
        } else if (t === 'gocce') {
          sectionName = 'GOCCE';
        } else if (t === 'cerotti') {
          sectionName = 'CEROTTI';
        } else if (t === 'puff' || t === 'inalatore' || t === 'spray') {
          sectionName = 'PUFF / INALATORI';
        } else if (t === 'collirio') {
          sectionName = 'COLLIRIO';
        } else if (t === 'fiale' || t === 'flacone' || t === 'iniettabile') {
          sectionName = 'FIALE / FLACONE / INIETTABILI';
        } else if (t === 'sciroppo' || t === 'sciroppi') {
          sectionName = 'SCIROPPI';
        } else if (t === 'supposte') {
          sectionName = 'SUPPOSTE';
        } else if (t === 'crema' || t === 'pomata' || t === 'unguento' || t === 'spray cutanea') {
          sectionName = 'CREME / POMATE';
        } else {
          sectionName = (m.item_type || 'ALTRI').toUpperCase();
        }

        return {
          ...m,
          section: sectionName,
        };
      });

      return mapped.sort((a, b) => {
        const orderA = FARMACI_SECTION_ORDER[a.section] || 50;
        const orderB = FARMACI_SECTION_ORDER[b.section] || 50;
        if (orderA !== orderB) return orderA - orderB;
        if (a.section !== b.section) return a.section.localeCompare(b.section);
        return a.active_ingredient.localeCompare(b.active_ingredient);
      });
    }

    const dbMap = new Map<string, any>();
    dbItems.forEach((item) => {
            dbMap.set((item.prontuario_key || item.active_ingredient).trim().toLowerCase(), item);
    });

    const resultList: any[] = [];
    let pCounter = 0;

    PRONTUARIO_CATEGORIZZATO.forEach((catGroup) => {
      catGroup.items.forEach((pName) => {
        const key = pName.trim().toLowerCase();
        if (dbMap.has(key)) {
          const item = dbMap.get(key);
                    resultList.push({
            ...item,
            section: item.section || catGroup.section,
          });
          dbMap.delete(key);
                } else if (!eliminati.has(key)) {
          resultList.push({
            id: `prontuario-${pCounter++}`,
            active_ingredient: pName,
            dosage: '—',
            item_type: 'Presidio',
            commercial_name: '—',
            qty_mc: 0,
            qty_pt: 0,
            qty_1: 0,
            qty_2: 0,
            qty_3: 0,
            qty_pl: 0,
            category: 'presidio',
            pack_size: 1,
            section: catGroup.section,
            isProntuarioVirtual: true,
            updated_at: null,
          });
        }
      });
    });

    dbMap.forEach((item) => {
      resultList.push({
        ...item,
        section: item.section || "ALTRI PRESIDI",
      });
    });

            const customOrder = Object.keys(sezioniDb).filter((k) => sezioniDb[k].custom).sort((a, b) => (sezioniDb[a].ordine ?? 0) - (sezioniDb[b].ordine ?? 0));
    const sectionOrder = [...PRONTUARIO_CATEGORIZZATO.map((g) => g.section), ...customOrder, 'ALTRI PRESIDI'];
    const sectionIdx = (s: string) => {
      const i = sectionOrder.indexOf(s);
      return i === -1 ? sectionOrder.length : i;
    };
    return resultList
      .map((it, pos) => ({ it, pos }))
      .sort((a, b) => sectionIdx(a.it.section) - sectionIdx(b.it.section) || a.pos - b.pos)
      .map((x) => x.it);
    }, [medications, category, sezioniDb, eliminati]);

const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    let result = fullList.filter((m) => {
      const matchesSearch = !q || (
        m.active_ingredient.toLowerCase().includes(q) ||
        (m.dosage && m.dosage.toLowerCase().includes(q)) ||
        (m.commercial_name && m.commercial_name.toLowerCase().includes(q)) ||
        (m.item_type && m.item_type.toLowerCase().includes(q)) ||
        (m.section && m.section.toLowerCase().includes(q))
      );

      if (m.hidden) {
        if (!showHidden && !q) return false;
        if (q && !matchesSearch) return false;
      } else {
        if (!matchesSearch) return false;
      }

      if (showLowOnly) {
        const isLow = isBelowThreshold(m);
        const ordInfo = category === 'farmaco' ? ordiniDaGiacenza.byId[m.id] : undefined;
        const hasOrderNeed = category === 'farmaco'
          ? (ordInfo ? ordInfo.totalToOrder > 0 : getOrderDeficit(m).total > 0)
          : false;
        if (!isLow && !hasOrderNeed) return false;
      }
      if (showAltreOnly && !isAntibiotic(m) && !isTopico(m)) return false;

      if (floorFilter === 'mc' && (m.qty_mc || 0) <= 0) return false;
      if (floorFilter === 'pt' && (m.qty_pt || 0) <= 0) return false;
      if (floorFilter === '1' && (m.qty_1 || 0) <= 0) return false;
      if (floorFilter === '2' && (m.qty_2 || 0) <= 0) return false;
      if (floorFilter === '3' && (m.qty_3 || 0) <= 0) return false;
      if (floorFilter === 'pl' && (m.qty_pl || 0) <= 0) return false;

      return true;
    });

    if (totSortOrder !== 'none') {
      result = [...result].sort((a, b) => {
        const totalA = totalQty(a);
        const totalB = totalQty(b);
        if (totSortOrder === 'asc') {
          return totalA - totalB;
        } else {
          return totalB - totalA;
        }
      });
    }

    return result;
  }, [fullList, deferredSearch, showHidden, showLowOnly, showAltreOnly, floorFilter, totSortOrder, category, ordiniDaGiacenza]);

  const handleToggleTotSort = () => {
    setTotSortOrder((prev) => {
      if (prev === 'none') return 'asc';
      if (prev === 'asc') return 'desc';
      return 'none';
    });
  };

  const handleUpdateVirtualOrDb = async (med: any, updates: any) => {
    if (!isUnlocked) {
      setShowPinModal(true);
      return;
    }

    const nowIso = new Date().toISOString();
    const oldTot = totalQty(med);
    const newMedObj = { ...med, ...updates };
    const newTot = totalQty(newMedObj);
    const diff = newTot - oldTot;

    if (diff !== 0) {
      setLastChanges((prev) => ({
        ...prev,
        [med.id]: {
          diff,
          type: diff > 0 ? 'carico' : 'scarico',
        },
      }));
    }

        const finalUpdates: any = {
      ...updates,
      updated_at: nowIso,
    };

    // Se cambio il nome di una voce del prontuario, ricordo il nome originale
    // così la voce resta nella sua sezione e non nasce una copia.
    if (
      updates.active_ingredient !== undefined &&
      med.category === 'presidio' &&
      !med.prontuario_key &&
      med.section !== 'ALTRI PRESIDI'
    ) {
      finalUpdates.prontuario_key = med.active_ingredient;
    }

    if (med.isProntuarioVirtual) {
      await onAdd({
        active_ingredient: med.active_ingredient,
        dosage: med.dosage || '—',
        item_type: med.item_type || 'Presidio',
        commercial_name: med.commercial_name || '—',
        pack_size: 1,
        qty_mc: updates.qty_mc ?? med.qty_mc ?? 0,
        qty_pt: updates.qty_pt ?? med.qty_pt ?? 0,
        qty_1: updates.qty_1 ?? med.qty_1 ?? 0,
        qty_2: updates.qty_2 ?? med.qty_2 ?? 0,
        qty_3: updates.qty_3 ?? med.qty_3 ?? 0,
        qty_pl: updates.qty_pl ?? med.qty_pl ?? 0,
        category: 'presidio',
        ...finalUpdates,
      });
    } else {
      await onUpdate(med.id, finalUpdates);
    }
  };

  const allSelected = filtered.length > 0 && filtered.every((m) => selectedIds.includes(m.id));

  const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.checked) {
      setSelectedIds(filtered.map((m) => m.id));
    } else {
      setSelectedIds([]);
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  };

  const handleExportSelected = () => {
    const itemsToExport = fullList.filter((m) => selectedIds.includes(m.id));
    if (itemsToExport.length === 0) return;
    exportMedicationsExcel(itemsToExport, `${title}_Selezionati`, floorFilter, {
      includeCommercialName,
      includeType,
    });
  };

  const buildOrderUpdatePayload = (m: any) => {
    const info = category === 'farmaco' ? ordiniDaGiacenza.byId[m.id] : undefined;
    const def = getOrderDeficit(m);
    const addAcc = info ? info.orderAcc : def.orderAcc;
    const addNon = info ? info.orderNonAcc : def.orderNonAcc;
    const prevAcc = m.is_ordered ? (Number(m.ordered_acc) || 0) : 0;
    const prevNon = m.is_ordered ? (Number(m.ordered_non_acc) || 0) : 0;

    return {
      is_ordered: true,
      ordered_acc: prevAcc + addAcc,
      ordered_non_acc: prevNon + addNon,
      ...(info && info.hasTerapiaFissa
        ? { targ_acc: info.targAcc, targ_non_acc: info.targNonAcc }
        : {}),
      updated_at: new Date().toISOString(),
    };
  };

  const handleToggleRowOrder = (med: any) => {
    handleProtectedAction(async () => {
      setOrderActionMsg(null);
      if (med.is_ordered) {
        await handleUpdateVirtualOrDb(med, {
          is_ordered: false,
          ordered_acc: 0,
          ordered_non_acc: 0,
        });
        return;
      }

      const info = category === 'farmaco' ? ordiniDaGiacenza.byId[med.id] : undefined;
      if (info?.isNonInUso) {
        setOrderActionMsg(
          `"${med.active_ingredient}" risulta a 0 ospiti attivi: non deve partire in ordine. Spostalo in "Non in uso".`
        );
        return;
      }

      const payload = buildOrderUpdatePayload(med);
      await handleUpdateVirtualOrDb(med, payload);
      const qTot = (Number(payload.ordered_acc) || 0) + (Number(payload.ordered_non_acc) || 0);
      setOrderActionMsg(
        qTot > 0
          ? `"${med.active_ingredient}" segnato IN ORDINE (${qTot} sc).`
          : `"${med.active_ingredient}" segnato IN ORDINE.`
      );
    });
  };

  const handleSendAllOrdersFromArmadio = () => {
    handleProtectedAction(async () => {
      const daInviare = ordiniDaGiacenza.list.filter((e) => !e.med.isProntuarioVirtual);
      if (daInviare.length === 0) return;
      setSendingOrders(true);
      setOrderActionMsg(null);
      try {
        for (const entry of daInviare) {
          await onUpdate(entry.id, buildOrderUpdatePayload(entry.med));
        }
        setShowDaOrdinareModal(false);
        setOrderActionMsg(`${daInviare.length} farmaci segnati IN ORDINE in base alla giacenza reale.`);
      } catch (err) {
        console.error('Errore invio ordini da armadio:', err);
        setOrderActionMsg('Errore durante il salvataggio degli ordini. Riprova.');
      } finally {
        setSendingOrders(false);
      }
    });
  };

  const handleMarkSelectedOrdered = () => {
    handleProtectedAction(async () => {
      const toMark = fullList.filter(
        (m) => selectedIds.includes(m.id) && !m.isProntuarioVirtual && !m.is_ordered
      );
      if (toMark.length === 0) return;
      setOrderActionMsg(null);
      try {
        let skipped = 0;
        for (const m of toMark) {
          if (category === 'farmaco' && ordiniDaGiacenza.byId[m.id]?.isNonInUso) {
            skipped += 1;
            continue;
          }
          await onUpdate(m.id, buildOrderUpdatePayload(m));
        }
        setSelectedIds([]);
        if (skipped > 0) {
          setOrderActionMsg(`${skipped} voci a 0 ospiti attivi saltate (da spostare in "Non in uso").`);
        }
      } catch (err) {
        console.error('Errore segna in ordine:', err);
      }
    });
  };

  const handleExportAllFiltered = () => {
    if (filtered.length === 0) return;
    const suffix = floorFilter === 'all' ? 'Completo' : `Filtro_${floorFilter.toUpperCase()}`;
    exportMedicationsExcel(filtered, `${title}_${suffix}`, floorFilter, {
      includeCommercialName,
      includeType,
    });
    if (floorFilter === 'all') {
      try {
        localStorage.setItem('rsa_last_backup', String(Date.now()));
      } catch {}
      window.dispatchEvent(new Event('rsa-backup-done'));
    }
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ai.trim()) return;

    const parsedPack = parseInt(packStr, 10);
    const finalPack = isNaN(parsedPack) || parsedPack < 1 ? 1 : parsedPack;
    const addQty = Math.max(0, parseInt(addQtyStr, 10) || 0);
    try {
      setSaving(true);
      await onAdd({
        active_ingredient: ai.trim(),
        dosage: dos.trim(),
        item_type: type,
        commercial_name: cn.trim(),
        pack_size: finalPack,
        qty_mc: addField === 'qty_mc' ? addQty : 0,
        qty_pt: addField === 'qty_pt' ? addQty : 0,
        qty_1: addField === 'qty_1' ? addQty : 0,
        qty_2: addField === 'qty_2' ? addQty : 0,
        qty_3: addField === 'qty_3' ? addQty : 0,
        qty_pl: addField === 'qty_pl' ? addQty : 0,
        category,
        ...(category === 'farmaco' && prontuarioKeyForm
          ? { prontuario_key: prontuarioKeyForm }
          : {}),
        updated_at: new Date().toISOString(),
      });
      setAi('');
      setDos('');
      setCn('');
      setPackStr('1');
      setAddQtyStr('0');
      setProntuarioQuery('');
      setProntuarioKeyForm('');
      setShowForm(false);
    } catch (err) {
      console.error('Errore:', err);
    } finally {
      setSaving(false);
    }
  };
  const handleReceive = async (med: any, qty: number, field: string, completeOrder: boolean, remaining?: { acc: number; non: number }) => {
    const updates: any = { [field]: (med[field] || 0) + qty };
        if (completeOrder) {       updates.is_ordered = false;       updates.ordered_acc = 0;       updates.ordered_non_acc = 0;     }
    if (!completeOrder && remaining) {
      updates.ordered_acc = remaining.acc;
      updates.ordered_non_acc = remaining.non;
      if (remaining.acc + remaining.non === 0) updates.is_ordered = false;
    }
    await handleUpdateVirtualOrDb(med, updates);
  };
    // --- Trasferimento tra piani ---
    const [transferMed, setTransferMed] = useState<any | null>(null);
  const [sectionEditId, setSectionEditId] = useState<string | null>(null);
  const [trFrom, setTrFrom] = useState('qty_pt');
  const [trTo, setTrTo] = useState('qty_1');
  const [trQty, setTrQty] = useState('1');
  const [trError, setTrError] = useState('');

  const FLOORS = [
    ...(category === 'presidio' ? [{ key: 'qty_mc', label: 'Magazzino Centrale (MC)' }] : []),
    { key: 'qty_pt', label: 'Piano Terra (PT)' },
    { key: 'qty_1', label: 'Piano 1' },
    { key: 'qty_2', label: 'Piano 2' },
      { key: 'qty_3', label: 'Piano 3' },
    { key: 'qty_pl', label: 'Magazzino / Scorta Centrale (PL)' },
  ];

  const transferLive = transferMed
    ? (medications.find((m) => m.id === transferMed.id) || transferMed)
    : null;

  const openTransfer = (med: any) => {
    const firstWithStock = FLOORS.find((f) => (med[f.key] || 0) > 0);
    const from = firstWithStock ? firstWithStock.key : FLOORS[0].key;
    const to = FLOORS.find((f) => f.key !== from)!.key;
    setTrFrom(from);
    setTrTo(to);
    setTrQty('1');
    setTrError('');
    setTransferMed(med);
  };

  const handleTransfer = async () => {
    if (!transferLive) return;
    const n = parseInt(trQty, 10);
    const available = transferLive[trFrom] || 0;
    const fromLabel = FLOORS.find((f) => f.key === trFrom)?.label || '';

    if (trFrom === trTo) { setTrError('Scegli due posti diversi.'); return; }
    if (isNaN(n) || n < 1) { setTrError('Scrivi una quantità di almeno 1.'); return; }
    if (n > available) { setTrError(`Su ${fromLabel} ci sono solo ${available} scatole.`); return; }

    try {
      setSaving(true);
      if (category === 'farmaco' && trFrom === 'qty_pl') {
        const destPianoMap: Record<string, PianoOperativo> = {
          qty_pt: 'PT',
          qty_1: '1',
          qty_2: '2',
          qty_3: '3',
        };
        const destPiano = destPianoMap[trTo];
        if (destPiano) {
          try {
            await trasferisciLottiPLaPiano({
              medicationId: String(transferLive.id),
              destPiano,
              quantita: n,
              farmacoNome: transferLive.active_ingredient,
            });
          } catch (e) {
            console.warn('[InventoryTab] Errore trasferimento lotti PL->Piano:', e);
          }
        }
      }
      await onUpdate(transferLive.id, {
        [trFrom]: available - n,
        [trTo]: (transferLive[trTo] || 0) + n,
      });
      if (category === 'farmaco') {
        loadLotti();
      }
      setTransferMed(null);
    } catch (err) {
      console.error('Errore trasferimento:', err);
      setTrError('Non riuscito. Riprova.');
    } finally {
      setSaving(false);
    }
  };
const handleMoveToNonInUso = async () => {
    if (!moveNonInUso) return;
    const live = medications.find((m) => m.id === moveNonInUso.id) || moveNonInUso;
    const n = parseInt(moveQty, 10);
    const disponibili = live[moveFrom] || 0;
    const fromLabel = FLOORS.find((f) => f.key === moveFrom)?.label || '';

    if (isNaN(n) || n < 1) { setMoveError('Scrivi una quantità di almeno 1.'); return; }
    if (n > disponibili) { setMoveError(`Su ${fromLabel} ci sono solo ${disponibili} scatole.`); return; }

    const mScad = moveScad.trim().match(/^(\d{2})\/(\d{2})$/);
    const meseScad = mScad ? parseInt(mScad[1], 10) : 0;
    if (!mScad || meseScad < 1 || meseScad > 12) {
      setMoveError('Scrivi la scadenza come MM/AA, per esempio 03/27.');
      return;
    }
    const scadChiave = '20' + mScad[2] + '-' + mScad[1];

    try {
      setSaving(true);
      const nowIso = new Date().toISOString();
      const dos = live.dosage && live.dosage !== '—' ? live.dosage : null;
      const nome = live.commercial_name && live.commercial_name !== '—' ? live.commercial_name : null;

      const { data: esistenti, error: errCerca } = await supabase
        .from('farmaci_non_in_uso')
        .select('*')
        .eq('principio_attivo', live.active_ingredient);
      if (errCerca) {
        setMoveError('Trasferimento NON riuscito: ' + errCerca.message);
        return;
      }
      const uguale = (esistenti || []).find(
        (r: any) => (r.dosaggio || '') === (dos || '') && (r.tipo || '') === (live.item_type || '')
      );

      if (uguale) {
        const listaScad = Array.isArray(uguale.scadenze)
          ? uguale.scadenze.map((s: any) => ({ ...s }))
          : [];
        const giaScad = listaScad.find((s: any) => s.data === scadChiave);
        if (giaScad) giaScad.qta = (giaScad.qta || 0) + n;
        else listaScad.push({ data: scadChiave, qta: n });
        listaScad.sort((a: any, b: any) => String(a.data).localeCompare(String(b.data)));

        const { data: updData, error } = await supabase
          .from('farmaci_non_in_uso')
          .update({
            quantita: (uguale.quantita || 0) + n,
            scadenze: listaScad,
            updated_at: nowIso,
          })
          .eq('id', uguale.id)
          .select();
        if (error || !updData || updData.length === 0) {
          setMoveError('Trasferimento NON riuscito: ' + (error?.message || 'nessuna riga aggiornata.'));
          return;
        }
      } else {
        const { data: insData, error } = await supabase
          .from('farmaci_non_in_uso')
          .insert({
            principio_attivo: live.active_ingredient,
            dosaggio: dos,
            tipo: live.item_type || null,
            nome_commerciale: nome,
            quantita: n,
            scadenze: [{ data: scadChiave, qta: n }],
          })
          .select();
        if (error || !insData || insData.length === 0) {
          setMoveError('Trasferimento NON riuscito: ' + (error?.message || 'salvataggio bloccato.'));
          return;
        }
      }

      await onUpdate(live.id, { [moveFrom]: disponibili - n, updated_at: nowIso });
      if (category === 'farmaco') {
        loadLotti();
      }
      setMoveNonInUso(null);
      setMoveScad('');
      setMoveError('');
    } catch (err) {
      console.error('Errore spostamento non in uso:', err);
      setMoveError('Trasferimento non riuscito. Controlla le quantità prima di riprovare.');
    } finally {
      setSaving(false);
    }
  };

  const INITIAL_RENDER_LIMIT = 50;
  const CHUNK_RENDER_STEP = 70;
  const [renderLimit, setRenderLimit] = useState<number>(INITIAL_RENDER_LIMIT);
  const prevFilterSigRef = useRef<string>('');
  const renderLimitRef = useRef<number>(renderLimit);
  renderLimitRef.current = renderLimit;

  const filterSig = `${category}|${deferredSearch}|${floorFilter}|${showLowOnly}|${showAltreOnly}|${showHidden}|${totSortOrder}`;

  useEffect(() => {
    const filterChanged = prevFilterSigRef.current !== filterSig;
    prevFilterSigRef.current = filterSig;

    if (filtered.length <= INITIAL_RENDER_LIMIT) {
      setRenderLimit(filtered.length);
      return;
    }

    if (filterChanged) {
      setRenderLimit(INITIAL_RENDER_LIMIT);
    } else if (renderLimitRef.current >= filtered.length) {
      return;
    }

    let rafId = 0;
    let cancelled = false;
    const step = () => {
      if (cancelled) return;
      setRenderLimit((prev) => {
        const start = filterChanged ? prev : Math.max(prev, INITIAL_RENDER_LIMIT);
        if (start >= filtered.length) return filtered.length;
        const next = Math.min(filtered.length, start + CHUNK_RENDER_STEP);
        if (next < filtered.length && !cancelled) {
          rafId = window.requestAnimationFrame(step);
        }
        return next;
      });
    };
    rafId = window.requestAnimationFrame(step);
    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [filtered, filterSig]);

  useEffect(() => {
    const handleBeforePrint = () => {
      flushSync(() => {
        setRenderLimit(filtered.length);
      });
    };
    window.addEventListener('beforeprint', handleBeforePrint);
    return () => window.removeEventListener('beforeprint', handleBeforePrint);
  }, [filtered.length]);

  const visibleRows = useMemo(
    () => filtered.slice(0, renderLimit),
    [filtered, renderLimit]
  );

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const handlersRef = useRef<any>(null);
  handlersRef.current = {
    handleUpdateVirtualOrDb,
    toggleSelectOne,
    handleToggleRowOrder,
    openTransfer,
    handleProtectedAction,
    handleElimina,
    saveRename,
    FLOORS,
  };

  const onRowToggleSelect = useCallback((id: string) => {
    handlersRef.current.toggleSelectOne(id);
  }, []);
  const onRowUpdateMed = useCallback((med: any, updates: any) => {
    handlersRef.current.handleUpdateVirtualOrDb(med, updates);
  }, []);
  const onRowToggleOrder = useCallback((med: any) => {
    handlersRef.current.handleToggleRowOrder(med);
  }, []);
  const onRowOpenTransfer = useCallback((med: any) => {
    handlersRef.current.openTransfer(med);
  }, []);
  const onRowOpenMoveNonInUso = useCallback((med: any) => {
    handlersRef.current.handleProtectedAction(() => {
      setMoveError('');
      const floors = handlersRef.current.FLOORS;
      const primoConScorte = floors.find((f: any) => (med[f.key] || 0) > 0);
      setMoveFrom(primoConScorte ? primoConScorte.key : 'qty_pt');
      setMoveQty('1');
      setMoveScad('');
      setMoveNonInUso(med);
    });
  }, []);
  const onRowToggleHidden = useCallback((med: any) => {
    handlersRef.current.handleProtectedAction(() =>
      handlersRef.current.handleUpdateVirtualOrDb(med, { hidden: !med.hidden })
    );
  }, []);
  const onRowRequestDelete = useCallback((id: string) => {
    handlersRef.current.handleProtectedAction(() => setDeleteId(id));
  }, []);
  const onRowConfirmDelete = useCallback((med: any) => {
    handlersRef.current.handleProtectedAction(() => {
      handlersRef.current.handleElimina(med);
      setDeleteId(null);
    });
  }, []);
  const onRowCancelDelete = useCallback(() => {
    setDeleteId(null);
  }, []);
  const onRowTogglePopoverLotto = useCallback((id: string | null) => {
    setActivePopoverLottoId(id);
  }, []);
  const onRowOpenScadenzeTab = useCallback(() => {
    setShowScadenzeTab(true);
  }, []);
  const onRowToggleSectionEdit = useCallback((id: string | null) => {
    setSectionEditId(id);
  }, []);
  const onRowSelectSection = useCallback((med: any, newSection: string) => {
    setSectionEditId(null);
    handlersRef.current.handleProtectedAction(() =>
      handlersRef.current.handleUpdateVirtualOrDb(med, { section: newSection })
    );
  }, []);
  const onRowStartRenameSection = useCallback((sectionKey: string, currentLabel: string) => {
    handlersRef.current.handleProtectedAction(() => {
      setRenameKey(sectionKey);
      setRenameVal(currentLabel);
      setSectionError('');
    });
  }, []);
  const onRowRenameValChange = useCallback((val: string) => {
    setRenameVal(val);
  }, []);
  const onRowSaveRename = useCallback(() => {
    handlersRef.current.saveRename();
  }, []);
  const onRowCancelRename = useCallback(() => {
    setRenameKey(null);
  }, []);

  const nameCol = category === 'farmaco' ? 'Principio Attivo' : 'Nome Presidio';

  if (showScadenzeTab && category === 'farmaco') {
    return (
      <ScadenzeTab
        onBack={() => setShowScadenzeTab(false)}
        medications={medications}
        isUnlocked={isUnlocked}
        onChanged={loadLotti}
      />
    );
  }

  if (showNonInUso && category === 'farmaco') {
        return (
      <NonInUsoTab
        medications={medications}
        onAdd={onAdd}
        onUpdate={onUpdate}
        onBack={() => setShowNonInUso(false)}
      />
    );
  }

  return (
    <div className="space-y-4">
      <style>{`
        @media print {
          body * {
            visibility: hidden;
          }
          .printable-inventory-section, .printable-inventory-section * {
            visibility: visible;
          }
          .printable-inventory-section {
            position: absolute;
            left: 0;
            top: 0;
            width: 100%;
          }
          .no-print {
            display: none !important;
          }
        }
      `}</style>

     <div className="no-print sticky top-[105px] z-25 -mx-4 sm:-mx-6 px-4 sm:px-6 py-3 bg-slate-50/95 backdrop-blur-md border-b border-slate-200">
  <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-3 sm:gap-y-2">
    <div className="relative flex-1 sm:min-w-[260px]">
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
      <input
        ref={searchInputRef}
        type="text"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="input pl-9 pr-8 w-full text-xs"
        placeholder="Cerca per nome, dosaggio, tipo... (Premi / per cercare)"
      />
      {search && (
        <button
          type="button"
          onClick={() => setSearch('')}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-600 rounded-full hover:bg-slate-100"
          title="Pulisci ricerca"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>

          <div className="flex items-center gap-1.5 bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 shadow-sm">
            <Filter className="h-4 w-4 text-slate-500" />
            <select
              value={floorFilter}
              onChange={(e) => setFloorFilter(e.target.value)}
              className="text-xs font-medium text-slate-700 bg-transparent outline-none cursor-pointer"
            >
              <option value="all">Tutte le aree</option>
              {category === 'presidio' && <option value="mc">Magazzino Centrale (MC)</option>}
              <option value="pt">Solo Piano Terra (PT)</option>
              <option value="1">Solo Piano 1</option>
              <option value="2">Solo Piano 2</option>
              <option value="3">Solo Piano 3</option>
              <option value="pl">Solo Magazzino Centrale (PL)</option>
            </select>
          </div>
          <div className="hidden sm:block sm:basis-full h-0" />
          <button
            onClick={() => setScannerOpen(true)}
            className="btn-secondary whitespace-nowrap"
          >
            <Camera className="h-4 w-4" />
            <span className="hidden sm:inline">Scanner</span>
          </button>
              <button
            onClick={() => setReceiveOpen(true)}
            className="btn-secondary whitespace-nowrap"
          >
            <CheckCircle2 className="h-4 w-4" />
            <span className="hidden sm:inline">Carico ordine</span>
          </button>
                    {category === 'presidio' ? (
            <button
              onClick={() => onOpenOrdini && onOpenOrdini()}
              className="btn-secondary whitespace-nowrap"
            >
              <ShoppingCart className="h-4 w-4" />
              <span className="hidden sm:inline">Ordini presidi</span>
            </button>
          ) : (
            <button
              onClick={() => setShowLowOnly((v) => !v)}
              className={`btn-secondary whitespace-nowrap ${
                showLowOnly ? 'bg-amber-50 border-amber-400 text-amber-700' : ''
              }`}
            >
              <AlertTriangle className="h-4 w-4" />
              <span className="hidden sm:inline">Sotto Soglia</span>
            </button>
          )}
{category === 'farmaco' && (
          <button
            onClick={() => setShowAltreOnly((v) => !v)}
            className={`btn-secondary whitespace-nowrap ${
              showAltreOnly ? 'bg-sky-50 border-sky-300 text-sky-700' : ''
            }`}
            aria-pressed={showAltreOnly}
          >
            <Pill className="h-4 w-4" />
            <span className="hidden sm:inline">Antib. / Creme / Med.</span>
          </button>
          )}
          <button
            onClick={() => setShowHidden((v) => !v)}
            className={`btn-secondary whitespace-nowrap ${
              showHidden ? 'bg-teal-50 border-teal-300 text-teal-700' : ''
            }`}
          >
            {showHidden ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
            <span className="hidden sm:inline">
              {showHidden ? 'Nascosti visibili' : 'Mostra nascosti'}
            </span>
          </button>
          <button
            onClick={() => {
              if (renderLimit < filtered.length) {
                flushSync(() => setRenderLimit(filtered.length));
              }
              window.print();
            }}
            className="btn-secondary whitespace-nowrap"
            title="Stampa la vista attuale o il controllo scorte"
          >
            <Printer className="h-4 w-4" />
            <span className="hidden sm:inline">Stampa</span>
          </button>

                    {category === 'farmaco' && (
            <button
              onClick={() => setShowNonInUso(true)}
              className="btn-secondary whitespace-nowrap"
              title="Farmaci messi a parte (decessi, dimissioni, sospensioni)"
            >
              <EyeOff className="h-4 w-4" />
              <span className="hidden sm:inline">Farmaci non in uso</span>
            </button>
          )}

          {category === 'farmaco' && (
            <button
              type="button"
              onClick={() => setShowScadenzeTab(true)}
              className={`btn-secondary whitespace-nowrap ${
                criticiLotti.length > 0 ? 'bg-amber-50 border-amber-400 text-amber-800' : ''
              }`}
              title="Registro Lotti e Scadenze (FEFO)"
            >
              <Calendar className="h-4 w-4 text-amber-600" />
              <span className="hidden sm:inline">Scadenze & Lotti</span>
              {criticiLotti.length > 0 && (
                <span className="bg-amber-500 text-white text-[10px] px-1.5 py-0.2 rounded-full font-extrabold ml-1">
                  {criticiLotti.length}
                </span>
              )}
            </button>
          )}

          {/* Pulsante Sblocca / Blocca Modifiche con PIN */}
          {!isUnlocked ? (
            <button
              onClick={() => { setPinInput(''); setPinError(false); setShowPinModal(true); }}
              className="btn-secondary whitespace-nowrap bg-amber-50 border-amber-300 text-amber-800 hover:bg-amber-100"
              title="Clicca per inserire il PIN e abilitare le modifiche"
            >
              <Lock className="h-4 w-4 text-amber-600" />
              <span className="hidden sm:inline">Sblocca Modifiche</span>
            </button>
          ) : (
            <button
              onClick={() => setIsUnlocked(false)}
              className="btn-secondary whitespace-nowrap bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100"
              title="Modifiche sbloccate. Clicca per bloccare di nuovo"
            >
              <Unlock className="h-4 w-4 text-emerald-600" />
              <span className="hidden sm:inline">Modifiche Attive (Blocca)</span>
            </button>
          )}

          <button
            onClick={() => handleProtectedAction(() => setShowForm(true))}
            className="btn-primary whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            <span className="hidden sm:inline">Aggiungi</span>
          </button>
        </div>
      </div>

      <div className="no-print flex flex-wrap items-center justify-between gap-4 bg-slate-100 p-2.5 rounded-xl border border-slate-200 text-xs text-slate-700">
        <div className="flex flex-wrap items-center gap-4">
          <span className="font-semibold text-slate-800">Opzioni Stampa Excel:</span>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={includeCommercialName}
              onChange={(e) => setIncludeCommercialName(e.target.checked)}
              className="rounded border-slate-300 text-teal-600 focus:ring-teal-200"
            />
            Includi Nome Commerciale
          </label>
          {category === 'farmaco' && (
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={includeType}
                onChange={(e) => setIncludeType(e.target.checked)}
                className="rounded border-slate-300 text-teal-600 focus:ring-teal-200"
              />
              Includi Tipo
            </label>
          )}
        </div>
      </div>
      {category === 'presidio' && (
        <div className="no-print flex flex-wrap items-center gap-2 text-xs">
          {!newSectionOpen ? (
            <button
              onClick={() =>
                handleProtectedAction(() => {
                  setNewSectionOpen(true);
                  setSectionError('');
                })
              }
              className="btn-secondary whitespace-nowrap"
            >
              <Plus className="h-4 w-4" />
              Nuova categoria
            </button>
          ) : (
            <>
              <input
                value={newSectionName}
                onChange={(e) => setNewSectionName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') addSection();
                }}
                placeholder="Nome della nuova categoria"
                className="border border-slate-300 rounded px-2 py-1.5 text-xs w-64 max-w-full"
                autoFocus
              />
              <button onClick={addSection} className="btn-primary">Salva</button>
              <button
                onClick={() => {
                  setNewSectionOpen(false);
                  setNewSectionName('');
                  setSectionError('');
                }}
                className="btn-secondary"
              >
                Annulla
              </button>
            </>
          )}
          {sectionError && <span className="text-red-600 font-semibold">{sectionError}</span>}
        </div>
      )}
{deleteError && (
        <div className="no-print flex items-center justify-between gap-2 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 font-semibold">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{deleteError}</span>
          </div>
          <button
            type="button"
            onClick={() => setDeleteError('')}
            className="p-0.5 rounded hover:bg-red-100 text-red-700"
            title="Chiudi avviso"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* BANNER SCADENZE & LOTTI: VISIBILE SE CI SONO LOTTI SCADUTI O ENTRO 30 GG FINCHÉ NON SI CLICCA OK */}
      {category === 'farmaco' && mostraBannerScadenze && (
        <div className="no-print bg-amber-50 border-2 border-amber-400 rounded-2xl p-4 shadow-sm animate-in fade-in slide-in-from-top-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="p-2 bg-amber-100 text-amber-800 rounded-xl shrink-0 mt-0.5">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <h4 className="text-sm font-bold text-amber-950 flex items-center gap-2 flex-wrap">
                  <span>Avviso Lotti in Scadenza o Scaduti</span>
                  <span className="bg-amber-200 text-amber-900 text-xs px-2 py-0.5 rounded-full font-extrabold">
                    {criticiLotti.length} {criticiLotti.length === 1 ? 'lotto critico' : 'lotti critici'}
                  </span>
                </h4>
                <p className="text-xs text-amber-800 mt-0.5 leading-relaxed">
                  Sono presenti lotti scaduti o in scadenza imminente entro 30 giorni.
                  Verifica il registro FEFO per programmare lo smaltimento o il consumo tempestivo nei reparti.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
              <button
                type="button"
                onClick={() => setShowScadenzeTab(true)}
                className="btn-secondary text-xs bg-white hover:bg-slate-50 border-amber-300 text-amber-900 shadow-sm"
              >
                📋 Registro Scadenze ({criticiLotti.length})
              </button>
              <button
                type="button"
                onClick={handleConfermaScadenze}
                className="btn-primary text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-sm"
                title="Conferma presa visione (l'avviso non ricomparirà fino alla comparsa di nuovi lotti critici)"
              >
                ✓ Ho preso visione / OK
              </button>
            </div>
          </div>
        </div>
      )}

      {/* BANNER DISTRIBUZIONE PIANI: VISIBILE FINCHÉ NON SI CLICCA OK E SOLO SE CI SONO CRITICITÀ */}
      {category === 'farmaco' && !avvisoChiuso && avvisiCritici.length > 0 && (
        <div className="no-print bg-amber-50 border-2 border-amber-400 rounded-2xl p-4 shadow-sm animate-in fade-in slide-in-from-top-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="p-2 bg-amber-100 text-amber-800 rounded-xl shrink-0 mt-0.5">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <h4 className="text-sm font-bold text-amber-950 flex items-center gap-2">
                  <span>Controllo Distribuzione Farmaci tra i Piani</span>
                  <span className="bg-amber-200 text-amber-900 text-xs px-2 py-0.5 rounded-full font-extrabold">
                    {avvisiCritici.length} criticità
                  </span>
                </h4>
                <p className="text-xs text-amber-800 mt-0.5 leading-relaxed">
                  Ci sono farmaci con scorta insufficiente per il ciclo corrente sui piani di degenza (PT, 1, 2, 3).
                  Verifica le scorte disponibili nel magazzino PL prima di ordinare.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
              <button
                type="button"
                onClick={() => setShowDettaglioModal(true)}
                className="btn-secondary text-xs bg-white hover:bg-slate-50 border-amber-300 text-amber-900 shadow-sm"
              >
                📋 Dettaglio Piani ({avvisiCritici.length})
              </button>
              <button
                type="button"
                onClick={handleConfermaPresaVisione}
                className="btn-primary text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-sm"
                title="Conferma presa visione (l'avviso non ricomparirà fino alla prossima quindicina)"
              >
                ✓ Ho preso visione / OK
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODALE DETTAGLIO DISTRIBUZIONE PIANI */}
      {showDettaglioModal && (
        <div className="no-print fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-3xl w-full p-6 space-y-4 max-h-[85vh] flex flex-col animate-in fade-in zoom-in-95 border border-slate-200">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Piano di Distribuzione Farmaci per Reparto
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Piani Degenza: <span className="font-semibold text-slate-700">PT, 1, 2, 3</span> • Magazzino Centrale: <span className="font-semibold text-teal-700">PL</span>
                </p>
              </div>
              <button
                onClick={() => setShowDettaglioModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="overflow-auto flex-1 border border-slate-100 rounded-xl">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-slate-50 sticky top-0 border-b border-slate-200 font-semibold text-slate-700">
                  <tr>
                    <th className="px-3 py-2">Farmaco / Dosaggio</th>
                    <th className="px-3 py-2 text-center">Piano</th>
                    <th className="px-3 py-2 text-center">Scatole al Piano</th>
                    <th className="px-3 py-2 text-center">Autonomia</th>
                    <th className="px-3 py-2 text-center">Mancanti</th>
                    <th className="px-3 py-2 text-center bg-teal-50 text-teal-900">Scorta Magazzino PL</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {avvisiCritici.map((crit, idx) => (
                    <tr key={idx} className="hover:bg-slate-50 transition-colors">
                      <td className="px-3 py-2">
                        <div className="font-bold text-slate-900">{crit.farmaco}</div>
                        <div className="text-[11px] text-slate-500">{crit.dosaggio} {crit.tipo}</div>
                      </td>
                      <td className="px-3 py-2 text-center font-bold text-teal-800">
                        {crit.piano}
                      </td>
                      <td className="px-3 py-2 text-center font-semibold text-slate-700">
                        {crit.scatoleAttuali} sc
                      </td>
                      <td className="px-3 py-2 text-center">
                        <span className="bg-rose-100 text-rose-800 px-2 py-0.5 rounded-full font-bold text-[10px]">
                          {crit.giorniAutonomia} gg
                        </span>
                      </td>
                      <td className="px-3 py-2 text-center font-bold text-amber-700">
                        +{crit.daConsegnare} sc
                      </td>
                      <td className="px-3 py-2 text-center bg-teal-50/50">
                        <span className={`px-2 py-0.5 rounded font-bold text-[11px] ${
                          crit.disponibiliInPL >= crit.daConsegnare
                            ? 'bg-emerald-100 text-emerald-800'
                            : crit.disponibiliInPL > 0
                            ? 'bg-amber-100 text-amber-800'
                            : 'text-slate-400'
                        }`}>
                          {crit.disponibiliInPL} sc disponibili
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t">
              <span className="text-[11px] text-slate-500">
                Se le scorte sono presenti in Magazzino PL, usa il pulsante ⇄ (Trasferisci) nella tabella principale per allinearle.
              </span>
              <div className="flex items-center gap-2 self-end">
                <button
                  type="button"
                  onClick={() => setShowDettaglioModal(false)}
                  className="btn-secondary text-xs"
                >
                  Chiudi finestra
                </button>
                <button
                  type="button"
                  onClick={handleConfermaPresaVisione}
                  className="btn-primary text-xs bg-emerald-600 hover:bg-emerald-700 font-bold"
                >
                  ✓ Ho preso visione / OK
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* BANNER FARMACI NON IN USO (0 OSPITI ATTIVI — DIMISSIONI, DECESSI, SOSPENSIONI) */}
      {category === 'farmaco' && nonInUsoDaMostrare.length > 0 && (
        <div className="no-print bg-rose-50 border-2 border-rose-300 rounded-2xl p-4 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="p-2 bg-rose-100 text-rose-800 rounded-xl shrink-0 mt-0.5">
                <FolderInput className="h-5 w-5" />
              </div>
              <div>
                <h4 className="text-sm font-bold text-rose-950 flex items-center gap-2 flex-wrap">
                  <span>Farmaci da verificare / spostare in &quot;Non in uso&quot;</span>
                  <span className="bg-rose-200 text-rose-900 text-xs px-2 py-0.5 rounded-full font-extrabold">
                    {nonInUsoDaMostrare.length}
                  </span>
                </h4>
                <p className="text-xs text-rose-800 mt-0.5 leading-relaxed">
                  Questi farmaci hanno scatole in Armadio ma non risultano prescritti ad alcun ospite attivo
                  (dimissione, decesso, sospensione o terapia terminata). Spostali in &quot;Non in uso&quot; indicando la scadenza MM/AA.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
              <button
                type="button"
                onClick={() => setShowNonInUsoModal(true)}
                className="btn-secondary text-xs bg-white hover:bg-slate-50 border-rose-300 text-rose-900 shadow-sm"
              >
                📋 Vedi elenco ({nonInUsoDaMostrare.length})
              </button>
              <button
                type="button"
                onClick={handleConfermaNonInUso}
                className="btn-primary text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-sm"
                title="Conferma presa visione (ricompare se un nuovo farmaco scende a 0 ospiti)"
              >
                ✓ Ho preso visione / OK
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODALE ELENCO FARMACI NON IN USO */}
      {showNonInUsoModal && (
        <div className="no-print fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-3xl w-full p-6 space-y-4 max-h-[85vh] flex flex-col border border-slate-200">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Farmaci non più in uso da nessun ospite attivo
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Controllati tutti i fogli terapie attivi (incluse righe S.O.; esclusi ospiti dimessi/deceduti e righe con data fine scaduta).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowNonInUsoModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="overflow-auto flex-1 border border-slate-100 rounded-xl">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-slate-50 sticky top-0 border-b border-slate-200 font-semibold text-slate-700">
                  <tr>
                    <th className="px-3 py-2">Farmaco / Dosaggio</th>
                    <th className="px-3 py-2 text-center">Totale</th>
                    <th className="px-3 py-2">Piani con scatole</th>
                    <th className="px-3 py-2 text-right">Azione</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {nonInUsoAvvisi.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-3 py-6 text-center text-slate-400">
                        Nessun farmaco da spostare.
                      </td>
                    </tr>
                  ) : (
                    nonInUsoAvvisi.map((item) => (
                      <tr key={item.id} className="hover:bg-slate-50 transition-colors">
                        <td className="px-3 py-2">
                          <div className="font-bold text-slate-900">{item.farmaco}</div>
                          <div className="text-[11px] text-slate-500">
                            {[item.dosaggio, item.tipo, item.nomeCommerciale].filter(Boolean).join(' · ')}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-center font-bold text-rose-700">
                          {item.totScatole} sc
                        </td>
                        <td className="px-3 py-2 font-medium text-slate-700">
                          {item.pianiLabel}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => {
                              if (!isUnlocked) {
                                setShowNonInUsoModal(false);
                                setShowPinModal(true);
                                return;
                              }
                              const primoConScorte = FLOORS.find((f) => (item.med[f.key] || 0) > 0);
                              const keyPiano = primoConScorte ? primoConScorte.key : 'qty_pt';
                              setMoveError('');
                              setMoveFrom(keyPiano);
                              setMoveQty(String(primoConScorte ? item.med[keyPiano] : 1));
                              setMoveScad('');
                              setShowNonInUsoModal(false);
                              setMoveNonInUso(item.med);
                            }}
                            className="btn-secondary text-[11px] py-1 px-2.5 bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100 whitespace-nowrap"
                          >
                            Sposta in Non in uso
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t">
              <span className="text-[11px] text-slate-500">
                Se un farmaco va tenuto come scorta libera, premi &quot;✓ Ho preso visione / OK&quot;.
              </span>
              <div className="flex items-center gap-2 self-end">
                <button
                  type="button"
                  onClick={() => setShowNonInUsoModal(false)}
                  className="btn-secondary text-xs"
                >
                  Chiudi finestra
                </button>
                <button
                  type="button"
                  onClick={handleConfermaNonInUso}
                  className="btn-primary text-xs bg-emerald-600 hover:bg-emerald-700 font-bold"
                >
                  ✓ Ho preso visione / OK
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

{orderActionMsg && (
        <div className="no-print flex items-center justify-between gap-2 rounded-xl border border-sky-300 bg-sky-50 px-3 py-2 text-xs text-sky-900 font-semibold">
          <span>{orderActionMsg}</span>
          <button
            type="button"
            onClick={() => setOrderActionMsg(null)}
            className="p-0.5 rounded hover:bg-sky-100 text-sky-700"
            title="Chiudi avviso"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {showDaOrdinareModal && category === 'farmaco' && (
        <div className="no-print fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-4xl w-full p-6 space-y-4 max-h-[85vh] flex flex-col border border-slate-200">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <span>Farmaci da Ordinare in base alla Giacenza Armadio</span>
                  <span className="bg-sky-100 text-sky-800 text-xs px-2 py-0.5 rounded-full font-extrabold">
                    {ordiniDaGiacenza.list.length}
                  </span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Confronto tra giacenza totale (PT+1+2+3+PL) e fabbisogno 31gg/target, al netto di &quot;In Ordine&quot; ed esclusi i farmaci a 0 ospiti.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowDaOrdinareModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="overflow-auto flex-1 border border-slate-100 rounded-xl">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-slate-50 sticky top-0 border-b border-slate-200 font-semibold text-slate-700">
                  <tr>
                    <th className="px-3 py-2">Farmaco / Dosaggio</th>
                    <th className="px-3 py-2 text-center">Giacenza TOT</th>
                    <th className="px-3 py-2 text-center">Target (ACC/NON)</th>
                    <th className="px-3 py-2 text-center">In Arrivo</th>
                    <th className="px-3 py-2 text-center">Da Ordinare</th>
                    <th className="px-3 py-2 text-right">Azione</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ordiniDaGiacenza.list.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-6 text-center text-slate-400">
                        Tutti i farmaci attivi risultano coperti dalla giacenza attuale o già in ordine.
                      </td>
                    </tr>
                  ) : (
                    ordiniDaGiacenza.list.map((entry) => (
                      <tr key={entry.id} className={entry.isUrgent ? 'bg-amber-50/70 hover:bg-amber-100/70' : 'hover:bg-slate-50'}>
                        <td className="px-3 py-2">
                          <div className="font-bold text-slate-900 flex items-center gap-1.5">
                            <span>{entry.med.active_ingredient}</span>
                            {entry.isUrgent && (
                              <span className="bg-rose-100 text-rose-800 px-1.5 py-0.5 rounded text-[10px] font-extrabold">
                                {entry.giorniAutonomia < 999 ? `${entry.giorniAutonomia} gg` : 'URGENTE'}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {[entry.med.dosage, entry.med.item_type, entry.med.commercial_name]
                              .filter((v) => v && v !== '—')
                              .join(' · ')}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-center font-bold text-slate-800">
                          {entry.giacenza} sc
                        </td>
                        <td className="px-3 py-2 text-center text-slate-700">
                          {entry.targAcc} / {entry.targNonAcc}
                        </td>
                        <td className="px-3 py-2 text-center text-sky-700 font-semibold">
                          {entry.inOrderAcc + entry.inOrderNonAcc > 0
                            ? `${entry.inOrderAcc + entry.inOrderNonAcc} sc`
                            : '—'}
                        </td>
                        <td className="px-3 py-2 text-center font-extrabold text-teal-800">
                          +{entry.totalToOrder} sc
                          <div className="text-[10px] font-normal text-slate-500">
                            {entry.orderAcc > 0 ? `ACC ${entry.orderAcc}` : ''}
                            {entry.orderAcc > 0 && entry.orderNonAcc > 0 ? ' · ' : ''}
                            {entry.orderNonAcc > 0 ? `NON ${entry.orderNonAcc}` : ''}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => handleToggleRowOrder(entry.med)}
                            className="btn-secondary text-[11px] py-1 px-2.5 bg-sky-50 border-sky-300 text-sky-900 hover:bg-sky-100 whitespace-nowrap"
                          >
                            Segna In Ordine (+{entry.totalToOrder})
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t">
              <button
                type="button"
                onClick={() => setShowDaOrdinareModal(false)}
                className="btn-secondary text-xs"
              >
                Chiudi
              </button>
              <div className="flex flex-wrap items-center gap-2">
                {ordiniDaGiacenza.list.length > 0 && (
                  <button
                    type="button"
                    disabled={sendingOrders}
                    onClick={handleSendAllOrdersFromArmadio}
                    className="btn-secondary text-xs bg-sky-50 border-sky-300 text-sky-900 hover:bg-sky-100 font-bold"
                  >
                    <ShoppingCart className="h-3.5 w-3.5" />
                    <span>{sendingOrders ? 'Salvataggio...' : `Segna Tutti In Ordine (${ordiniDaGiacenza.list.length})`}</span>
                  </button>
                )}
                {onOpenOrdini && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowDaOrdinareModal(false);
                      onOpenOrdini();
                    }}
                    className="btn-primary text-xs font-bold"
                  >
                    Apri Lista Ordini
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="printable-inventory-section space-y-3">
        <div className="no-print flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-slate-900">
            {title} {floorFilter !== 'all' && <span className="text-teal-600 text-sm font-semibold">(Filtro: {floorFilter.toUpperCase()} - Esclusi zeri)</span>}
          </h2>
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
           {selectedIds.length > 0 && (
              <button
                onClick={handleMarkSelectedOrdered}
                className="btn-secondary text-xs py-1.5 px-3"
                title="Segna come IN ORDINE tutte le voci selezionate"
              >
                <ShoppingCart className="h-3.5 w-3.5" />
                Segna In Ordine ({selectedIds.length})
              </button>
            )}
            {category === 'farmaco' && (
              <button
                type="button"
                onClick={() => setShowDaOrdinareModal(true)}
                className={`btn-secondary text-xs py-1.5 px-3 flex items-center gap-1.5 font-bold ${
                  ordiniDaGiacenza.list.length > 0
                    ? 'bg-sky-50 border-sky-300 text-sky-900 hover:bg-sky-100'
                    : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                }`}
                title="Vedi farmaci sotto fabbisogno da ordinare in base alla giacenza armadio"
              >
                <ShoppingCart className="h-3.5 w-3.5 text-sky-700" />
                <span>Da ordinare</span>
                {ordiniDaGiacenza.list.length > 0 && (
                  <span className="bg-sky-600 text-white text-[10px] px-1.5 py-0.2 rounded-full font-extrabold">
                    {ordiniDaGiacenza.list.length}
                  </span>
                )}
              </button>
            )}
            {category === 'farmaco' && (
              <button
                type="button"
                onClick={() => setShowDettaglioModal(true)}
                className="btn-secondary text-xs py-1.5 px-3 bg-teal-50 border-teal-300 text-teal-800 hover:bg-teal-100 flex items-center gap-1.5 font-bold"
                title="Apri il piano di distribuzione tra i piani PT, 1, 2, 3 e Magazzino PL"
              >
                <Pill className="h-3.5 w-3.5 text-teal-600" />
                <span>Distribuzione Piani</span>
                {avvisiCritici.length > 0 && (
                  <span className="bg-amber-500 text-white text-[10px] px-1.5 py-0.2 rounded-full font-extrabold">
                    {avvisiCritici.length}
                  </span>
                )}
              </button>
            )}
            {category === 'farmaco' && (
              <button
                type="button"
                onClick={() =>
                  handleProtectedAction(() => {
                    setAllineaFeedback(null);
                    setShowAllineaModal(true);
                  })
                }
                className={`btn-secondary text-xs py-1.5 px-3 flex items-center gap-1.5 font-bold ${
                  countAnomalieAllinea > 0
                    ? 'bg-indigo-50 border-indigo-300 text-indigo-900 hover:bg-indigo-100'
                    : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
                title="Allinea dosaggi tronchi, pezzi/scatola e chiavi dal Prontuario Unico RSA"
              >
                <CheckCircle2 className="h-3.5 w-3.5 text-indigo-600" />
                <span>Allinea da Prontuario</span>
                {countAnomalieAllinea > 0 && (
                  <span className="bg-indigo-600 text-white text-[10px] px-1.5 py-0.2 rounded-full font-extrabold">
                    {countAnomalieAllinea}
                  </span>
                )}
              </button>
            )}
            {category === 'farmaco' && nonInUsoAvvisi.length > 0 && (
              <button
                type="button"
                onClick={() => setShowNonInUsoModal(true)}
                className="btn-secondary text-xs py-1.5 px-3 bg-rose-50 border-rose-300 text-rose-800 hover:bg-rose-100 flex items-center gap-1.5 font-bold"
                title="Riapri elenco farmaci a 0 ospiti attivi"
              >
                <FolderInput className="h-3.5 w-3.5 text-rose-600" />
                <span>Da spostare ({nonInUsoAvvisi.length})</span>
              </button>
            )}

            {selectedIds.length > 0 ? (
              <button onClick={handleExportSelected} className="btn-primary text-xs py-1.5 px-3">
                <Download className="h-3.5 w-3.5" />
                Esporta selezionati ({selectedIds.length})
              </button>
            ) : (
              <button onClick={handleExportAllFiltered} className="btn-secondary text-xs py-1.5 px-3">
                <Download className="h-3.5 w-3.5" />
                {floorFilter === 'all' ? 'Esporta tutti in Excel' : `Esporta ${floorFilter.toUpperCase()} (Personalizzato)`}
              </button>
            )}
            <span className="text-sm text-slate-500">{filtered.length} voci</span>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="card p-12 text-center">
            <p className="text-sm text-slate-500">Nessuna voce trovata per la selezione attuale.</p>
          </div>
        ) : (
          <div className="card overflow-hidden">
            <div className="overflow-auto" style={{ maxHeight: 'calc(100vh - 280px)' }}>
              <table className="w-full text-xs border-collapse table-auto">
                <thead className="sticky top-0 z-10">
                  <tr className="border-b border-slate-200 bg-slate-50 text-left">
                    <th className="no-print w-8 px-1.5 py-1.5 text-center bg-slate-50">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={handleSelectAll}
                        className="rounded border-slate-300 text-teal-600 focus:ring-teal-200 cursor-pointer"
                        title="Seleziona tutti"
                      />
                    </th>
                    <th className="px-2 py-1.5 font-semibold text-slate-600 w-[170px]">{nameCol}</th>
                    
                    {category === 'farmaco' ? (
                      <>
                        <th className="px-2 py-1.5 font-semibold text-slate-600 w-[75px]">Dosaggio</th>
                        <th className="px-2 py-1.5 font-semibold text-slate-600 w-[105px]">Tipo</th>
                      </>
                    ) : (
                      <th className="px-2 py-1.5 font-semibold text-slate-600 text-center w-[90px]">Pezzi / Scatola</th>
                    )}

                    <th className="px-2 py-1.5 font-semibold text-slate-600 w-[110px]">Nome Commerciale</th>
                    
                    {category === 'presidio' && (
                      <th className={`px-2 py-1.5 font-semibold text-center w-10 ${floorFilter === 'mc' ? 'bg-amber-100 text-amber-900 font-bold' : 'bg-slate-100 text-slate-700'}`}>MC</th>
                    )}

                    <th className={`px-2 py-1.5 font-semibold text-center w-10 ${floorFilter === 'pt' ? 'bg-teal-100 text-teal-900 font-bold' : 'text-slate-600'}`}>PT</th>
                    <th className={`px-2 py-1.5 font-semibold text-center w-10 ${floorFilter === '1' ? 'bg-teal-100 text-teal-900 font-bold' : 'text-slate-600'}`}>1</th>
                    <th className={`px-2 py-1.5 font-semibold text-center w-10 ${floorFilter === '2' ? 'bg-teal-100 text-teal-900 font-bold' : 'text-slate-600'}`}>2</th>
                    <th className={`px-2 py-1.5 font-semibold text-center w-10 ${floorFilter === '3' ? 'bg-teal-100 text-teal-900 font-bold' : 'text-slate-600'}`}>3</th>
                    <th className={`px-2 py-1.5 font-semibold text-center w-10 ${floorFilter === 'pl' ? 'bg-teal-100 text-teal-900 font-bold' : 'text-slate-600'}`}>PL</th>

                    <th
                      onClick={handleToggleTotSort}
                      className="px-2 py-1.5 font-semibold text-slate-700 text-center w-12 cursor-pointer hover:bg-slate-200 select-none transition-colors rounded"
                      title="Clicca per ordinare per totale (0->Max o Max->0)"
                    >
                      <div className="flex items-center justify-center gap-0.5">
                        <span>TOT</span>
                        {totSortOrder === 'none' && <ArrowUpDown className="h-3 w-3 text-slate-400" />}
                        {totSortOrder === 'asc' && <ArrowUp className="h-3 w-3 text-teal-600 font-bold" />}
                        {totSortOrder === 'desc' && <ArrowDown className="h-3 w-3 text-teal-600 font-bold" />}
                      </div>
                    </th>

                    <th className="no-print px-2 py-1.5 font-semibold text-slate-500 text-center w-[110px]">
                      <span className="flex items-center justify-center gap-1">
                        <Clock className="h-3 w-3" /> Aggiornato
                      </span>
                    </th>
                    <th className="no-print px-2 py-1.5 font-semibold text-slate-600 text-center w-20">Azioni</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((med, index) => {
                    const prevSection = index > 0 ? filtered[index - 1].section : null;
                    const showHeader = totSortOrder === 'none' && med.section && med.section !== prevSection;

                    const total = totalQty(med);
                    const isLow = isBelowThreshold(med);
                    const ordInfo = category === 'farmaco' ? ordiniDaGiacenza.byId[med.id] : undefined;
                    const deficit = getOrderDeficit(med);
                    const totDaOrdinare = category === 'farmaco'
                      ? (ordInfo ? ordInfo.totalToOrder : deficit.total)
                      : 0;
                    const isNonInUsoZero = Boolean(ordInfo?.isNonInUso);
                    const inArrivoTot = med.is_ordered
                      ? (Number(med.ordered_acc) || 0) + (Number(med.ordered_non_acc) || 0)
                      : 0;
                    const isConfirming = deleteId === med.id;
                    const isChecked = selectedIds.includes(med.id);
                    const change = lastChanges[med.id];

                    const colSpanCount = category === 'presidio' ? 12 : 13;

                    return (
                      <React.Fragment key={med.id}>
                        {showHeader && (
                          <tr className="bg-teal-700 text-white font-bold">
                            <td colSpan={colSpanCount} className="px-3 py-1.5 text-xs tracking-wider">
                              {category === 'presidio' && renameKey === med.section ? (
  <span className="no-print flex flex-wrap items-center gap-1.5">
    <input
      value={renameVal}
      onChange={(e) => setRenameVal(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') saveRename();
        if (e.key === 'Escape') setRenameKey(null);
      }}
      className="text-slate-800 text-xs rounded px-2 py-1 w-64 max-w-full"
      autoFocus
    />
    <button onClick={saveRename} className="bg-white text-teal-800 px-2 py-0.5 rounded text-[11px] font-bold">
      Salva
    </button>
    <button onClick={() => setRenameKey(null)} className="bg-teal-900 text-white px-2 py-0.5 rounded text-[11px]">
      Annulla
    </button>
  </span>
) : (
  <span className="flex items-center gap-2">
    {category === 'presidio' ? displayName(med.section) : med.section}
    {category === 'presidio' && (
      <button
        onClick={() =>
          handleProtectedAction(() => {
            setRenameKey(med.section);
            setRenameVal(displayName(med.section));
            setSectionError('');
          })
        }
        className="no-print p-0.5 rounded text-teal-100 hover:text-white hover:bg-teal-600"
        title="Cambia nome categoria"
      >
        <Pencil className="h-3 w-3" />
      </button>
    )}
  </span>
)}
                            </td>
                          </tr>
                        )}
                        <tr
                          className={`border-b border-slate-100 last:border-0 transition-colors relative ${
                            isChecked ? 'bg-teal-50/60' : med.hidden ? 'bg-slate-200/70 text-slate-500' : (isLow || totDaOrdinare > 0) ? 'bg-amber-100' : 'hover:bg-slate-50/50'
                          }`}
                        >
                          <td className="no-print w-8 px-1.5 py-1 text-center">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleSelectOne(med.id)}
                              className="rounded border-slate-300 text-teal-600 focus:ring-teal-200 cursor-pointer"
                            />
                          </td>
                          <td className="px-2 py-1 w-[170px] relative">
                            <div className="flex items-center gap-1.5">
                              <div className="flex-1 overflow-visible">
                                <ProtectedEditableText
                                  value={med.active_ingredient}
                                  onSave={(v: string) => handleUpdateVirtualOrDb(med, { active_ingredient: v })}
                                />
                              </div>

                              {category === 'farmaco' && (() => {
                                const medLotti = lottiByMedId.get(med.id) || [];
                                if (medLotti.length === 0) return null;
                                const firstLotto = medLotti[0];
                                const gg = giorniAllaScadenza(firstLotto.scadenza_iso);
                                const urg = classificaUrgenza(firstLotto.scadenza_iso);
                                const isPopoverOpen = activePopoverLottoId === med.id;

                                const badgeStyle = urg === 'scaduto'
                                  ? 'bg-rose-100 text-rose-800 border-rose-300'
                                  : urg === 'entro_30_giorni'
                                  ? 'bg-orange-100 text-orange-800 border-orange-300'
                                  : urg === 'entro_60_giorni'
                                  ? 'bg-amber-100 text-amber-800 border-amber-300'
                                  : 'bg-emerald-50 text-emerald-700 border-emerald-200';

                                const label = urg === 'scaduto'
                                  ? 'SCADUTO'
                                  : urg === 'entro_30_giorni'
                                  ? `${gg} gg`
                                  : formatScadenzaItaliana(firstLotto.scadenza_iso, firstLotto.scadenza_label);

                                return (
                                  <div className="relative inline-block no-print">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setActivePopoverLottoId(isPopoverOpen ? null : med.id);
                                      }}
                                      className={`px-1.5 py-0.5 rounded text-[9px] font-bold border whitespace-nowrap cursor-pointer transition-colors ${badgeStyle}`}
                                      title={`Lotto: ${firstLotto.lotto || '—'} (Piano ${firstLotto.piano}) - Clicca per dettaglio`}
                                    >
                                      {label}
                                    </button>

                                    {isPopoverOpen && (
                                      <div
                                        className="absolute left-0 top-full mt-1 z-50 bg-white border border-slate-300 rounded-xl shadow-2xl p-2.5 min-w-[250px] text-left text-slate-800 text-[11px] animate-in fade-in zoom-in-95"
                                        onClick={(e) => e.stopPropagation()}
                                      >
                                        <div className="flex items-center justify-between border-b pb-1.5 mb-1.5">
                                          <span className="font-bold text-slate-900">Lotti Attivi ({medLotti.length})</span>
                                          <button
                                            type="button"
                                            onClick={() => setActivePopoverLottoId(null)}
                                            className="text-slate-400 hover:text-slate-600 p-0.5"
                                          >
                                            <X className="h-3 w-3" />
                                          </button>
                                        </div>
                                        <div className="max-h-40 overflow-y-auto space-y-1">
                                          {medLotti.map((lot) => {
                                            const gL = giorniAllaScadenza(lot.scadenza_iso);
                                            const uL = classificaUrgenza(lot.scadenza_iso);
                                            return (
                                              <div key={lot.id} className="flex items-center justify-between gap-2 p-1 rounded bg-slate-50 border border-slate-100">
                                                <div>
                                                  <span className="font-bold text-teal-800">Piano {lot.piano}: </span>
                                                  <span className="font-mono">{lot.lotto || '—'}</span>
                                                  <div className="text-[10px] text-slate-500">
                                                    Scad: {formatScadenzaItaliana(lot.scadenza_iso, lot.scadenza_label)}
                                                  </div>
                                                </div>
                                                <div className="text-right">
                                                  <span className="font-bold">{lot.quantita} sc</span>
                                                  <div className={`text-[9px] font-bold ${
                                                    uL === 'scaduto' ? 'text-rose-600' : uL === 'entro_30_giorni' ? 'text-orange-600' : 'text-slate-400'
                                                  }`}>
                                                    {uL === 'scaduto' ? 'Scaduto' : `${gL} gg`}
                                                  </div>
                                                </div>
                                              </div>
                                            );
                                          })}
                                        </div>
                                        <div className="pt-1.5 mt-1 border-t text-right">
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setActivePopoverLottoId(null);
                                              setShowScadenzeTab(true);
                                            }}
                                            className="text-[10px] text-teal-700 font-bold hover:underline"
                                          >
                                            Apri registro completo →
                                          </button>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                );
                              })()}

                              <button
                                type="button"
                                onClick={() => handleToggleRowOrder(med)}
                                className={`no-print p-0.5 rounded transition-colors whitespace-nowrap ${
                                  med.is_ordered
                                    ? 'bg-sky-100 text-sky-800 border border-sky-300 font-bold px-1 text-[9px] flex items-center gap-0.5'
                                    : isNonInUsoZero
                                    ? 'text-slate-200 cursor-not-allowed'
                                    : totDaOrdinare > 0
                                    ? 'bg-amber-200 text-amber-950 border border-amber-400 font-extrabold px-1 text-[9px] flex items-center gap-0.5 hover:bg-sky-100 hover:text-sky-900'
                                    : 'text-slate-300 hover:text-sky-600 hover:bg-sky-50'
                                }`}
                                title={
                                  med.is_ordered
                                    ? `In Ordine${inArrivoTot > 0 ? ` (${inArrivoTot} sc)` : ''} — clicca per togliere`
                                    : isNonInUsoZero
                                    ? '0 ospiti attivi: non ordinare (sposta in Non in uso)'
                                    : totDaOrdinare > 0
                                    ? `Da ordinare: +${totDaOrdinare} sc in base alla giacenza — clicca per segnare IN ORDINE`
                                    : 'Segna come IN ORDINE'
                                }
                              >
                                <ShoppingCart className="h-3 w-3" />
                                {med.is_ordered && (
                                  <span>In Ordine{inArrivoTot > 0 ? ` (${inArrivoTot})` : ''}</span>
                                )}
                                {!med.is_ordered && !isNonInUsoZero && totDaOrdinare > 0 && (
                                  <span>+{totDaOrdinare}</span>
                                )}
                              </button>

                              {med.hidden && (
                                <span className="bg-slate-400 text-white text-[9px] font-bold px-1.5 py-0.5 rounded uppercase tracking-wider whitespace-nowrap shadow-sm">
                                  Archiviato
                                </span>
                              )}
                            </div>
                          </td>

                          {category === 'farmaco' ? (
                            <>
                              <td className="px-2 py-1 w-[75px]">
                                <EditableText value={med.dosage} onSave={(v: string) => handleUpdateVirtualOrDb(med, { dosage: v })} />
                              </td>
                              <td className="px-2 py-1 w-[105px]">
                                <EditableType value={med.item_type} onSave={(v: string) => handleUpdateVirtualOrDb(med, { item_type: v })} />
                              </td>
                            </>
                          ) : (
                            <td className="px-2 py-1 text-center w-[90px]">
                              <EditableQty value={med.pack_size || 1} onSave={(v: number) => handleUpdateVirtualOrDb(med, { pack_size: v })} />
                            </td>
                          )}

                          <td className="px-2 py-1 w-[110px]">
                            <EditableText value={med.commercial_name} onSave={(v: string) => handleUpdateVirtualOrDb(med, { commercial_name: v })} />
                          </td>

                          {category === 'presidio' && (
                            <td className={`px-2 py-1 w-10 ${floorFilter === 'mc' ? 'bg-amber-50 font-bold' : 'bg-slate-50/50'}`}>
                              <EditableQty value={med.qty_mc || 0} onSave={(v: number) => handleUpdateVirtualOrDb(med, { qty_mc: v })} />
                            </td>
                          )}

                          <td className={`px-2 py-1 w-10 ${floorFilter === 'pt' ? 'bg-teal-50/60 font-bold' : ''}`}>
                            <EditableQty value={med.qty_pt || 0} onSave={(v: number) => handleUpdateVirtualOrDb(med, { qty_pt: v })} />
                          </td>
                          <td className={`px-2 py-1 w-10 ${floorFilter === '1' ? 'bg-teal-50/60 font-bold' : ''}`}>
                            <EditableQty value={med.qty_1 || 0} onSave={(v: number) => handleUpdateVirtualOrDb(med, { qty_1: v })} />
                          </td>
                          <td className={`px-2 py-1 w-10 ${floorFilter === '2' ? 'bg-teal-50/60 font-bold' : ''}`}>
                            <EditableQty value={med.qty_2 || 0} onSave={(v: number) => handleUpdateVirtualOrDb(med, { qty_2: v })} />
                          </td>
                          <td className={`px-2 py-1 w-10 ${floorFilter === '3' ? 'bg-teal-50/60 font-bold' : ''}`}>
                            <EditableQty value={med.qty_3 || 0} onSave={(v: number) => handleUpdateVirtualOrDb(med, { qty_3: v })} />
                          </td>
                          <td className={`px-2 py-1 w-10 ${floorFilter === 'pl' ? 'bg-teal-50/60 font-bold' : ''}`}>
                            <EditableQty value={med.qty_pl || 0} onSave={(v: number) => handleUpdateVirtualOrDb(med, { qty_pl: v })} />
                          </td>
                          <td className="px-2 py-1 text-center w-12 font-bold tabular-nums">
                            <span className={`px-1.5 py-0.5 rounded ${isLow ? 'bg-amber-200 text-amber-900 font-extrabold' : 'text-slate-700'}`}>
                              {total}
                            </span>
                          </td>
                          <td className="no-print px-2 py-1 text-center w-[110px] text-[10px] text-slate-600 whitespace-nowrap">
                            <div className="flex flex-col items-center justify-center gap-0.5">
                              <span>{formatDateTime(med.updated_at)}</span>
                              {change && (
                                <span
                                  className={`inline-flex items-center gap-0.5 px-1 py-0.2 rounded font-extrabold text-[9px] ${
                                    change.type === 'carico'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : 'bg-rose-100 text-rose-800'
                                  }`}
                                >
                                  {change.type === 'carico' ? (
                                    <>
                                      <ArrowUpRight className="h-3 w-3" /> +{change.diff}
                                    </>
                                  ) : (
                                    <>
                                      <ArrowDownRight className="h-3 w-3" /> {change.diff}
                                    </>
                                  )}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="no-print px-2 py-1 text-center w-20 whitespace-nowrap">
                                                        <div className="flex items-center justify-center gap-1">
                              {category === 'presidio' && (
                                <>
                                  <button
                                    onClick={() => setSectionEditId(sectionEditId === med.id ? null : med.id)}
                                    className="p-1 rounded text-slate-400 hover:text-teal-600 hover:bg-slate-200 transition-colors"
                                    title="Cambia categoria"
                                  >
                                    <FolderInput className="h-3.5 w-3.5" />
                                  </button>
                                  {sectionEditId === med.id && (
                                    <div className="absolute right-4 z-50 flex items-center gap-1 bg-white p-2 rounded border border-slate-300 shadow-lg">
                                      <select
                                        value={med.section || 'ALTRI PRESIDI'}
                                        onChange={(e) => {
                                          const newSection = e.target.value;
                                          setSectionEditId(null);
                                          handleProtectedAction(() => handleUpdateVirtualOrDb(med, { section: newSection }));
                                        }}
                                        className="text-xs border border-slate-300 rounded px-1 py-1 max-w-[220px]"
                                      >
                                        {allSectionKeys.map((s) => (
  <option key={s} value={s}>{displayName(s)}</option>
))}
                                      </select>
                                      <button
                                        onClick={() => setSectionEditId(null)}
                                        className="bg-slate-200 text-slate-700 px-1.5 py-0.5 rounded text-[10px]"
                                      >
                                        Annulla
                                      </button>
                                    </div>
                                  )}
                                </>
                              )}
                                         {!med.isProntuarioVirtual && (
                                <>
                                  <button
                                    onClick={() => openTransfer(med)}
                                    className="p-1 rounded text-slate-400 hover:text-teal-600 hover:bg-slate-200 transition-colors"
                                    title="Trasferisci tra piani"
                                  >
                                                                        <ArrowRightLeft className="h-3.5 w-3.5" />
                                  </button>
                                  {category === 'farmaco' && (
                                    <button
                                      onClick={() =>
                                        handleProtectedAction(() => {
                                                                                    setMoveError('');
                                          const primoConScorte = FLOORS.find((f) => (med[f.key] || 0) > 0);
                                          setMoveFrom(primoConScorte ? primoConScorte.key : 'qty_pt');
                                          setMoveQty('1');
                                          setMoveScad('');
                                          setMoveNonInUso(med);
                                        })
                                      }
                                      className="p-1 rounded text-slate-400 hover:text-amber-600 hover:bg-slate-200 transition-colors"
                                      title="Sposta in Farmaci non in uso"
                                    >
                                      <FolderInput className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                  <button
                                    onClick={() => handleProtectedAction(() => handleUpdateVirtualOrDb(med, { hidden: !med.hidden }))}
                                    className={`p-1 rounded transition-colors ${
                                      med.hidden ? 'text-teal-700 bg-teal-50 hover:bg-teal-100 font-bold' : 'text-slate-400 hover:bg-slate-200'
                                    }`}
                                    title={med.hidden ? 'Riattiva' : 'Nascondi'}
                                  >
                                    {med.hidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                                  </button>
                                </>
                              )}
                              {isConfirming ? (
                                <div className="absolute right-4 z-50 flex items-center gap-1 bg-red-50 p-1 rounded border border-red-200 shadow-lg">
                                  <span className="text-[10px] text-red-700 font-bold">Eliminare?</span>
                                  <button
                                                                        onClick={() => handleProtectedAction(() => {
                                      handleElimina(med);
                                      setDeleteId(null);
                                    })}
                                    className="bg-red-600 text-white px-1.5 py-0.5 rounded text-[10px] font-bold"
                                  >
                                    Sì
                                  </button>
                                  <button
                                    onClick={() => setDeleteId(null)}
                                    className="bg-slate-200 text-slate-700 px-1.5 py-0.5 rounded text-[10px]"
                                  >
                                    No
                                  </button>
                                </div>
                              ) : (
                                <button
                                  onClick={() => handleProtectedAction(() => setDeleteId(med.id))}
                                  className="p-1 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors"
                                  title="Elimina"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                              
                            </div>
                          </td>
                        </tr>
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

{showForm && (
        <div className="no-print fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto p-6 space-y-4 animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Aggiungi {category === 'farmaco' ? 'Nuovo Farmaco' : 'Nuovo Presidio'}
              </h3>
              <button
                onClick={() => {
                  setProntuarioQuery('');
                  setProntuarioKeyForm('');
                  setShowForm(false);
                }}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleAddSubmit} className="space-y-3">
              {category === 'farmaco' && (
                <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[11px] font-bold text-teal-900">
                      Scegli dal Prontuario Unico (3+ lettere)
                    </label>
                    <button
                      type="button"
                      onClick={() => void syncProntuarioDaCloud({ force: true })}
                      className="text-[10px] font-semibold text-teal-700 hover:underline whitespace-nowrap"
                    >
                      {prontuarioSnapshot.caricamentoInCorso
                        ? 'Sync...'
                        : `${prontuarioSnapshot.schede.length} PA · ${prontuarioSnapshot.fonte}`}
                    </button>
                  </div>
                  <div className="relative">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-teal-500" />
                    <input
                      type="text"
                      value={prontuarioQuery}
                      onChange={(e) => setProntuarioQuery(e.target.value)}
                      className="input pl-8 pr-7 py-1.5 text-xs bg-white"
                      placeholder="Es. olprezide, olmesartan, tachipirina..."
                    />
                    {prontuarioQuery && (
                      <button
                        type="button"
                        onClick={() => setProntuarioQuery('')}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  {prontuarioKeyForm && (
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-emerald-50 border border-emerald-200 px-2 py-1 text-[11px] text-emerald-800">
                      <span className="font-semibold truncate">
                        Collegato: {prontuarioKeyForm}
                      </span>
                      <button
                        type="button"
                        onClick={() => setProntuarioKeyForm('')}
                        className="text-emerald-700 hover:text-emerald-900 shrink-0"
                        title="Scollega dal Prontuario"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {prontuarioQuery.trim().length >= 3 && (
                    <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
                      {risultatiProntuarioForm.length === 0 ? (
                        <p className="text-[11px] text-slate-500 px-1 py-1">
                          Nessuna voce trovata nel Prontuario Unico.
                        </p>
                      ) : (
                        risultatiProntuarioForm.map((voce) => (
                          <div
                            key={voce.schedaId}
                            className="rounded-lg bg-white border border-slate-200 p-2 space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-slate-800 truncate">
                                {voce.principioAttivo}
                              </span>
                              <button
                                type="button"
                                onClick={() => applicaVoceProntuarioForm(voce)}
                                className="text-[10px] font-bold text-teal-700 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded px-1.5 py-0.5 whitespace-nowrap shrink-0"
                              >
                                Solo PA
                              </button>
                            </div>
                            {voce.formulazioni.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {voce.formulazioni.map((f) => (
                                  <button
                                    key={f.id}
                                    type="button"
                                    onClick={() => applicaVoceProntuarioForm(voce, f)}
                                    className="text-[10px] font-semibold bg-slate-50 hover:bg-teal-100 text-slate-700 hover:text-teal-900 border border-slate-200 hover:border-teal-300 rounded px-1.5 py-0.5 text-left"
                                  >
                                    {[
                                      f.nomeCommerciale || '—',
                                      f.dosaggio,
                                      f.tipo,
                                      f.packSize ? `${f.packSize} pz` : '',
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {category === 'farmaco' ? 'Principio Attivo *' : 'Nome Presidio *'}
                </label>
                <input
                  type="text"
                  value={ai}
                  onChange={(e) => setAi(e.target.value)}
                  className="input text-xs"
                  placeholder={category === 'farmaco' ? 'Es. Paracetamolo' : 'Es. Benda elastica'}
                  required
                />
              </div>

              {category === 'farmaco' ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Dosaggio</label>
                      <input
                        type="text"
                        value={dos}
                        onChange={(e) => setDos(e.target.value)}
                        className="input text-xs"
                        placeholder="Es. 1000mg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Pezzi per Scatola</label>
                      <input
                        type="number"
                        min="1"
                        value={packStr}
                        onChange={(e) => setPackStr(e.target.value)}
                        className="input text-xs"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Tipo / Forma</label>
                    <select
                      value={type}
                      onChange={(e) => setType(e.target.value)}
                      className="input text-xs cursor-pointer"
                    >
                      {ITEM_TYPES.map((t: string) => (
                        <option key={t} value={t}>{t}</option>
                      ))}
                    </select>
                  </div>
                </>
              ) : (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Pezzi per Scatola</label>
                  <input
                    type="number"
                    min="1"
                    value={packStr}
                    onChange={(e) => setPackStr(e.target.value)}
                    className="input text-xs"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Nome Commerciale</label>
                <input
                  type="text"
                  value={cn}
                  onChange={(e) => setCn(e.target.value)}
                  className="input text-xs"
                  placeholder="Es. Tachipirina"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Piano / Area</label>
                  <select
                    value={addField}
                    onChange={(e) => setAddField(e.target.value)}
                    className="input text-xs cursor-pointer"
                  >
                    {category === 'presidio' && <option value="qty_mc">Magazzino Centrale (MC)</option>}
                    <option value="qty_pt">Piano Terra (PT)</option>
                    <option value="qty_1">Piano 1</option>
                    <option value="qty_2">Piano 2</option>
                    <option value="qty_3">Piano 3</option>
                    <option value="qty_pl">Magazzino Centrale (PL)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Quantità</label>
                  <input
                    type="number"
                    min="0"
                    value={addQtyStr}
                    onChange={(e) => setAddQtyStr(e.target.value)}
                    className="input text-xs"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setProntuarioQuery('');
                    setProntuarioKeyForm('');
                    setShowForm(false);
                  }}
                  className="btn-secondary text-xs"
                >
                  Annulla
                </button>
                <button
                  type="submit"
                  disabled={saving || !ai.trim()}
                  className="btn-primary text-xs"
                >
                  {saving ? 'Salvataggio...' : 'Salva'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modale Inserimento PIN */}
      {showPinModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-xs w-full p-6 space-y-4 animate-in fade-in zoom-in-95 border border-slate-200">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Lock className="h-5 w-5 text-amber-600" />
                <h3 className="text-sm font-bold text-slate-900">Inserisci PIN Sblocco</h3>
              </div>
              <button
                onClick={() => setShowPinModal(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600">
              Per modificare le scorte o aggiungere elementi è richiesto il PIN amministratore. (PIN predefinito: <span className="font-bold text-slate-800">1234</span>)
            </p>

            <form onSubmit={verifyPin} className="space-y-3">
              <input
                type="password"
                maxLength={8}
                value={pinInput}
                onChange={(e) => { setPinInput(e.target.value); setPinError(false); }}
                className="input text-center text-lg tracking-widest font-bold"
                placeholder="••••"
                autoFocus
              />

              {pinError && (
                <p className="text-[11px] text-red-600 font-semibold text-center">PIN errato. Riprova.</p>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowPinModal(false)}
                  className="btn-secondary text-xs"
                >
                  Annulla
                </button>
                <button
                  type="submit"
                  className="btn-primary text-xs"
                >
                  Sblocca
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
                  {moveNonInUso && (() => {
        const liveMove = medications.find((m) => m.id === moveNonInUso.id) || moveNonInUso;
        return (
          <div className="no-print fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-xl max-w-sm w-full p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-slate-900">Sposta in "Farmaci non in uso"</h3>
                <button
                  onClick={() => setMoveNonInUso(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <p className="text-sm font-semibold text-slate-800">
                {liveMove.active_ingredient}{' '}
                {liveMove.dosage && liveMove.dosage !== '—' ? liveMove.dosage : ''}
              </p>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Da quale piano</label>
                <select
                  value={moveFrom}
                  onChange={(e) => { setMoveFrom(e.target.value); setMoveError(''); }}
                  className="input text-xs cursor-pointer"
                >
                  {FLOORS.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label} - {liveMove[f.key] || 0} scatole
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Quante scatole</label>
                <input
                  type="number"
                  min="1"
                  value={moveQty}
                  onChange={(e) => { setMoveQty(e.target.value); setMoveError(''); }}
                  className="input text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Scadenza (MM/AA) *</label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={5}
                  placeholder="Es. 03/27"
                  value={moveScad}
                  onChange={(e) => {
                    const cifre = e.target.value.replace(/\D/g, '').slice(0, 4);
                    const formatted = cifre.length > 2 ? cifre.slice(0, 2) + '/' + cifre.slice(2) : cifre;
                    setMoveScad(formatted);
                    setMoveError('');
                  }}
                  className="input text-xs"
                />
              </div>
              {moveError && <p className="text-xs font-semibold text-red-600">{moveError}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button onClick={() => setMoveNonInUso(null)} className="btn-secondary text-xs">
                  Annulla
                </button>
                <button onClick={handleMoveToNonInUso} disabled={saving} className="btn-primary text-xs">
                  {saving ? 'Salvataggio...' : 'Sposta'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
      {transferLive && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl max-w-sm w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Trasferisci tra piani</h3>
              <button
                onClick={() => setTransferMed(null)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="text-sm font-semibold text-slate-800">
              {transferLive.active_ingredient}{' '}
              {transferLive.dosage && transferLive.dosage !== '—' ? transferLive.dosage : ''}
            </p>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Da</label>
              <select
                value={trFrom}
                onChange={(e) => { setTrFrom(e.target.value); setTrError(''); }}
                className="input text-xs cursor-pointer"
              >
                {FLOORS.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label} - {transferLive[f.key] || 0} scatole
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">A</label>
              <select
                value={trTo}
                onChange={(e) => { setTrTo(e.target.value); setTrError(''); }}
                className="input text-xs cursor-pointer"
              >
                {FLOORS.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label} - {transferLive[f.key] || 0} scatole
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Quante scatole</label>
              <input
                type="number"
                min="1"
                value={trQty}
                onChange={(e) => { setTrQty(e.target.value); setTrError(''); }}
                className="input text-xs"
              />
            </div>

            {trError && <p className="text-xs font-semibold text-red-600">{trError}</p>}

            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setTransferMed(null)} className="btn-secondary text-xs">
                Annulla
              </button>
              <button onClick={handleTransfer} disabled={saving} className="btn-primary text-xs">
                {saving ? 'Salvataggio...' : 'Trasferisci'}
              </button>
            </div>
          </div>
        </div>
      )}
            {showAllineaModal && category === 'farmaco' && (() => {
        const listaVisibile = allineaSoloAnomalie
          ? vociAllineaProntuario.filter((v) => v.eAnomalia)
          : vociAllineaProntuario;

        return (
          <div className="no-print fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-2xl max-w-5xl w-full p-6 space-y-4 max-h-[88vh] flex flex-col border border-slate-200">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Allinea Farmaci da Prontuario Unico
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Prontuario: <span className="font-semibold text-slate-700">{prontuarioSnapshot.schede.length} PA</span> ({prontuarioSnapshot.fonte}) · Ogni modifica aggiorna <b>solo l&apos;anagrafica</b> e lascia intatti <b>giacenze, target e lotti</b>.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void syncProntuarioDaCloud({ force: true })}
                    className="btn-secondary text-xs py-1 px-2.5"
                  >
                    Aggiorna Prontuario
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAllineaModal(false)}
                    className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setAllineaSoloAnomalie(true)}
                    className={`px-2.5 py-1 rounded-lg font-bold border ${
                      allineaSoloAnomalie
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    Solo anomalie / pack ({countAnomalieAllinea})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAllineaSoloAnomalie(false)}
                    className={`px-2.5 py-1 rounded-lg font-bold border ${
                      !allineaSoloAnomalie
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    Tutti da collegare ({vociAllineaProntuario.length})
                  </button>
                </div>
                {allineaFeedback && (
                  <span className="text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1 font-semibold">
                    {allineaFeedback}
                  </span>
                )}
              </div>

              <div className="overflow-auto flex-1 border border-slate-200 rounded-xl divide-y divide-slate-100">
                {listaVisibile.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    {prontuarioSnapshot.schede.length === 0
                      ? 'Prontuario Unico non ancora sincronizzato. Premi "Aggiorna Prontuario".'
                      : 'Nessuna voce da allineare in questo filtro.'}
                  </div>
                ) : (
                  listaVisibile.map((item) => {
                    const draft = getAllineaDraft(item);
                    const id = String(item.med.id);
                    const formulazioniScheda: FormulazioneProntuarioRsa[] =
                      item.scheda?.formulazioni || [];

                    return (
                      <div key={id} className="p-3 space-y-2 hover:bg-slate-50/70">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-xs">
                            <span className="font-bold text-slate-900">
                              Attuale: {item.aiClean || '—'}
                            </span>
                            <span className="text-slate-500">
                              {' '}· {item.dosClean || 'senza dosaggio'} · {item.med.item_type || '—'} · {item.cnClean || '—'} · {item.med.pack_size || 1} pz
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1">
                            {item.dosaggioTronco && (
                              <span className="bg-rose-100 text-rose-800 px-1.5 py-0.5 rounded text-[10px] font-bold">
                                Dosaggio tronco
                              </span>
                            )}
                            {item.dosaggioMancante && (
                              <span className="bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded text-[10px] font-bold">
                                Dosaggio mancante
                              </span>
                            )}
                            {item.spaziAnomali && (
                              <span className="bg-sky-100 text-sky-800 px-1.5 py-0.5 rounded text-[10px] font-bold">
                                Spazi anomali
                              </span>
                            )}
                            {item.packDaAllineare && (
                              <span className="bg-indigo-100 text-indigo-800 px-1.5 py-0.5 rounded text-[10px] font-bold">
                                Pack da Prontuario
                              </span>
                            )}
                          </div>
                        </div>

                        {formulazioniScheda.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="text-[10px] font-semibold text-slate-500 mr-1">
                              Formulazioni Prontuario:
                            </span>
                            {formulazioniScheda.map((f) => (
                              <button
                                key={f.id}
                                type="button"
                                onClick={() => {
                                  const matchTipo = ITEM_TYPES.find(
                                    (t: string) =>
                                      t.toLowerCase() ===
                                      String(f.tipo || '').trim().toLowerCase()
                                  );
                                  aggiornaAllineaDraft(item, {
                                    active_ingredient:
                                      item.scheda?.principioAttivo ||
                                      draft.active_ingredient,
                                    dosage: f.dosaggio || draft.dosage,
                                    item_type: matchTipo || draft.item_type,
                                    commercial_name:
                                      f.nomeCommerciale || draft.commercial_name,
                                    pack_size:
                                      f.packSize && f.packSize > 0
                                        ? String(Math.round(f.packSize))
                                        : draft.pack_size,
                                    prontuario_key:
                                      item.scheda?.id || draft.prontuario_key,
                                  });
                                }}
                                className="text-[10px] font-semibold bg-teal-50 hover:bg-teal-100 text-teal-900 border border-teal-200 rounded px-1.5 py-0.5"
                              >
                                {[
                                  f.nomeCommerciale || '—',
                                  f.dosaggio,
                                  f.tipo,
                                  f.packSize ? `${f.packSize} pz` : '',
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </button>
                            ))}
                          </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                          <div className="sm:col-span-3">
                            <label className="block text-[10px] font-semibold text-slate-500">
                              Principio attivo (Dopo)
                            </label>
                            <input
                              type="text"
                              value={draft.active_ingredient}
                              onChange={(e) =>
                                aggiornaAllineaDraft(item, {
                                  active_ingredient: e.target.value,
                                })
                              }
                              className="input py-1 text-xs"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-semibold text-slate-500">
                              Dosaggio
                            </label>
                            <input
                              type="text"
                              value={draft.dosage}
                              onChange={(e) =>
                                aggiornaAllineaDraft(item, {
                                  dosage: e.target.value,
                                })
                              }
                              className="input py-1 text-xs"
                              placeholder="Es. 20+12,5mg"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-semibold text-slate-500">
                              Tipo
                            </label>
                            <select
                              value={draft.item_type}
                              onChange={(e) =>
                                aggiornaAllineaDraft(item, {
                                  item_type: e.target.value,
                                })
                              }
                              className="input py-1 text-xs"
                            >
                              {ITEM_TYPES.map((t: string) => (
                                <option key={t} value={t}>
                                  {t}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-semibold text-slate-500">
                              Nome comm.
                            </label>
                            <input
                              type="text"
                              value={draft.commercial_name}
                              onChange={(e) =>
                                aggiornaAllineaDraft(item, {
                                  commercial_name: e.target.value,
                                })
                              }
                              className="input py-1 text-xs"
                            />
                          </div>
                          <div className="sm:col-span-1">
                            <label className="block text-[10px] font-semibold text-slate-500">
                              Pz/sc
                            </label>
                            <input
                              type="number"
                              min="1"
                              value={draft.pack_size}
                              onChange={(e) =>
                                aggiornaAllineaDraft(item, {
                                  pack_size: e.target.value,
                                })
                              }
                              className="input py-1 text-xs text-center"
                            />
                          </div>
                          <div className="sm:col-span-2 flex justify-end">
                            <button
                              type="button"
                              disabled={allineaSavingId === id}
                              onClick={() => void applicaAllineamentoSingolo(item)}
                              className="btn-primary text-xs py-1.5 px-3 w-full sm:w-auto justify-center"
                            >
                              {allineaSavingId === id ? 'Salvo...' : 'Applica'}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="flex items-center justify-end pt-2 border-t">
                <button
                  type="button"
                  onClick={() => setShowAllineaModal(false)}
                  className="btn-secondary text-xs"
                >
                  Chiudi
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      <ScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onConfirm={(name, _qty, details) => {
          if (category === 'farmaco') {
            setCn(name);
            if (details?.activeIngredient) setAi(details.activeIngredient);
            if (details?.dosage) setDos(details.dosage.replace(/\s+/g, ''));
            if (details?.form) {
              const f = details.form.toLowerCase().slice(0, 5);
              const match = ITEM_TYPES.find((t: string) => t.toLowerCase().slice(0, 5) === f);
              if (match) setType(match);
            }
          } else {
            setAi(name);
          }
          setProntuarioQuery('');
          setProntuarioKeyForm('');
          setScannerOpen(false);
          setShowForm(true);
        }}
        mode="search"
                showActiveIngredient={category === 'farmaco'}
            />
      <ReceiveModal
        open={receiveOpen}
        onClose={() => setReceiveOpen(false)}
        medications={fullList}
        category={category}
        onReceive={handleReceive}
      />
    </div>
  );
}