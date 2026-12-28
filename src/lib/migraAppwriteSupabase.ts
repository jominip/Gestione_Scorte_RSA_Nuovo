import { appwriteSupabase } from '@/lib/appwrite';
import { supabaseDirect } from '@/lib/supabase';

export interface EsitoMigrazioneSupabase {
  ok: boolean;
  messaggi: string[];
  medicationsMigrati: number;
  medicationsRimossiObsoleti: number;
  lottiRiallineati: number;
  nonInUsoMigrati: number;
  sezioniMigrate: number;
  eliminatiMigrati: number;
  prelieviAggiunti: number;
  segnalazioniAggiunte: number;
  errore?: string;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function creaUuidDeterministico(seed: string): string {
  const hashPart = (input: string, init: number): string => {
    let h = init >>> 0;
    for (let i = 0; i < input.length; i++) {
      h ^= input.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  };
  const p1 = hashPart(`a:${seed}`, 0x811c9dc5);
  const p2 = hashPart(`b:${seed}`, 0x01000193);
  const p3 = hashPart(`c:${seed}`, 0x9e3779b9);
  const p4 = hashPart(`d:${seed}`, 0x85ebca6b);
  const hex32 = `${p1}${p2}${p3}${p4}`;
  return `${hex32.slice(0, 8)}-${hex32.slice(8, 12)}-4${hex32.slice(13, 16)}-8${hex32.slice(17, 20)}-${hex32.slice(20, 32)}`;
}

function chiaveNaturaleMed(m: Record<string, any>): string {
  return [
    String(m.category || 'farmaco').trim().toLowerCase(),
    String(m.active_ingredient || '').trim().toLowerCase(),
    String(m.dosage || '').trim().toLowerCase(),
    String(m.item_type || 'Compresse').trim().toLowerCase(),
  ].join('|');
}

export async function migraAppwriteSuSupabase(
  onProgress?: (msg: string) => void
): Promise<EsitoMigrazioneSupabase> {
  const log: string[] = [];
  const registra = (msg: string) => {
    log.push(msg);
    if (onProgress) onProgress(msg);
  };

  let medicationsMigrati = 0;
  let medicationsRimossiObsoleti = 0;
  let lottiRiallineati = 0;
  let nonInUsoMigrati = 0;
  let sezioniMigrate = 0;
  let eliminatiMigrati = 0;
  let prelieviAggiunti = 0;
  let segnalazioniAggiunte = 0;

  try {
    registra('1/6 Lettura sola-lettura di medications da Appwrite...');
    const { data: appMedsRaw, error: appMedsErr } = await appwriteSupabase
      .from('medications')
      .select('*');

    if (appMedsErr) {
      throw new Error(`Errore lettura Appwrite medications: ${appMedsErr.message}`);
    }
    const appMeds = Array.isArray(appMedsRaw) ? appMedsRaw : [];
    if (appMeds.length === 0) {
      throw new Error(
        'Blocco sicurezza: Appwrite ha restituito 0 farmaci. Operazione annullata.'
      );
    }
    registra(`Trovati ${appMeds.length} farmaci/presidi su Appwrite.`);

    registra('2/6 Lettura stato attuale di Supabase (medications e lotti)...');
    const { data: supaMedsRaw, error: supaMedsErr } = await supabaseDirect
      .from('medications')
      .select('*');
    if (supaMedsErr) {
      throw new Error(`Errore lettura Supabase medications: ${supaMedsErr.message}`);
    }
    const supaMeds = Array.isArray(supaMedsRaw) ? supaMedsRaw : [];

    const supaByNatKey = new Map<string, Record<string, any>>();
    for (const sm of supaMeds) {
      const k = chiaveNaturaleMed(sm);
      if (!supaByNatKey.has(k)) {
        supaByNatKey.set(k, sm);
      }
    }

    const idMap = new Map<string, string>(); // oldAppwriteId -> targetSupabaseUuid
    const validTargetIds = new Set<string>();
    const payloads: Record<string, any>[] = [];

    for (const m of appMeds) {
      const oldId = String(m.id || '').trim();
      let targetId = '';

      if (UUID_REGEX.test(oldId)) {
        targetId = oldId.toLowerCase();
      } else {
        const esistente = supaByNatKey.get(chiaveNaturaleMed(m));
        if (esistente && UUID_REGEX.test(String(esistente.id || ''))) {
          targetId = String(esistente.id).toLowerCase();
        } else {
          targetId = creaUuidDeterministico(oldId || chiaveNaturaleMed(m));
        }
        if (oldId && oldId !== targetId) {
          idMap.set(oldId, targetId);
        }
      }

      if (validTargetIds.has(targetId)) {
        targetId = creaUuidDeterministico(`${oldId}_${validTargetIds.size}`);
        if (oldId) idMap.set(oldId, targetId);
      }
      validTargetIds.add(targetId);

      const rowPayload: Record<string, any> = {
        id: targetId,
        active_ingredient: String(m.active_ingredient || '').trim() || 'Senza nome',
        dosage: m.dosage ?? '—',
        item_type: m.item_type ?? 'Compresse',
        commercial_name: m.commercial_name ?? '—',
        pack_size: Number(m.pack_size) || 1,
        qty_mc: Number(m.qty_mc) || 0,
        qty_pt: Number(m.qty_pt) || 0,
        qty_1: Number(m.qty_1) || 0,
        qty_2: Number(m.qty_2) || 0,
        qty_3: Number(m.qty_3) || 0,
        qty_pl: Number(m.qty_pl) || 0,
        category: m.category || 'farmaco',
        hidden: Boolean(m.hidden),
        targ_acc: m.targ_acc ?? 0,
        targ_non_acc: m.targ_non_acc ?? 0,
        order_qty: m.order_qty ?? 0,
        is_ordered: Boolean(m.is_ordered),
        ordered_acc: m.ordered_acc ?? 0,
        ordered_non_acc: m.ordered_non_acc ?? 0,
        section: m.section ?? null,
        prontuario_key: m.prontuario_key ?? null,
        updated_at: m.updated_at || new Date().toISOString(),
      };
      if (m.created_at) {
        rowPayload.created_at = m.created_at;
      }

      payloads.push(rowPayload);
    }

    registra(`3/6 Scrittura di ${payloads.length} voci su Supabase medications...`);
    for (let i = 0; i < payloads.length; i += 50) {
      const batch = payloads.slice(i, i + 50);
      const { error: upsErr } = await supabaseDirect
        .from('medications')
        .upsert(batch, { onConflict: 'id' });
      if (upsErr) {
        throw new Error(`Errore upsert medications batch ${i}: ${upsErr.message}`);
      }
      medicationsMigrati += batch.length;
    }

    // Riallineamento eventuali lotti FEFO legati a nuovi ID Appwrite non-UUID
    if (idMap.size > 0) {
      for (const [oldId, newUuid] of idMap.entries()) {
        const { data: updatedLotti, error: lottiErr } = await supabaseDirect
          .from('lotti_scadenze')
          .update({ medication_id: newUuid })
          .eq('medication_id', oldId)
          .select('id');
        if (!lottiErr && Array.isArray(updatedLotti)) {
          lottiRiallineati += updatedLotti.length;
        }
      }
    }

    // Pulizia voci obsolete su Supabase non più presenti su Appwrite (solo se prive di lotti)
    const { data: lottiRaw } = await supabaseDirect
      .from('lotti_scadenze')
      .select('medication_id');
    const medConLotti = new Set(
      (Array.isArray(lottiRaw) ? lottiRaw : []).map((l: any) =>
        String(l.medication_id || '').toLowerCase()
      )
    );

    const obsoleti = supaMeds.filter(
      (sm: any) => !validTargetIds.has(String(sm.id || '').toLowerCase())
    );
    for (const obs of obsoleti) {
      const obsId = String(obs.id || '').toLowerCase();
      if (!medConLotti.has(obsId)) {
        const { error: delErr } = await supabaseDirect
          .from('medications')
          .delete()
          .eq('id', obs.id);
        if (!delErr) {
          medicationsRimossiObsoleti += 1;
        }
      } else {
        await supabaseDirect
          .from('medications')
          .update({ hidden: true })
          .eq('id', obs.id);
      }
    }

    // 4/6: farmaci_non_in_uso
    registra('4/6 Allineamento farmaci_non_in_uso...');
    const { data: appNonInUsoRaw, error: appNiuErr } = await appwriteSupabase
      .from('farmaci_non_in_uso')
      .select('*');
    if (appNiuErr) {
      throw new Error(`Errore lettura farmaci_non_in_uso Appwrite: ${appNiuErr.message}`);
    }
    const appNonInUso = Array.isArray(appNonInUsoRaw) ? appNonInUsoRaw : [];

    const { data: supaNiuRaw, error: supaNiuErr } = await supabaseDirect
      .from('farmaci_non_in_uso')
      .select('*');
    if (supaNiuErr) {
      throw new Error(`Errore lettura farmaci_non_in_uso Supabase: ${supaNiuErr.message}`);
    }
    const supaNiu = Array.isArray(supaNiuRaw) ? supaNiuRaw : [];

    const keyNiu = (r: any) =>
      `${String(r.principio_attivo || '').trim().toLowerCase()}|${String(r.dosaggio || '').trim().toLowerCase()}|${String(r.tipo || '').trim().toLowerCase()}`;

    const supaNiuMap = new Map<string, any>();
    for (const r of supaNiu) supaNiuMap.set(keyNiu(r), r);

    const appNiuKeys = new Set<string>();
    for (const item of appNonInUso) {
      const k = keyNiu(item);
      appNiuKeys.add(k);
      const esistente = supaNiuMap.get(k);
      const payload = {
        principio_attivo: item.principio_attivo,
        dosaggio: item.dosaggio ?? null,
        tipo: item.tipo ?? null,
        nome_commerciale: item.nome_commerciale ?? null,
        quantita: Number(item.quantita) || 0,
        scadenze: Array.isArray(item.scadenze) ? item.scadenze : [],
        updated_at: item.updated_at || new Date().toISOString(),
      };
      if (esistente) {
        const { error: uErr } = await supabaseDirect
          .from('farmaci_non_in_uso')
          .update(payload)
          .eq('id', esistente.id);
        if (uErr) throw new Error(`Errore update farmaci_non_in_uso: ${uErr.message}`);
      } else {
        const { error: iErr } = await supabaseDirect
          .from('farmaci_non_in_uso')
          .insert(payload);
        if (iErr) throw new Error(`Errore insert farmaci_non_in_uso: ${iErr.message}`);
      }
      nonInUsoMigrati += 1;
    }

    for (const r of supaNiu) {
      if (!appNiuKeys.has(keyNiu(r))) {
        await supabaseDirect.from('farmaci_non_in_uso').delete().eq('id', r.id);
      }
    }

    // 5/6: sezioni_presidi e prontuario_eliminati
    registra('5/6 Allineamento sezioni_presidi e prontuario_eliminati...');
    const { data: appSezRaw } = await appwriteSupabase.from('sezioni_presidi').select('*');
    const appSez = Array.isArray(appSezRaw) ? appSezRaw : [];
    const { data: supaSezRaw } = await supabaseDirect.from('sezioni_presidi').select('*');
    const supaSezByChiave = new Map<string, any>();
    for (const s of Array.isArray(supaSezRaw) ? supaSezRaw : []) {
      if (s.chiave) supaSezByChiave.set(String(s.chiave), s);
    }
    for (const s of appSez) {
      if (!s.chiave) continue;
      const esistente = supaSezByChiave.get(String(s.chiave));
      const row = {
        chiave: String(s.chiave),
        nome: String(s.nome || s.chiave),
        ordine: s.ordine ?? null,
        custom: Boolean(s.custom),
      };
      if (esistente) {
        await supabaseDirect.from('sezioni_presidi').update(row).eq('id', esistente.id);
      } else {
        await supabaseDirect.from('sezioni_presidi').insert(row);
      }
      sezioniMigrate += 1;
    }

    const { data: appElimRaw } = await appwriteSupabase.from('prontuario_eliminati').select('*');
    const appElim = Array.isArray(appElimRaw) ? appElimRaw : [];
    const { data: supaElimRaw } = await supabaseDirect.from('prontuario_eliminati').select('*');
    const supaElimSet = new Set(
      (Array.isArray(supaElimRaw) ? supaElimRaw : []).map((e: any) => String(e.chiave || ''))
    );
    for (const e of appElim) {
      const ch = String(e.chiave || '').trim();
      if (!ch || supaElimSet.has(ch)) continue;
      await supabaseDirect.from('prontuario_eliminati').insert({ chiave: ch });
      eliminatiMigrati += 1;
    }

    // 6/6: prelievi_log e prelievi_segnalazioni
    registra('6/6 Allineamento prelievi_log e prelievi_segnalazioni...');
    const { data: appPrelRaw } = await appwriteSupabase.from('prelievi_log').select('*');
    const appPrel = Array.isArray(appPrelRaw) ? appPrelRaw : [];
    const { data: supaPrelRaw } = await supabaseDirect.from('prelievi_log').select('*');
    const supaPrel = Array.isArray(supaPrelRaw) ? supaPrelRaw : [];

    const sigPrel = (r: any) =>
      `${String(r.created_at || '').slice(0, 19)}|${String(r.collega || '').trim()}|${String(r.piano || '').trim()}|${Number(r.scatole) || 0}|${String(r.farmaco || '').trim()}`;

    const supaPrelMap = new Map<string, any>();
    for (const sp of supaPrel) supaPrelMap.set(sigPrel(sp), sp);

    for (const ap of appPrel) {
      const sig = sigPrel(ap);
      const esistente = supaPrelMap.get(sig);
      const rawMedId = String(ap.medication_id || '');
      const mappedMedId = idMap.get(rawMedId) || rawMedId;
      if (esistente) {
        if (Boolean(esistente.visto) !== Boolean(ap.visto)) {
          await supabaseDirect
            .from('prelievi_log')
            .update({ visto: Boolean(ap.visto) })
            .eq('id', esistente.id);
        }
      } else {
        const { error: pErr } = await supabaseDirect.from('prelievi_log').insert({
          created_at: ap.created_at || new Date().toISOString(),
          collega: ap.collega,
          medication_id: mappedMedId || null,
          farmaco: ap.farmaco ?? null,
          piano: ap.piano,
          scatole: Number(ap.scatole) || 1,
          visto: Boolean(ap.visto),
        });
        if (!pErr) prelieviAggiunti += 1;
      }
    }

    const { data: appSegnRaw } = await appwriteSupabase.from('prelievi_segnalazioni').select('*');
    const appSegn = Array.isArray(appSegnRaw) ? appSegnRaw : [];
    const { data: supaSegnRaw } = await supabaseDirect.from('prelievi_segnalazioni').select('*');
    const supaSegn = Array.isArray(supaSegnRaw) ? supaSegnRaw : [];

    const sigSegn = (r: any) =>
      `${String(r.created_at || '').slice(0, 19)}|${String(r.collega || '').trim()}|${String(r.errore || '').trim()}`;

    const supaSegnMap = new Map<string, any>();
    for (const ss of supaSegn) supaSegnMap.set(sigSegn(ss), ss);

    for (const as of appSegn) {
      const sig = sigSegn(as);
      const esistente = supaSegnMap.get(sig);
      if (esistente) {
        if (Boolean(esistente.vista) !== Boolean(as.vista)) {
          await supabaseDirect
            .from('prelievi_segnalazioni')
            .update({ vista: Boolean(as.vista) })
            .eq('id', esistente.id);
        }
      } else {
        const { error: sErr } = await supabaseDirect.from('prelievi_segnalazioni').insert({
          created_at: as.created_at || new Date().toISOString(),
          collega: as.collega,
          farmaco: as.farmaco ?? null,
          piano: as.piano ?? null,
          scatole: as.scatole ?? null,
          errore: as.errore,
          vista: Boolean(as.vista),
        });
        if (!sErr) segnalazioniAggiunte += 1;
      }
    }

    registra('Allineamento completato con successo al 100%!');
    return {
      ok: true,
      messaggi: log,
      medicationsMigrati,
      medicationsRimossiObsoleti,
      lottiRiallineati,
      nonInUsoMigrati,
      sezioniMigrate,
      eliminatiMigrati,
      prelieviAggiunti,
      segnalazioniAggiunte,
    };
  } catch (err: any) {
    const msg = err instanceof Error ? err.message : String(err);
    registra(`ERRORE: ${msg}`);
    return {
      ok: false,
      messaggi: log,
      medicationsMigrati,
      medicationsRimossiObsoleti,
      lottiRiallineati,
      nonInUsoMigrati,
      sezioniMigrate,
      eliminatiMigrati,
      prelieviAggiunti,
      segnalazioniAggiunte,
      errore: msg,
    };
  }
}