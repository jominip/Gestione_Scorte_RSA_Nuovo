import React, { useState, useMemo } from 'react';
import { Search, Download, Eye, EyeOff, Pill, ShoppingCart, X, AlertTriangle, ArrowRight, RefreshCw } from 'lucide-react';
import { totalQty, supabase, Medication } from '@/lib/supabase';
import { exportOrderExcel } from '@/lib/excel';
import { isAntibiotic } from '@/lib/antibiotics';
import { categoriaSpeciale, ORDINE_CATEGORIE_SPECIALI } from '@/lib/topici';
import FabbisognoTerapiePage from './FabbisognoTerapiePage';
import { caricaStatoTerapie } from '../statoService';
import { estraiTerapieDaAppwrite } from '../distributionAlerts';
import { calcolaFabbisognoDaTerapie } from '../calcScorte';
import { formattaNomeStandard } from '../medicationMapping';
type Props = {
  medications: Medication[];
  onMedicationUpdated?: () => void;
  soloPresidi?: boolean;
  onBack?: () => void;
};

export default function OrdiniTab({ medications, onMedicationUpdated, soloPresidi = false, onBack }: Props) {
  const [search, setSearch] = useState('');
    const [showOnlyToOrder, setShowOnlyToOrder] = useState(!soloPresidi);
  const [showAntibioticOnly, setShowAntibioticOnly] = useState(false);
const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmOrderKind, setConfirmOrderKind] = useState<'acc' | 'non' | null>(null);
  const [markingOrder, setMarkingOrder] = useState(false);
  const [orderFilter, setOrderFilter] = useState<'all' | 'acc' | 'non'>('all');
  const [showUrgentOnly, setShowUrgentOnly] = useState(false);
  const [showFabbisognoPage, setShowFabbisognoPage] = useState(false);
  const [compilingFromTerapie, setCompilingFromTerapie] = useState(false);
  const [terapieBanner, setTerapieBanner] = useState<string | null>(null);
  // Stato locale blindato per preservare i numeri digitati senza reset improvvisi
  const [orderState, setOrderState] = useState<{
    [id: string]: {
      targAcc?: number;
      targNonAcc?: number;
      orderAcc?: number;
      orderNonAcc?: number;
      selectedAcc?: boolean;
      selectedNonAcc?: boolean;
      packSize?: number;
      manualOrder?: boolean;
    };
  }>({});

const processedItems = useMemo(() => {
    return medications.map((med) => {
      const g = totalQty(med);
      const state = orderState[med.id] || {};
      const raw = med as any;
      const isOrdered = Boolean(raw.is_ordered);
      const inOrderAcc = isOrdered ? (Number(raw.ordered_acc) || 0) : 0;
      const inOrderNonAcc = isOrdered ? (Number(raw.ordered_non_acc) || 0) : 0;

      const targAcc = state.targAcc !== undefined ? state.targAcc : (med.targ_acc ?? 0);
      const targNonAcc = state.targNonAcc !== undefined ? state.targNonAcc : (med.targ_non_acc ?? 0);
      const packSize = state.packSize !== undefined ? state.packSize : (med.pack_size ?? 1);

      const isSpecial = categoriaSpeciale(med) !== null;
      const baseAcc = med.category === 'presidio' ? (med.order_qty ?? 0) : Math.max(0, targAcc - g);
      const suggestedAcc = med.category === 'presidio' ? baseAcc : Math.max(0, baseAcc - inOrderAcc);
      const giacenzaResidua = Math.max(0, g - targAcc);
      const baseNonAcc = isSpecial ? 0 : Math.max(0, targNonAcc - giacenzaResidua);
      const suggestedNonAcc = med.category === 'presidio' ? baseNonAcc : Math.max(0, baseNonAcc - inOrderNonAcc);

      const orderAcc = state.orderAcc !== undefined ? state.orderAcc : suggestedAcc;
      const orderNonAcc = state.orderNonAcc !== undefined ? state.orderNonAcc : suggestedNonAcc;

      const selectedAcc = state.selectedAcc !== undefined ? state.selectedAcc : orderAcc > 0;
      const selectedNonAcc = state.selectedNonAcc !== undefined ? state.selectedNonAcc : orderNonAcc > 0;
      const isUrgent = g <= 2 || Boolean(state.manualOrder);

      return {
        ...med,
        giacenza: g,
        isOrdered,
        inOrderAcc,
        inOrderNonAcc,
        targAcc,
        targNonAcc,
        pack_size: packSize,
        orderAcc,
        orderNonAcc,
        selectedAcc,
        selectedNonAcc,
        isUrgent,
        needsOrder: orderAcc > 0 || orderNonAcc > 0,
      };
    });
  }, [medications, orderState]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();

    return processedItems.filter((item) => {
      if (item.hidden) return false;
      if (showAntibioticOnly && !isAntibiotic(item)) return false;
      if (!soloPresidi && orderFilter === 'non' && categoriaSpeciale(item) !== null) return false;

      if (q) {
        return (
          item.active_ingredient.toLowerCase().includes(q) ||
          (item.dosage && item.dosage.toLowerCase().includes(q)) ||
          (item.commercial_name && item.commercial_name.toLowerCase().includes(q))
        );
      }

      if (!soloPresidi && showUrgentOnly) {
        return item.isUrgent;
      }

      if (showOnlyToOrder) {
        if (!soloPresidi && orderFilter === 'acc') return item.orderAcc > 0;
        if (!soloPresidi && orderFilter === 'non') return item.orderNonAcc > 0;
        if (!item.needsOrder) return false;
      }

      return true;
    });
  }, [processedItems, search, showOnlyToOrder, showAntibioticOnly, soloPresidi, orderFilter, showUrgentOnly]);

  const farmaciList = useMemo(() => (soloPresidi ? [] : filteredItems.filter((i) => i.category === 'farmaco' && categoriaSpeciale(i) === null)), [filteredItems, soloPresidi]);
  const presidiList = useMemo(() => filteredItems.filter((i) => i.category === 'presidio'), [filteredItems]);
  const altreList = useMemo(() => (soloPresidi ? [] : filteredItems.filter((i) => i.category === 'farmaco' && categoriaSpeciale(i) !== null)), [filteredItems, soloPresidi]);
  const totalToOrderCount = useMemo(() => {
    return processedItems.filter((i) => {
      if (i.hidden) return false;
      if (soloPresidi) return i.category === 'presidio' && i.needsOrder;
      if (i.category !== 'farmaco') return false;
      if (showUrgentOnly) {
        if (orderFilter === 'non' && categoriaSpeciale(i) !== null) return false;
        return i.isUrgent;
      }
      if (orderFilter === 'acc') return i.orderAcc > 0;
      if (orderFilter === 'non') return categoriaSpeciale(i) === null && i.orderNonAcc > 0;
      return i.needsOrder;
    }).length;
  }, [processedItems, soloPresidi, orderFilter, showUrgentOnly]);

  // Stati selezione separati per Farmaci
  const allFarmaciAccSelected = farmaciList.length > 0 && farmaciList.every((i) => i.selectedAcc);
  const allFarmaciNonAccSelected = farmaciList.length > 0 && farmaciList.every((i) => i.selectedNonAcc);

  // Stato selezione per Presidi
  const allPresidiSelected = presidiList.length > 0 && presidiList.every((i) => i.selectedAcc);
const allAltreSelected = altreList.length > 0 && altreList.every((i) => i.selectedAcc);
  // Selezione "Tutti" riservata solo alla lista di appartenenza (Farmaci o Presidi)
  const handleToggleSelectGroup = (
    targetList: any[],
    field: 'selectedAcc' | 'selectedNonAcc',
    isCurrentlyAllSelected: boolean
  ) => {
    const targetValue = !isCurrentlyAllSelected;
    setOrderState((prev) => {
      const nextState = { ...prev };
      targetList.forEach((item) => {
        const curr = nextState[item.id] || {};
        nextState[item.id] = {
          ...curr,
          targAcc: curr.targAcc ?? item.targAcc,
          targNonAcc: curr.targNonAcc ?? item.targNonAcc,
          orderAcc: curr.orderAcc ?? item.orderAcc,
          orderNonAcc: curr.orderNonAcc ?? item.orderNonAcc,
          packSize: curr.packSize ?? item.pack_size,
          selectedAcc: field === 'selectedAcc' ? targetValue : (curr.selectedAcc ?? item.selectedAcc),
          selectedNonAcc: field === 'selectedNonAcc' ? targetValue : (curr.selectedNonAcc ?? item.selectedNonAcc),
        };
      });
      return nextState;
    });
  };

  const handleTargetLocalChange = (id: string, field: 'targAcc' | 'targNonAcc', value: number) => {
    const val = Math.max(0, value);
    setOrderState((prev) => {
      const curr = prev[id] || {};
      const item = processedItems.find((i) => i.id === id);
      return {
        ...prev,
        [id]: {
          ...curr,
          targAcc: field === 'targAcc' ? val : (curr.targAcc !== undefined ? curr.targAcc : (item?.targAcc ?? 0)),
          targNonAcc: field === 'targNonAcc' ? val : (curr.targNonAcc !== undefined ? curr.targNonAcc : (item?.targNonAcc ?? 0)),
        },
      };
    });
  };

  const handlePackSizeLocalChange = (id: string, value: number) => {
    const val = Math.max(1, value);
    setOrderState((prev) => {
      const curr = prev[id] || {};
      return {
        ...prev,
        [id]: {
          ...curr,
          packSize: val,
        },
      };
    });
  };

  const handlePackSizeSave = async (item: any, value: number) => {
    const val = Math.max(1, value);
    const itemId = item.id;

    setOrderState((prev) => ({
      ...prev,
      [itemId]: {
        ...(prev[itemId] || {}),
        packSize: val,
      }
    }));

    try {
      if (!itemId || String(itemId).startsWith('prontuario-')) {
        const { error } = await supabase
          .from('medications')
          .insert([{
            active_ingredient: item.active_ingredient,
            dosage: item.dosage || '—',
            item_type: item.item_type || 'Compresse',
            commercial_name: item.commercial_name || '—',
            pack_size: val,
            category: item.category || 'farmaco',
            targ_acc: item.targAcc || 0,
            targ_non_acc: item.targNonAcc || 0,
            qty_pt: 0,
            qty_1: 0,
            qty_2: 0,
            qty_3: 0,
            qty_pl: 0,
            hidden: false
          }]);

        if (!error && onMedicationUpdated) {
          onMedicationUpdated();
        }
      } else {
        const { error } = await supabase
          .from('medications')
          .update({ pack_size: val })
          .eq('id', String(itemId));

        if (!error && onMedicationUpdated) {
          onMedicationUpdated();
        }
      }
    } catch (err) {
      console.error("Errore salvataggio pezzi/scatola:", err);
    }
  };

 const handleTargetSave = async (item: any, field: 'targAcc' | 'targNonAcc', value: number) => {
  const val = Math.max(0, value);
  const dbField = field === 'targAcc' ? 'targ_acc' : 'targ_non_acc';
  const itemId = item.id;

  setSaveError(null);

  setOrderState((prev) => ({
    ...prev,
    [itemId]: {
      ...(prev[itemId] || {}),
      [field]: val,
    },
  }));

  const undoLocal = () => {
    setOrderState((prev) => {
      const curr = { ...(prev[itemId] || {}) };
      delete curr[field];
      return { ...prev, [itemId]: curr };
    });
  };

  try {
    let dbError: any = null;

    if (!itemId || String(itemId).startsWith('prontuario-')) {
      const { error } = await supabase
        .from('medications')
        .insert([{
          active_ingredient: item.active_ingredient,
          dosage: item.dosage || '—',
          item_type: item.item_type || 'Compresse',
          commercial_name: item.commercial_name || '—',
          pack_size: item.pack_size || 1,
          category: item.category || 'presidio',
          targ_acc: field === 'targAcc' ? val : 0,
          targ_non_acc: field === 'targNonAcc' ? val : 0,
          qty_pt: 0,
          qty_1: 0,
          qty_2: 0,
          qty_3: 0,
          qty_pl: 0,
          hidden: false
        }]);
      dbError = error;
    } else {
      const { error } = await supabase
        .from('medications')
        .update({ [dbField]: val })
        .eq('id', String(itemId));
      dbError = error;
    }

    if (dbError) {
      console.error('Errore salvataggio:', dbError);
      undoLocal();
      setSaveError(`Non salvato: ${item.active_ingredient}. ${dbError.message}`);
      return;
    }

    if (onMedicationUpdated) onMedicationUpdated();
  } catch (err) {
    console.error('Errore salvataggio:', err);
    undoLocal();
    setSaveError(`Non salvato: ${item.active_ingredient}. Controlla la connessione e riprova.`);
  }
};

const handleOrderQtyChange = (id: string, field: 'orderAcc' | 'orderNonAcc', delta: number) => {
    setOrderState((prev) => {
      const curr = prev[id] || {};
      const item = processedItems.find((i) => i.id === id);
      const currentVal = field === 'orderAcc' ? (curr.orderAcc ?? item?.orderAcc ?? 0) : (curr.orderNonAcc ?? item?.orderNonAcc ?? 0);
      const newVal = Math.max(0, currentVal + delta);

      const nextOrderAcc = field === 'orderAcc' ? newVal : (curr.orderAcc ?? item?.orderAcc ?? 0);
      const nextOrderNonAcc = field === 'orderNonAcc' ? newVal : (curr.orderNonAcc ?? item?.orderNonAcc ?? 0);
      const otherField = field === 'orderAcc' ? 'selectedAcc' : 'selectedNonAcc';

      // Persisti order_qty sul database solo per i presidi (campo "Scatole da ordinare")
      if (item?.category === 'presidio' && field === 'orderAcc' && !String(id).startsWith('prontuario-')) {
        supabase
          .from('medications')
          .update({ order_qty: newVal })
          .eq('id', String(id))
          .then(({ error }) => { if (error) console.error('Errore salvataggio order_qty:', error); });
      }

      return {
        ...prev,
        [id]: {
          ...curr,
          targAcc: curr.targAcc ?? item?.targAcc ?? 0,
          targNonAcc: curr.targNonAcc ?? item?.targNonAcc ?? 0,
          orderAcc: nextOrderAcc,
          orderNonAcc: nextOrderNonAcc,
          [otherField]: newVal > 0,
          manualOrder: nextOrderAcc > 0 || nextOrderNonAcc > 0,
        },
      };
    });
  };

  const handleToggleSelect = (id: string, field: 'selectedAcc' | 'selectedNonAcc') => {
    setOrderState((prev) => {
      const curr = prev[id] || {};
      const item = processedItems.find((i) => i.id === id);
      const isCurrentlySelected = field === 'selectedAcc' ? (curr.selectedAcc ?? item?.selectedAcc) : (curr.selectedNonAcc ?? item?.selectedNonAcc);
      
      return {
        ...prev,
        [id]: {
          ...curr,
          targAcc: curr.targAcc ?? item?.targAcc ?? 0,
          targNonAcc: curr.targNonAcc ?? item?.targNonAcc ?? 0,
          orderAcc: curr.orderAcc ?? item?.orderAcc ?? 0,
          orderNonAcc: curr.orderNonAcc ?? item?.orderNonAcc ?? 0,
          selectedAcc: field === 'selectedAcc' ? !isCurrentlySelected : (curr.selectedAcc ?? item?.selectedAcc ?? false),
          selectedNonAcc: field === 'selectedNonAcc' ? !isCurrentlySelected : (curr.selectedNonAcc ?? item?.selectedNonAcc ?? false),
        },
      };
    });
  };

const getItemsToMark = (kind: 'acc' | 'non') =>
    (kind === 'acc' ? [...farmaciList, ...altreList] : farmaciList).filter(
      (i) =>
        !String(i.id).startsWith('prontuario-') &&
        (kind === 'acc'
          ? i.selectedAcc && i.orderAcc > 0
          : i.selectedNonAcc && i.orderNonAcc > 0)
    );

  const handleMarkOrdered = (kind: 'acc' | 'non') => {
    const toMark = getItemsToMark(kind);
    if (toMark.length === 0) return;
    setConfirmOrderKind(kind);
  };

  const confirmMarkOrdered = async () => {
    if (!confirmOrderKind) return;
    const kind = confirmOrderKind;
    const toMark = getItemsToMark(kind);
    if (toMark.length === 0) {
      setConfirmOrderKind(null);
      return;
    }
    setMarkingOrder(true);
    setSaveError(null);
    try {
      for (const item of toMark) {
        const { error } = await supabase
          .from('medications')
          .update({
            is_ordered: true,
            ...(kind === 'acc'
              ? { ordered_acc: (item.inOrderAcc || 0) + item.orderAcc }
              : { ordered_non_acc: (item.inOrderNonAcc || 0) + item.orderNonAcc }),
          })
          .eq('id', String(item.id));
        if (error) throw error;
      }
      setOrderState((prev) => {
        const next = { ...prev };
        for (const item of toMark) {
          if (next[item.id]) {
            const curr = { ...next[item.id] };
            if (kind === 'acc') {
              delete curr.orderAcc;
              delete curr.selectedAcc;
              curr.manualOrder = (curr.orderNonAcc ?? 0) > 0;
            } else {
              delete curr.orderNonAcc;
              delete curr.selectedNonAcc;
              curr.manualOrder = (curr.orderAcc ?? 0) > 0;
            }
            next[item.id] = curr;
          }
        }
        return next;
      });
      setConfirmOrderKind(null);
      if (onMedicationUpdated) onMedicationUpdated();
    } catch (err: any) {
      console.error('Errore segna in ordine:', err);
      setSaveError(`Non riuscito. ${err?.message || 'Riprova.'}`);
    } finally {
      setMarkingOrder(false);
    }
  };

  const handleClearOrdered = async (item: any) => {
    if (String(item.id).startsWith('prontuario-')) return;
    setSaveError(null);
    try {
      const { error } = await supabase
        .from('medications')
        .update({ is_ordered: false, ordered_acc: 0, ordered_non_acc: 0 })
        .eq('id', String(item.id));
      if (error) throw error;
      if (onMedicationUpdated) onMedicationUpdated();
    } catch (err: any) {
      console.error('Errore rimozione in ordine:', err);
      setSaveError(`Non riuscito. ${err?.message || 'Riprova.'}`);
    }
  };

  const handleCompilaDaTerapie = async () => {
    setCompilingFromTerapie(true);
    setSaveError(null);
    setTerapieBanner(null);

    const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const getPackSizePerOrdine = (med: Medication, currPackSize: number | undefined, unita: string) => {
      const dbPack = Number(currPackSize ?? med.pack_size ?? (med as any).pezzi_confezione ?? 0);
      if (dbPack > 1) return dbPack;
      const info = `${med.active_ingredient || ''} ${med.commercial_name || ''} ${med.item_type || ''}`.toLowerCase();
      if (unita === 'fl' || unita === 'confez' || /gocce|gtt|sciropp|collir|crema|pomata|spray|inalat|puff/i.test(info)) return 1;
      if (unita === 'penne' || /insulina|lantus|humalog|novorapid|tresiba|toujeo/i.test(info)) return 5;
      if (/clexane|enoxaparina/i.test(info)) return 6;
      if (/dobetin|cianocobalamina/i.test(info) || unita === 'fiale' || /fial/i.test(info)) return 5;
      if (/fentanil|buprenorfina|transtec|matrifen|cerott/i.test(info) || unita === 'cer') return 5;
      return dbPack === 1 && /bust|sachet|polv/i.test(info) ? 1 : 30;
    };

    try {
      const res = await caricaStatoTerapie();
      if (!res.success || !res.data) {
        setSaveError(`Impossibile leggere le terapie da Appwrite: ${res.error || 'nessun dato disponibile'}`);
        return;
      }

      const terapieEstratte = estraiTerapieDaAppwrite(res.data);
      const fabbisogno = calcolaFabbisognoDaTerapie(terapieEstratte);
      const vociFabbisogno = Object.entries(fabbisogno) as [string, any][];

      const calcolati: Record<string, { orderAcc: number; orderNonAcc: number; selectedAcc: boolean; selectedNonAcc: boolean }> = {};
      let compilatiCount = 0;
      let totScatoleAcc = 0;
      let totScatoleNonAcc = 0;

      for (const med of medications) {
        if (med.hidden || med.category !== 'farmaco') continue;

        const pa = formattaNomeStandard(med.active_ingredient || '');
        const ncRaw = med.commercial_name && med.commercial_name !== '—' ? med.commercial_name : '';
        const nc = formattaNomeStandard(ncRaw);
        const dosRaw = med.dosage && med.dosage !== '—' ? med.dosage : '';
        const dos = formattaNomeStandard(dosRaw);

        if (!pa && !nc) continue;

        const dosLower = dos.toLowerCase();
        const dosRegex = dosLower
          ? new RegExp(`(^|[^0-9.,])${escapeRegExp(dosLower)}(?!\\/)`, 'i')
          : null;

        const corrispondenze = vociFabbisogno.filter(([chiave]) => {
          const ch = chiave.toUpperCase();
          const matchNome =
            (nc && nc.length > 2 && ch.includes(nc)) ||
            (pa && pa.length > 2 && ch.includes(pa));
          if (!matchNome) return false;
          if (dosRegex) return dosRegex.test(chiave);
          return true;
        });

        if (corrispondenze.length === 0) continue;

        let pezziAcc = 0;
        let pezziNonAcc = 0;
        let unitaRilevata = 'cp';

        corrispondenze.forEach(([, val]) => {
          pezziAcc += Number(val.fabbisognoACC || 0);
          pezziNonAcc += Number(val.fabbisognoNonACC || 0);
          if (val.unita) unitaRilevata = val.unita;
        });

        const packSize = getPackSizePerOrdine(med, orderState[med.id]?.packSize, unitaRilevata);
        const isSpecial = categoriaSpeciale(med) !== null;

        const fabbScatoleAcc = pezziAcc > 0 ? Math.ceil(pezziAcc / packSize) : 0;
        const fabbScatoleNonAcc = !isSpecial && pezziNonAcc > 0 ? Math.ceil(pezziNonAcc / packSize) : 0;

        const g = totalQty(med);
        const raw = med as any;
        const isOrdered = Boolean(raw.is_ordered);
        const inOrderAcc = isOrdered ? (Number(raw.ordered_acc) || 0) : 0;
        const inOrderNonAcc = isOrdered ? (Number(raw.ordered_non_acc) || 0) : 0;

        const orderAcc = Math.max(0, Math.max(0, fabbScatoleAcc - g) - inOrderAcc);
        const giacenzaResidua = Math.max(0, g - fabbScatoleAcc);
        const orderNonAcc = isSpecial
          ? 0
          : Math.max(0, Math.max(0, fabbScatoleNonAcc - giacenzaResidua) - inOrderNonAcc);

        calcolati[med.id] = {
          orderAcc,
          orderNonAcc,
          selectedAcc: orderAcc > 0,
          selectedNonAcc: orderNonAcc > 0,
        };

        compilatiCount += 1;
        totScatoleAcc += orderAcc;
        totScatoleNonAcc += orderNonAcc;
      }

      setOrderState((prev) => {
        const next = { ...prev };
        for (const [id, vals] of Object.entries(calcolati)) {
          next[id] = {
            ...(next[id] || {}),
            ...vals,
          };
        }
        return next;
      });

      setTerapieBanner(
        `Terapie 31gg applicate su ${compilatiCount} farmaci (al netto di G e in arrivo): ${totScatoleAcc} scatole ACC, ${totScatoleNonAcc} scatole NON ACC.`
      );
    } catch (err: any) {
      console.error('Errore calcolo ordini da terapie:', err);
      setSaveError(`Errore calcolo da terapie: ${err?.message || 'riprova.'}`);
    } finally {
      setCompilingFromTerapie(false);
    }
  };

  const handleExport = () => {
    const base = processedItems.filter((i) => {
      if (i.hidden) return false;
      if (i.category !== (soloPresidi ? 'presidio' : 'farmaco')) return false;
      if (showAntibioticOnly && !isAntibiotic(i)) return false;
      if (!soloPresidi && showUrgentOnly && !i.isUrgent) return false;
      return true;
    });
    if (soloPresidi || orderFilter === 'all') {
      exportOrderExcel(base);
      return;
    }
    const filteredForExcel = base
      .filter((i) => !(orderFilter === 'non' && categoriaSpeciale(i) !== null))
      .map((i) => ({
        ...i,
        selectedAcc: orderFilter === 'acc' ? i.selectedAcc : false,
        selectedNonAcc: orderFilter === 'non' ? i.selectedNonAcc : false,
      }));
    exportOrderExcel(filteredForExcel);
  };

  // Tabella Farmaci con Pezzi/Scatola modificabile
  const renderFarmaciTable = (items: any[]) => (
    <div className="space-y-2">
      <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
        <span>💊 Farmaci</span>
        <span className="text-xs font-normal text-slate-500">({items.length})</span>
      </h3>

      {items.length === 0 ? (
        <p className="text-xs text-slate-400 italic py-2">Nessun farmaco presente.</p>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left font-semibold text-slate-600">
                  <th className="px-3 py-2">Principio Attivo</th>
                  <th className="px-2 py-2">Dosaggio</th>
                  <th className="px-2 py-2">Nome Commerciale</th>
                  <th className="px-2 py-2 text-center">Giacenza</th>
                  <th className="px-2 py-2 text-center bg-teal-50/50 text-teal-800">targ. acc.</th>
                  <th className="px-2 py-2 text-center bg-slate-100 text-slate-800">targ. non acc</th>
                  <th className="px-2 py-2 text-center">Pezzi / Scatola</th>
                  {orderFilter !== 'non' && (
                    <th className="px-2 py-2 text-center bg-teal-100/60 text-teal-900">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer font-semibold">
                        <input
                          type="checkbox"
                          checked={allFarmaciAccSelected}
                          onChange={() => handleToggleSelectGroup(farmaciList, 'selectedAcc', allFarmaciAccSelected)}
                          className="rounded border-teal-300 text-teal-600 focus:ring-teal-200 cursor-pointer"
                        />
                        ordinare acc.
                      </label>
                    </th>
                  )}
                  {orderFilter !== 'acc' && (
                    <th className="px-2 py-2 text-center bg-indigo-100/60 text-indigo-900">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer font-semibold">
                        <input
                          type="checkbox"
                          checked={allFarmaciNonAccSelected}
                          onChange={() => handleToggleSelectGroup(farmaciList, 'selectedNonAcc', allFarmaciNonAccSelected)}
                          className="rounded border-indigo-300 text-indigo-600 focus:ring-indigo-200 cursor-pointer"
                        />
                        ordinare non
                      </label>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} className="border-b border-slate-100 hover:bg-slate-50/80 transition-colors">
                    <td className="px-3 py-1.5 font-semibold text-slate-800">
                      <div>{item.active_ingredient}</div>
                      {item.isOrdered && (
                        <div className="mt-0.5 inline-flex items-center gap-1 rounded bg-sky-100 border border-sky-300 px-1.5 py-0.5 text-[10px] font-bold text-sky-800">
                          <ShoppingCart className="h-2.5 w-2.5" />
                          <span>
                            In arrivo:
                            {item.inOrderAcc > 0 ? ` acc ${item.inOrderAcc}` : ''}
                            {item.inOrderAcc > 0 && item.inOrderNonAcc > 0 ? ' ·' : ''}
                            {item.inOrderNonAcc > 0 ? ` non ${item.inOrderNonAcc}` : ''}
                            {item.inOrderAcc === 0 && item.inOrderNonAcc === 0 ? ' sì' : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleClearOrdered(item)}
                            title="Togli stato In Ordine"
                            className="ml-0.5 rounded hover:bg-sky-200 p-0.5 text-sky-900"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-slate-600">{item.dosage || '—'}</td>
                    <td className="px-2 py-1.5 text-slate-500">{item.commercial_name || '—'}</td>
                    <td className="px-2 py-1.5 text-center font-bold text-teal-700">{item.giacenza}</td>

                    <td className="px-2 py-1.5 text-center bg-teal-50/30">
                      <input
                        type="number"
                        min="0"
                        value={item.targAcc}
                        onChange={(e) => handleTargetLocalChange(item.id, 'targAcc', parseInt(e.target.value, 10) || 0)}
                        onBlur={(e) => handleTargetSave(item, 'targAcc', parseInt(e.target.value, 10) || 0)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            (e.target as HTMLInputElement).blur();
                          }
                        }}
                        className="w-12 text-center border border-teal-300 rounded px-1 py-0.5 text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-teal-500 bg-white"
                      />
                    </td>

                    <td className="px-2 py-1.5 text-center bg-slate-50">
                      <input
                        type="number"
                        min="0"
                        value={item.targNonAcc}
                        onChange={(e) => handleTargetLocalChange(item.id, 'targNonAcc', parseInt(e.target.value, 10) || 0)}
                        onBlur={(e) => handleTargetSave(item, 'targNonAcc', parseInt(e.target.value, 10) || 0)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            (e.target as HTMLInputElement).blur();
                          }
                        }}
                        className="w-12 text-center border border-slate-300 rounded px-1 py-0.5 text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white"
                      />
                    </td>

                    {/* Modifica richiesta: Pezzi/Scatola modificabile anche per i farmaci */}
                    <td className="px-2 py-1.5 text-center">
                      <input
                        type="number"
                        min="1"
                        value={item.pack_size}
                        onChange={(e) => handlePackSizeLocalChange(item.id, parseInt(e.target.value, 10) || 1)}
                        onBlur={(e) => handlePackSizeSave(item, parseInt(e.target.value, 10) || 1)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            (e.target as HTMLInputElement).blur();
                          }
                        }}
                        className="w-16 text-center border border-slate-300 rounded px-1 py-0.5 text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-teal-500 bg-white"
                      />
                    </td>

                    {orderFilter !== 'non' && (
                      <td className="px-2 py-1.5 bg-teal-50/40">
                        <div className="flex items-center justify-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={item.selectedAcc}
                            onChange={() => handleToggleSelect(item.id, 'selectedAcc')}
                            className="rounded border-teal-300 text-teal-600 focus:ring-teal-200 cursor-pointer"
                          />
                          <button
                            onClick={() => handleOrderQtyChange(item.id, 'orderAcc', -1)}
                            className="w-5 h-5 flex items-center justify-center bg-amber-100 hover:bg-amber-200 text-amber-800 rounded font-bold"
                          >
                            -
                          </button>
                          <span className="w-6 text-center font-bold text-slate-800">
                            {item.selectedAcc && item.orderAcc > 0 ? item.orderAcc : '—'}
                          </span>
                          <button
                            onClick={() => handleOrderQtyChange(item.id, 'orderAcc', 1)}
                            className="w-5 h-5 flex items-center justify-center bg-teal-200 hover:bg-teal-300 text-teal-900 rounded font-bold"
                          >
                            +
                          </button>
                        </div>
                      </td>
                    )}

                    {orderFilter !== 'acc' && (
                      <td className="px-2 py-1.5 bg-indigo-50/40">
                        <div className="flex items-center justify-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={item.selectedNonAcc}
                            onChange={() => handleToggleSelect(item.id, 'selectedNonAcc')}
                            className="rounded border-indigo-300 text-indigo-600 focus:ring-indigo-200 cursor-pointer"
                          />
                          <button
                            onClick={() => handleOrderQtyChange(item.id, 'orderNonAcc', -1)}
                            className="w-5 h-5 flex items-center justify-center bg-amber-100 hover:bg-amber-200 text-amber-800 rounded font-bold"
                          >
                            -
                          </button>
                          <span className="w-6 text-center font-bold text-slate-800">
                            {item.selectedNonAcc && item.orderNonAcc > 0 ? item.orderNonAcc : '—'}
                          </span>
                          <button
                            onClick={() => handleOrderQtyChange(item.id, 'orderNonAcc', 1)}
                            className="w-5 h-5 flex items-center justify-center bg-indigo-200 hover:bg-indigo-300 text-indigo-900 rounded font-bold"
                          >
                            +
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
  // Tabella Altre medicine (antibiotici, creme, gel, ecc.) con una sola colonna
  const renderAltreTable = (items: any[]) => (
    <div className="space-y-2">
      <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
        <span>🧴 Altre medicine</span>
        <span className="text-xs font-normal text-slate-500">({items.length})</span>
      </h3>

      {items.length === 0 ? (
        <p className="text-xs text-slate-400 italic py-2">Nessuna voce presente.</p>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left font-semibold text-slate-600">
                  <th className="px-3 py-2">Principio Attivo</th>
                  <th className="px-2 py-2">Dosaggio</th>
                  <th className="px-2 py-2">Nome Commerciale</th>
                  <th className="px-2 py-2 text-center">Giacenza</th>
                  <th className="px-2 py-2 text-center bg-teal-50/50 text-teal-800">targ. acc.</th>
                  <th className="px-2 py-2 text-center bg-teal-100/60 text-teal-900">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer font-semibold">
                      <input
                        type="checkbox"
                        checked={allAltreSelected}
                        onChange={() => handleToggleSelectGroup(altreList, 'selectedAcc', allAltreSelected)}
                        className="rounded border-teal-300 text-teal-600 focus:ring-teal-200 cursor-pointer"
                      />
                      Scatole da ordinare
                    </label>
                  </th>
                </tr>
              </thead>
              <tbody>
                {ORDINE_CATEGORIE_SPECIALI.map((cat) => {
                  const righe = items.filter((i) => categoriaSpeciale(i) === cat);
                  if (righe.length === 0) return null;
                  return (
                    <React.Fragment key={cat}>
                      <tr className="bg-slate-100">
                        <td colSpan={6} className="px-3 py-1.5 font-bold text-slate-700 uppercase tracking-wide">
                          {cat} ({righe.length})
                        </td>
                      </tr>
                      {righe.map((item) => (
                        <tr key={item.id} className="border-b border-slate-100 hover:bg-slate-50/80 transition-colors">
                          <td className="px-3 py-1.5 font-semibold text-slate-800">
                            <div>{item.active_ingredient}</div>
                            {item.isOrdered && (
                              <div className="mt-0.5 inline-flex items-center gap-1 rounded bg-sky-100 border border-sky-300 px-1.5 py-0.5 text-[10px] font-bold text-sky-800">
                                <ShoppingCart className="h-2.5 w-2.5" />
                                <span>
                                  In arrivo:
                                  {item.inOrderAcc > 0 ? ` acc ${item.inOrderAcc}` : ''}
                                  {item.inOrderAcc > 0 && item.inOrderNonAcc > 0 ? ' ·' : ''}
                                  {item.inOrderNonAcc > 0 ? ` non ${item.inOrderNonAcc}` : ''}
                                  {item.inOrderAcc === 0 && item.inOrderNonAcc === 0 ? ' sì' : ''}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleClearOrdered(item)}
                                  title="Togli stato In Ordine"
                                  className="ml-0.5 rounded hover:bg-sky-200 p-0.5 text-sky-900"
                                >
                                  <X className="h-2.5 w-2.5" />
                                </button>
                              </div>
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-slate-600">{item.dosage || '—'}</td>
                          <td className="px-2 py-1.5 text-slate-500">{item.commercial_name || '—'}</td>
                          <td className="px-2 py-1.5 text-center font-bold text-teal-700">{item.giacenza}</td>
                          <td className="px-2 py-1.5 text-center bg-teal-50/30">
                            <input
                              type="number"
                              min="0"
                              value={item.targAcc}
                              onChange={(e) => handleTargetLocalChange(item.id, 'targAcc', parseInt(e.target.value, 10) || 0)}
                              onBlur={(e) => handleTargetSave(item, 'targAcc', parseInt(e.target.value, 10) || 0)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  (e.target as HTMLInputElement).blur();
                                }
                              }}
                              className="w-12 text-center border border-teal-300 rounded px-1 py-0.5 text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-teal-500 bg-white"
                            />
                          </td>
                          <td className="px-2 py-1.5 bg-teal-50/40">
                            <div className="flex items-center justify-center gap-1.5">
                              <input
                                type="checkbox"
                                checked={item.selectedAcc}
                                onChange={() => handleToggleSelect(item.id, 'selectedAcc')}
                                className="rounded border-teal-300 text-teal-600 focus:ring-teal-200 cursor-pointer"
                              />
                              <button
                                onClick={() => handleOrderQtyChange(item.id, 'orderAcc', -1)}
                                className="w-5 h-5 flex items-center justify-center bg-amber-100 hover:bg-amber-200 text-amber-800 rounded font-bold"
                              >
                                -
                              </button>
                              <span className="w-6 text-center font-bold text-slate-800">
                                {item.selectedAcc && item.orderAcc > 0 ? item.orderAcc : '—'}
                              </span>
                              <button
                                onClick={() => handleOrderQtyChange(item.id, 'orderAcc', 1)}
                                className="w-5 h-5 flex items-center justify-center bg-teal-200 hover:bg-teal-300 text-teal-900 rounded font-bold"
                              >
                                +
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
  // Tabella Presidi (Invariata)
  const renderPresidiTable = (items: any[]) => (
    <div className="space-y-2">
      <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
        <span>🛡️ Presidi</span>
        <span className="text-xs font-normal text-slate-500">({items.length})</span>
      </h3>

      {items.length === 0 ? (
        <p className="text-xs text-slate-400 italic py-2">Nessun presidio presente.</p>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left font-semibold text-slate-600">
                  <th className="px-3 py-2">Nome Presidio</th>
                  <th className="px-2 py-2 text-center">Pezzi per scatola</th>
                  <th className="px-2 py-2 text-center">Giacenza</th>
                  <th className="px-2 py-2 text-center bg-teal-100/60 text-teal-900">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer font-semibold">
                      <input
                        type="checkbox"
                        checked={allPresidiSelected}
                        onChange={() => handleToggleSelectGroup(presidiList, 'selectedAcc', allPresidiSelected)}
                        className="rounded border-teal-300 text-teal-600 focus:ring-teal-200 cursor-pointer"
                      />
                      Scatole da ordinare
                    </label>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} className="border-b border-slate-100 hover:bg-slate-50/80 transition-colors">
                    <td className="px-3 py-1.5 font-semibold text-slate-800">{item.active_ingredient}</td>

                    <td className="px-2 py-1.5 text-center">
                      <input
                        type="number"
                        min="1"
                        value={item.pack_size}
                        onChange={(e) => handlePackSizeLocalChange(item.id, parseInt(e.target.value, 10) || 1)}
                        onBlur={(e) => handlePackSizeSave(item, parseInt(e.target.value, 10) || 1)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            (e.target as HTMLInputElement).blur();
                          }
                        }}
                        className="w-16 text-center border border-slate-300 rounded px-1 py-0.5 text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-teal-500 bg-white"
                      />
                    </td>

                    <td className="px-2 py-1.5 text-center font-bold text-teal-700">{item.giacenza}</td>

                    <td className="px-2 py-1.5 bg-teal-50/40">
                      <div className="flex items-center justify-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={item.selectedAcc}
                          onChange={() => handleToggleSelect(item.id, 'selectedAcc')}
                          className="rounded border-teal-300 text-teal-600 focus:ring-teal-200 cursor-pointer"
                        />
                        <button
                          onClick={() => handleOrderQtyChange(item.id, 'orderAcc', -1)}
                          className="w-5 h-5 flex items-center justify-center bg-amber-100 hover:bg-amber-200 text-amber-800 rounded font-bold"
                        >
                          -
                        </button>
                        <span className="w-6 text-center font-bold text-slate-800">
                          {item.selectedAcc && item.orderAcc > 0 ? item.orderAcc : '—'}
                        </span>
                        <button
                          onClick={() => handleOrderQtyChange(item.id, 'orderAcc', 1)}
                          className="w-5 h-5 flex items-center justify-center bg-teal-200 hover:bg-teal-300 text-teal-900 rounded font-bold"
                        >
                          +
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div>
                    <div className="flex items-center gap-3">
            {soloPresidi && onBack && (
              <button onClick={onBack} className="btn-secondary text-xs !py-2">
                ← Indietro
              </button>
            )}
            <h2 className="text-xl font-bold text-slate-900">
              {soloPresidi ? 'Ordini presidi' : 'Lista Ordine'}
            </h2>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 sm:w-64">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cerca farmaco o presidio..."
              className="input pl-9 text-xs"
            />
          </div>
          <button
            onClick={() => setShowAntibioticOnly((v) => !v)}
            className={`btn-secondary text-xs !py-2 whitespace-nowrap ${showAntibioticOnly ? 'bg-sky-50 border-sky-300 text-sky-700' : ''}`}
            aria-pressed={showAntibioticOnly}
          >
            <Pill className="h-3.5 w-3.5" />
            Solo Antibiotici
          </button>
          {!soloPresidi && (
            <button
              type="button"
              onClick={() => setShowUrgentOnly((v) => !v)}
              className={`btn-secondary text-xs !py-2 whitespace-nowrap ${showUrgentOnly ? 'bg-amber-100 border-amber-400 text-amber-900 font-bold' : ''}`}
              aria-pressed={showUrgentOnly}
              title="Mostra solo farmaci con 0-2 scatole o aggiunti a mano per urgenza"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              Solo Urgenze
            </button>
          )}
          {!soloPresidi && (
            <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
              {([
                { key: 'all', label: 'Tutti' },
                { key: 'acc', label: 'Solo ACC' },
                { key: 'non', label: 'Solo NON ACC' },
              ] as const).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => {
                    setOrderFilter(opt.key);
                    setConfirmOrderKind(null);
                  }}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                    orderFilter === opt.key
                      ? 'bg-teal-600 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
{saveError && (
  <div className="flex items-center gap-3 rounded-xl border border-red-200 bg-red-50 p-3">
    <p className="text-sm text-red-700 flex-1">{saveError}</p>
    <button onClick={() => setSaveError(null)} className="text-red-400 hover:text-red-600 text-sm">
      Chiudi
    </button>
  </div>
)}
          <button
            onClick={() => setShowOnlyToOrder((v) => !v)}
            className={`btn-secondary text-xs !py-2 ${showOnlyToOrder ? 'bg-teal-50 border-teal-300 text-teal-700' : ''}`}
          >
            {showOnlyToOrder ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            {showOnlyToOrder ? 'Mostra solo da ordinare' : 'Mostra tutti'}
          </button>

          <span className="bg-amber-100 text-amber-800 font-bold px-2.5 py-1.5 rounded-lg text-xs">
            {totalToOrderCount} {showUrgentOnly ? 'urgenze' : 'voci da ordinare'}
          </span>

                    {!soloPresidi && orderFilter !== 'non' && (
            <button
              onClick={() => handleMarkOrdered('acc')}
              className="btn-secondary text-xs !py-2 whitespace-nowrap"
              title="Segna come IN ORDINE i farmaci acc spuntati"
            >
              <ShoppingCart className="h-3.5 w-3.5" />
              Segna acc in ordine
            </button>
          )}
          {!soloPresidi && orderFilter !== 'acc' && (
            <button
              onClick={() => handleMarkOrdered('non')}
              className="btn-secondary text-xs !py-2 whitespace-nowrap"
              title="Segna come IN ORDINE i farmaci non acc spuntati"
            >
              <ShoppingCart className="h-3.5 w-3.5" />
              Segna non acc in ordine
            </button>
          )}
          <button onClick={handleExport} className="btn-primary text-xs !py-2">
            <Download className="h-3.5 w-3.5" />
            Esporta Excel Selezionati
          </button>
        </div>
      </div>

      {confirmOrderKind && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-300 bg-sky-50 p-4">
          <p className="text-sm font-semibold text-sky-900">
            Segnare {getItemsToMark(confirmOrderKind).length} farmaci come IN ORDINE ({confirmOrderKind === 'acc' ? 'acc' : 'non acc'})?
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmOrderKind(null)}
              disabled={markingOrder}
              className="btn-secondary text-xs !py-2"
            >
              Annulla
            </button>
            <button
              type="button"
              onClick={confirmMarkOrdered}
              disabled={markingOrder}
              className="btn-primary text-xs !py-2"
            >
              {markingOrder ? 'Salvataggio...' : 'Sì, segna in ordine'}
            </button>
          </div>
        </div>
      )}

      <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 space-y-1">
        <p className="font-semibold flex items-center gap-1.5">
          <span>🔍</span> La barra di ricerca trova sempre qualsiasi articolo presente a sistema.
        </p>
        <p>✉️ L'ordine è pronto da inviare a: <strong>farmaci.leresidenze@leresidenze.it</strong></p>
      </div>

      {/* Banner moderno per aprire la schermata a tutto schermo */}
      {!soloPresidi && (
        <div className="bg-gradient-to-r from-teal-50 via-emerald-50 to-teal-50 border border-teal-200/80 p-4 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-sm my-4">
          <div className="flex items-center gap-3">
            <span className="p-2.5 bg-teal-600 text-white rounded-xl shadow-sm">
              <Pill className="h-5 w-5" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <span>Fabbisogno Mensile Terapie (31 Giorni)</span>
                <span className="text-[10px] bg-teal-100 text-teal-800 font-extrabold px-2 py-0.5 rounded-full">
                  Schermo Intero
                </span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Calcolo avanzato diviso per Quota ACC e Quota NON ACC con dettaglio per ospite.
              </p>
            </div>
          </div>

          <button
            type="button"
            <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCompilaDaTerapie}
              disabled={compilingFromTerapie}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold rounded-xl shadow-sm transition-all whitespace-nowrap active:scale-95"
            >
              <RefreshCw className={`h-4 w-4 ${compilingFromTerapie ? 'animate-spin' : ''}`} />
              <span>{compilingFromTerapie ? 'Calcolo in corso...' : 'Compila da Terapie (31gg)'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowFabbisognoPage(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold rounded-xl shadow-sm transition-all whitespace-nowrap active:scale-95"
            >
              <span>Apri Fabbisogno a Tutto Schermo</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {!soloPresidi && terapieBanner && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-900">
          <span>{terapieBanner}</span>
          <button
            type="button"
            onClick={() => setTerapieBanner(null)}
            className="rounded p-0.5 text-emerald-700 hover:bg-emerald-100"
            title="Chiudi avviso"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Pagina dedicata a tutto schermo con pulsante flottante ← Torna a Ordini */}
      {showFabbisognoPage && (
        <FabbisognoTerapiePage 
          medications={medications} 
          onBack={() => setShowFabbisognoPage(false)} 
        />
      )}

                  {!soloPresidi && renderFarmaciTable(farmaciList)}
      {!soloPresidi && orderFilter !== 'non' && renderAltreTable(altreList)}
      {soloPresidi && renderPresidiTable(presidiList)}
    </div>
  );
}