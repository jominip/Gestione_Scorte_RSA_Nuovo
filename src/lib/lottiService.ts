import { supabaseDirect } from './supabase';

export type PianoCanonico = 'PT' | '1' | '2' | '3' | 'PL';
export type PianoOperativo = Exclude<PianoCanonico, 'PL'>;

export interface LottoScadenza {
  id: string | number;
  medication_id: string;
  piano: PianoCanonico;
  farmaco_nome: string;
  scadenza_iso: string; // YYYY-MM-DD
  scadenza_label: string | null;
  lotto: string | null;
  quantita: number;
  origine: string | null;
  data_carico: string | null;
  updated_at: string | null;
}

export type UrgenzaScadenza = 'scaduto' | 'entro_30_giorni' | 'entro_60_giorni' | 'ok';

export const PIANI_CANONICI: PianoCanonico[] = ['PT', '1', '2', '3', 'PL'];

export const FIELD_TO_PIANO: Record<string, PianoCanonico> = {
  qty_pt: 'PT',
  qty_1: '1',
  qty_2: '2',
  qty_3: '3',
  qty_pl: 'PL',
};

export const PIANO_TO_FIELD: Record<PianoCanonico, string> = {
  PT: 'qty_pt',
  '1': 'qty_1',
  '2': 'qty_2',
  '3': 'qty_3',
  PL: 'qty_pl',
};

const TABLE = 'lotti_scadenze';

function getDb(): any {
  if (!supabaseDirect) {
    throw new Error('Client Supabase diretto non inizializzato');
  }
  return supabaseDirect as any;
}

export function normalizzaPianoCanonico(piano: string | null | undefined): PianoCanonico | null {
  const p = String(piano ?? '').trim().toUpperCase();
  if (p === 'PT' || p === '1' || p === '2' || p === '3' || p === 'PL') {
    return p;
  }
  return null;
}

export function normalizzaLotto(lotto: string | null | undefined): string | null {
  const s = String(lotto ?? '').trim();
  return s.length > 0 ? s : null;
}

/**
 * Restituisce i giorni mancanti alla scadenza usando date locali (mezzanotte locale)
 * per evitare slittamenti di fuso orario.
 */
export function giorniAllaScadenza(scadenzaIso: string, refDate: Date = new Date()): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(scadenzaIso || '').trim());
  if (!match) return Number.POSITIVE_INFINITY;

  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);

  const expLocal = new Date(year, month, day);
  const todayLocal = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate());

  return Math.round((expLocal.getTime() - todayLocal.getTime()) / 86_400_000);
}

export function classificaUrgenza(scadenzaIso: string, refDate: Date = new Date()): UrgenzaScadenza {
  const gg = giorniAllaScadenza(scadenzaIso, refDate);
  if (gg < 0) return 'scaduto';
  if (gg <= 30) return 'entro_30_giorni';
  if (gg <= 60) return 'entro_60_giorni';
  return 'ok';
}

export function formatScadenzaItaliana(scadenzaIso: string, fallbackLabel?: string | null): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(scadenzaIso || '').trim());
  if (match) {
    return `${match[3]}/${match[2]}/${match[1]}`;
  }
  return fallbackLabel || scadenzaIso || '—';
}

/**
 * Carica tutti i lotti attivi (quantita > 0) ordinati FEFO (scadenza_iso ASC).
 */
export async function fetchTuttiLotti(): Promise<LottoScadenza[]> {
  if (!supabaseDirect) return [];
  const db = getDb();

  const { data, error } = await db
    .from(TABLE)
    .select('*')
    .gt('quantita', 0)
    .order('scadenza_iso', { ascending: true })
    .order('id', { ascending: true });

  if (error) throw error;
  return (data || []) as LottoScadenza[];
}

/**
 * Carica i lotti attivi per un singolo farmaco (tutti i piani o un piano specifico), ordinati FEFO.
 */
export async function fetchLottiPerFarmaco(
  medicationId: string,
  piano?: PianoCanonico
): Promise<LottoScadenza[]> {
  if (!supabaseDirect || !medicationId) return [];
  const db = getDb();

  let query = db
    .from(TABLE)
    .select('*')
    .eq('medication_id', String(medicationId))
    .gt('quantita', 0);

  if (piano) {
    query = query.eq('piano', piano);
  }

  const { data, error } = await query
    .order('scadenza_iso', { ascending: true })
    .order('id', { ascending: true });

  if (error) throw error;
  return (data || []) as LottoScadenza[];
}

/**
 * Regola di scarico per prelievi / rettifiche negative:
 * 1. senzaScadenza = max(0, giacenzaPrima - sommaLottiPiano)
 * 2. Scala prima da senzaScadenza
 * 3. L'eventuale eccedenza viene scalata dai lotti attivi in ordine scadenza_iso ASC (FEFO)
 * 4. A quantità 0 la riga lotto viene eliminata.
 */
export async function scaricaLottiFEFO(params: {
  medicationId: string;
  piano: PianoCanonico;
  quantitaDaScalare: number;
  giacenzaPrima: number;
}): Promise<void> {
  if (!supabaseDirect) return;

  const medicationId = String(params.medicationId || '').trim();
  const quantitaDaScalare = Math.max(0, Number(params.quantitaDaScalare) || 0);
  const giacenzaPrima = Math.max(0, Number(params.giacenzaPrima) || 0);

  if (!medicationId || quantitaDaScalare <= 0) return;

  const db = getDb();
  const lotti = await fetchLottiPerFarmaco(medicationId, params.piano);
  if (lotti.length === 0) return;

  const sommaLotti = lotti.reduce((acc, row) => acc + Math.max(0, Number(row.quantita) || 0), 0);
  const senzaScadenza = Math.max(0, giacenzaPrima - sommaLotti);

  let daScalareDaiLotti = Math.max(0, quantitaDaScalare - senzaScadenza);
  if (daScalareDaiLotti <= 0) return;

  for (const row of lotti) {
    if (daScalareDaiLotti <= 0) break;

    const qAttuale = Math.max(0, Number(row.quantita) || 0);
    if (qAttuale <= 0) continue;

    const preleva = Math.min(qAttuale, daScalareDaiLotti);
    const nuovaQuantita = qAttuale - preleva;
    daScalareDaiLotti -= preleva;

    if (nuovaQuantita <= 0) {
      const { error: delErr } = await db.from(TABLE).delete().eq('id', row.id);
      if (delErr) throw delErr;
    } else {
      const { error: updErr } = await db
        .from(TABLE)
        .update({ quantita: nuovaQuantita })
        .eq('id', row.id);
      if (updErr) throw updErr;
    }
  }
}

/**
 * Wrapper per adjust_qty su Appwrite: mappa qty_pt/qty_1/qty_2/qty_3/qty_pl -> PianoCanonico.
 * Ignora silenziosamente qty_mc.
 */
export async function scaricaLottiDaField(params: {
  medicationId: string;
  field: string;
  quantitaDaScalare: number;
  giacenzaPrima: number;
}): Promise<void> {
  const piano = FIELD_TO_PIANO[params.field];
  if (!piano) return;

  await scaricaLottiFEFO({
    medicationId: params.medicationId,
    piano,
    quantitaDaScalare: params.quantitaDaScalare,
    giacenzaPrima: params.giacenzaPrima,
  });
}

/**
 * Inserisce o effettua il merge di un lotto su (medication_id, piano, scadenza_iso, lotto).
 */
export async function aggiungiOMergiLotto(params: {
  medicationId: string;
  piano: PianoCanonico;
  farmacoNome: string;
  scadenzaIso: string;
  scadenzaLabel?: string | null;
  lotto?: string | null;
  quantita: number;
  origine?: string | null;
  dataCarico?: string | null;
}): Promise<void> {
  if (!supabaseDirect) return;
  const quantita = Math.max(0, Number(params.quantita) || 0);
  if (!params.medicationId || !params.scadenzaIso || quantita <= 0) return;

  const db = getDb();
  const lottoNorm = normalizzaLotto(params.lotto);

  const { data: candidati, error: selErr } = await db
    .from(TABLE)
    .select('*')
    .eq('medication_id', String(params.medicationId))
    .eq('piano', params.piano)
    .eq('scadenza_iso', params.scadenzaIso);

  if (selErr) throw selErr;

  const match = (candidati || []).find(
    (r: LottoScadenza) => normalizzaLotto(r.lotto) === lottoNorm
  ) as LottoScadenza | undefined;

  if (match) {
    const nuovaQuantita = (Number(match.quantita) || 0) + quantita;
    const { error: updErr } = await db
      .from(TABLE)
      .update({
        quantita: nuovaQuantita,
        farmaco_nome: params.farmacoNome || match.farmaco_nome,
        scadenza_label: params.scadenzaLabel ?? match.scadenza_label,
      })
      .eq('id', match.id);
    if (updErr) throw updErr;
    return;
  }

  const { error: insErr } = await db.from(TABLE).insert({
    medication_id: String(params.medicationId),
    piano: params.piano,
    farmaco_nome: params.farmacoNome,
    scadenza_iso: params.scadenzaIso,
    scadenza_label: params.scadenzaLabel ?? formatScadenzaItaliana(params.scadenzaIso),
    lotto: lottoNorm,
    quantita,
    origine: params.origine ?? 'MANUALE',
    data_carico: params.dataCarico ?? new Date().toISOString().slice(0, 10),
  });
  if (insErr) throw insErr;
}

/**
 * Trasferimento manuale PL -> Piano (Opzione A):
 * sposta prima i lotti in PL con scadenza più vicina (FEFO),
 * poi l'eventuale eccedenza resta giacenza senza scadenza.
 */
export async function trasferisciLottiPLaPiano(params: {
  medicationId: string;
  destPiano: PianoOperativo;
  quantita: number;
  farmacoNome?: string;
}): Promise<void> {
  if (!supabaseDirect) return;

  const medicationId = String(params.medicationId || '').trim();
  const quantita = Math.max(0, Number(params.quantita) || 0);
  if (!medicationId || quantita <= 0) return;

  const db = getDb();
  const lottiPL = await fetchLottiPerFarmaco(medicationId, 'PL');
  if (lottiPL.length === 0) return;

  let daSpostare = quantita;

  for (const rowPL of lottiPL) {
    if (daSpostare <= 0) break;

    const qPL = Math.max(0, Number(rowPL.quantita) || 0);
    if (qPL <= 0) continue;

    const sposta = Math.min(qPL, daSpostare);
    const residuoPL = qPL - sposta;
    daSpostare -= sposta;

    const lottoNorm = normalizzaLotto(rowPL.lotto);

    // Verifica se nel piano di destinazione esiste già un lotto identico
    const { data: candidatiDest, error: selErr } = await db
      .from(TABLE)
      .select('*')
      .eq('medication_id', medicationId)
      .eq('piano', params.destPiano)
      .eq('scadenza_iso', rowPL.scadenza_iso);

    if (selErr) throw selErr;

    const existingDest = (candidatiDest || []).find(
      (r: LottoScadenza) => normalizzaLotto(r.lotto) === lottoNorm
    ) as LottoScadenza | undefined;

    if (existingDest) {
      const { error: updDestErr } = await db
        .from(TABLE)
        .update({
          quantita: (Number(existingDest.quantita) || 0) + sposta,
          farmaco_nome: params.farmacoNome || existingDest.farmaco_nome,
        })
        .eq('id', existingDest.id);
      if (updDestErr) throw updDestErr;

      if (residuoPL <= 0) {
        const { error: delPlErr } = await db.from(TABLE).delete().eq('id', rowPL.id);
        if (delPlErr) throw delPlErr;
      } else {
        const { error: updPlErr } = await db
          .from(TABLE)
          .update({ quantita: residuoPL })
          .eq('id', rowPL.id);
        if (updPlErr) throw updPlErr;
      }
    } else if (residuoPL <= 0) {
      // Spostamento integrale della riga su piano destinazione
      const { error: moveErr } = await db
        .from(TABLE)
        .update({
          piano: params.destPiano,
          farmaco_nome: params.farmacoNome || rowPL.farmaco_nome,
        })
        .eq('id', rowPL.id);
      if (moveErr) throw moveErr;
    } else {
      // Spostamento parziale: riduci PL e crea nuova riga nel piano destinazione
      const { error: updPlErr } = await db
        .from(TABLE)
        .update({ quantita: residuoPL })
        .eq('id', rowPL.id);
      if (updPlErr) throw updPlErr;

      const { error: insDestErr } = await db.from(TABLE).insert({
        medication_id: medicationId,
        piano: params.destPiano,
        farmaco_nome: params.farmacoNome || rowPL.farmaco_nome,
        scadenza_iso: rowPL.scadenza_iso,
        scadenza_label: rowPL.scadenza_label,
        lotto: lottoNorm,
        quantita: sposta,
        origine: rowPL.origine || 'TRASFERIMENTO_PL',
        data_carico: rowPL.data_carico,
      });
      if (insDestErr) throw insDestErr;
    }
  }
}

/**
 * Elimina un singolo lotto per ID (es. smaltimento/correzione da ScadenzeTab).
 */
export async function eliminaLottoById(id: string | number): Promise<void> {
  if (!supabaseDirect) return;
  const db = getDb();
  const { error } = await db.from(TABLE).delete().eq('id', id);
  if (error) throw error;
}

/**
 * Rimuove tutti i lotti associati a un farmaco (usato su eliminazione o spostamento in Non in uso).
 * Restituisce i lotti rimossi ordinati FEFO così il chiamante può eventualmente trasferirli in farmaci_non_in_uso.scadenze.
 */
export async function rimuoviLottiPerFarmaco(medicationId: string): Promise<LottoScadenza[]> {
  if (!supabaseDirect || !medicationId) return [];

  const lotti = await fetchLottiPerFarmaco(medicationId);
  if (lotti.length === 0) return [];

  const db = getDb();
  const { error } = await db
    .from(TABLE)
    .delete()
    .eq('medication_id', String(medicationId));

  if (error) throw error;
  return lotti;
}