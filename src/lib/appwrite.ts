import { Client, TablesDB, ID, Query } from 'appwrite';
import { normalizzaPianoCanonico, scaricaLottiDaField, scaricaLottiFEFO } from './lottiService';

const APPWRITE_ENDPOINT = 'https://fra.cloud.appwrite.io/v1';
const APPWRITE_PROJECT_ID = '6b0bedff0014424373f6';
const APPWRITE_DATABASE_ID = '6b0c12b500255e590f6e';

const client = new Client()
  .setEndpoint(APPWRITE_ENDPOINT)
  .setProject(APPWRITE_PROJECT_ID);

const tablesDB = new TablesDB(client);

type Filter = { col: string; val: any };
type OrderBy = { col: string; ascending: boolean } | null;

const SYSTEM_KEYS = new Set([
  'id',
  '$id',
  '$createdAt',
  '$updatedAt',
  '$permissions',
  '$collectionId',
  '$databaseId',
  '$tableId',
  '$sequence',
]);

function mapRow(table: string, row: any): any {
  if (!row) return row;
  const out: any = {};
  for (const [k, v] of Object.entries(row)) {
    if (!k.startsWith('$')) out[k] = v;
  }

  if (table === 'prelievi_log' || table === 'prelievi_segnalazioni') {
    out.id = typeof row.id === 'number' ? row.id : Number(row.$id);
  } else {
    out.id = row.$id;
  }

  if (out.created_at === undefined && row.$createdAt !== undefined) {
    out.created_at = row.$createdAt;
  }
  if (out.updated_at === undefined && row.$updatedAt !== undefined) {
    out.updated_at = row.$updatedAt;
  }

  if (table === 'farmaci_non_in_uso') {
    if (typeof out.scadenze === 'string') {
      try {
        out.scadenze = JSON.parse(out.scadenze);
      } catch {
        out.scadenze = [];
      }
    }
    if (!Array.isArray(out.scadenze)) {
      out.scadenze = [];
    }
  }

  return out;
}

const hasIntId = (table: string) =>
  table === 'prelievi_log' || table === 'prelievi_segnalazioni';

function prepareData(table: string, payload: Record<string, any>, isInsert: boolean): Record<string, any> {
  const data: Record<string, any> = {};
  for (const [k, v] of Object.entries(payload || {})) {
    if (SYSTEM_KEYS.has(k)) {
      if (hasIntId(table) && k === 'id') {
        data.id = v;
      }
      continue;
    }
    data[k] = v;
  }

  if (table === 'farmaci_non_in_uso' && data.scadenze !== undefined) {
    data.scadenze = JSON.stringify(Array.isArray(data.scadenze) ? data.scadenze : []);
  }

  const nowIso = new Date().toISOString();
  if (isInsert) {
    if (table === 'medications') {
      if (!data.created_at) data.created_at = nowIso;
      if (!data.updated_at) data.updated_at = nowIso;
    } else if (table === 'farmaci_non_in_uso') {
      if (!data.updated_at) data.updated_at = nowIso;
    } else if (table === 'medication_log' || table === 'prelievi_segnalazioni') {
      if (!data.created_at) data.created_at = nowIso;
    }
  }

  return data;
}

function compareValues(a: any, b: any, ascending: boolean): number {
  const dir = ascending ? 1 : -1;
  if (a == null && b == null) return 0;
  if (a == null) return -1 * dir;
  if (b == null) return 1 * dir;
  if (typeof a === 'number' && typeof b === 'number') return (a - b) * dir;
  return String(a).localeCompare(String(b), 'it') * dir;
}

function applyInMemory(
  table: string,
  rows: any[],
  filters: Filter[],
  orderBy: OrderBy,
  limitVal: number | null
): any[] {
  let result = rows.map((r) => mapRow(table, r));

  for (const f of filters) {
    result = result.filter((r) => {
      if (f.col === 'id') {
        return String(r.id) === String(f.val);
      }
      return r[f.col] === f.val;
    });
  }

  if (orderBy) {
    result.sort((a, b) => compareValues(a[orderBy.col], b[orderBy.col], orderBy.ascending));
  }

  if (limitVal !== null && limitVal > 0) {
    result = result.slice(0, limitVal);
  }

  return result;
}

async function listRawPaginated(
  table: string,
  baseQueries: string[],
  maxLimit: number | null
): Promise<any[]> {
  const all: any[] = [];
  let offset = 0;

  while (true) {
    const remaining = maxLimit !== null ? maxLimit - all.length : 100;
    if (remaining <= 0) break;
    const batch = Math.min(100, remaining);

    const queries = [...baseQueries, Query.limit(batch), Query.offset(offset)];
    const res = await tablesDB.listRows({
      databaseId: APPWRITE_DATABASE_ID,
      tableId: table,
      queries,
    });

    const rows = res.rows || [];
    all.push(...rows);
    if (rows.length < batch) break;
    offset += rows.length;
  }

  return all;
}

async function listRowsMatching(
  table: string,
  filters: Filter[],
  orderBy: OrderBy,
  limitVal: number | null
): Promise<any[]> {
  const queries: string[] = [];

  for (const f of filters) {
    const col = f.col === 'id' && !hasIntId(table) ? '$id' : f.col;
    const val = f.col === 'id' && !hasIntId(table) ? String(f.val) : f.val;
    queries.push(Query.equal(col, val));
  }

  if (orderBy) {
    const col = orderBy.col === 'id' && !hasIntId(table) ? '$id' : orderBy.col;
    queries.push(orderBy.ascending ? Query.orderAsc(col) : Query.orderDesc(col));
  }

  try {
    const rows = await listRawPaginated(table, queries, limitVal);
    return rows.map((r) => mapRow(table, r));
  } catch (err: any) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('index') || msg.includes('query') || err?.code === 400) {
      const allRows = await listRawPaginated(table, [], null);
      return applyInMemory(table, allRows, filters, orderBy, limitVal);
    }
    throw err;
  }
}

async function findRawRows(table: string, filters: Filter[]): Promise<any[]> {
  const queries: string[] = [];
  for (const f of filters) {
    const col = f.col === 'id' && !hasIntId(table) ? '$id' : f.col;
    const val = f.col === 'id' && !hasIntId(table) ? String(f.val) : f.val;
    queries.push(Query.equal(col, val));
  }

  try {
    return await listRawPaginated(table, queries, null);
  } catch (err: any) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('index') || msg.includes('query') || err?.code === 400) {
      const allRows = await listRawPaginated(table, [], null);
      return allRows.filter((r) =>
        filters.every((f) => {
          if (f.col === 'id') {
            return String(r.$id) === String(f.val) || (r.id !== undefined && String(r.id) === String(f.val));
          }
          return r[f.col] === f.val;
        })
      );
    }
    throw err;
  }
}

async function nextSeqId(table: 'prelievi_log' | 'prelievi_segnalazioni'): Promise<number> {
  try {
    const res = await tablesDB.listRows({
      databaseId: APPWRITE_DATABASE_ID,
      tableId: table,
      queries: [Query.orderDesc('id'), Query.limit(1)],
    });
    const top = res.rows?.[0];
    if (top && typeof top.id === 'number') return top.id + 1;
  } catch {
    // fallback sotto
  }
  const all = await listRawPaginated(table, [], null);
  let maxId = 0;
  for (const r of all) {
    const n = typeof r.id === 'number' ? r.id : Number(r.$id) || 0;
    if (n > maxId) maxId = n;
  }
  return maxId + 1;
}

class AppwriteQueryBuilder implements PromiseLike<{ data: any; error: any }> {
  private table: string;
  private op: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
  private payload: any = null;
  private filters: Filter[] = [];
  private orderBy: OrderBy = null;
  private limitVal: number | null = null;
  private singleRow = false;
  private returnRows = false;

  constructor(table: string) {
    this.table = table;
  }

  select(_columns?: string): this {
    this.returnRows = true;
    return this;
  }

  insert(values: Record<string, any> | Record<string, any>[]): this {
    this.op = 'insert';
    this.payload = values;
    return this;
  }

  update(values: Record<string, any>): this {
    this.op = 'update';
    this.payload = values;
    return this;
  }

  upsert(values: Record<string, any> | Record<string, any>[]): this {
    this.op = 'upsert';
    this.payload = values;
    return this;
  }

  delete(): this {
    this.op = 'delete';
    return this;
  }

  eq(col: string, val: any): this {
    this.filters.push({ col, val });
    return this;
  }

  order(col: string, opts?: { ascending?: boolean }): this {
    this.orderBy = { col, ascending: opts?.ascending !== false };
    return this;
  }

  limit(n: number): this {
    this.limitVal = n;
    return this;
  }

  single(): this {
    this.singleRow = true;
    return this;
  }

  then<TResult1 = { data: any; error: any }, TResult2 = never>(
    onfulfilled?: ((value: { data: any; error: any }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }

  private async execute(): Promise<{ data: any; error: any }> {
    try {
      if (this.op === 'select') {
        if (this.filters.length === 1 && this.filters[0].col === 'id' && this.table !== 'prelievi_log') {
          try {
            const row = await tablesDB.getRow({
              databaseId: APPWRITE_DATABASE_ID,
              tableId: this.table,
              rowId: String(this.filters[0].val),
            });
            const mapped = mapRow(this.table, row);
            return { data: this.singleRow ? mapped : [mapped], error: null };
          } catch (err: any) {
            if (err?.code === 404) return { data: this.singleRow ? null : [], error: null };
            throw err;
          }
        }

        const rows = await listRowsMatching(this.table, this.filters, this.orderBy, this.limitVal);
        return { data: this.singleRow ? rows[0] ?? null : rows, error: null };
      }

      if (this.op === 'insert') {
        const items = Array.isArray(this.payload) ? this.payload : [this.payload];
        const inserted: any[] = [];
        for (const item of items) {
          const data = prepareData(this.table, item, true);
          let rowId = ID.unique();
          if (this.table === 'prelievi_log' || this.table === 'prelievi_segnalazioni') {
            const nextId = typeof data.id === 'number' ? data.id : await nextSeqId(this.table);
            data.id = nextId;
            rowId = String(nextId);
          }
          const created = await tablesDB.createRow({
            databaseId: APPWRITE_DATABASE_ID,
            tableId: this.table,
            rowId,
            data,
          });
          inserted.push(mapRow(this.table, created));
        }
        return { data: this.singleRow ? inserted[0] ?? null : inserted, error: null };
      }

      if (this.op === 'upsert') {
        const items = Array.isArray(this.payload) ? this.payload : [this.payload];
        const saved: any[] = [];
        for (const item of items) {
          let existing: any = null;
          if ((this.table === 'sezioni_presidi' || this.table === 'prontuario_eliminati') && item.chiave) {
            const matches = await findRawRows(this.table, [{ col: 'chiave', val: item.chiave }]);
            existing = matches[0] ?? null;
          } else if (item.id && this.table !== 'prelievi_log') {
            try {
              existing = await tablesDB.getRow({
                databaseId: APPWRITE_DATABASE_ID,
                tableId: this.table,
                rowId: String(item.id),
              });
            } catch {
              existing = null;
            }
          }

          if (existing) {
            const data = prepareData(this.table, item, false);
            const updated = await tablesDB.updateRow({
              databaseId: APPWRITE_DATABASE_ID,
              tableId: this.table,
              rowId: existing.$id,
              data,
            });
            saved.push(mapRow(this.table, updated));
          } else {
            const data = prepareData(this.table, item, true);
            const created = await tablesDB.createRow({
              databaseId: APPWRITE_DATABASE_ID,
              tableId: this.table,
              rowId: ID.unique(),
              data,
            });
            saved.push(mapRow(this.table, created));
          }
        }
        return { data: this.singleRow ? saved[0] ?? null : saved, error: null };
      }

      if (this.op === 'update') {
        const data = prepareData(this.table, this.payload, false);

        if (this.filters.length === 1 && this.filters[0].col === 'id' && this.table !== 'prelievi_log') {
          try {
            const updated = await tablesDB.updateRow({
              databaseId: APPWRITE_DATABASE_ID,
              tableId: this.table,
              rowId: String(this.filters[0].val),
              data,
            });
            const mapped = mapRow(this.table, updated);
            return { data: this.singleRow ? mapped : [mapped], error: null };
          } catch (err: any) {
            if (err?.code === 404) return { data: this.singleRow ? null : [], error: null };
            throw err;
          }
        }

        const matches = await findRawRows(this.table, this.filters);
        const updatedList: any[] = [];
        for (const m of matches) {
          const updated = await tablesDB.updateRow({
            databaseId: APPWRITE_DATABASE_ID,
            tableId: this.table,
            rowId: m.$id,
            data,
          });
          updatedList.push(mapRow(this.table, updated));
        }
        return { data: this.singleRow ? updatedList[0] ?? null : updatedList, error: null };
      }

      if (this.op === 'delete') {
        if (this.filters.length === 1 && this.filters[0].col === 'id' && this.table !== 'prelievi_log') {
          const targetId = String(this.filters[0].val);
          let before: any = null;
          if (this.returnRows) {
            try {
              before = await tablesDB.getRow({
                databaseId: APPWRITE_DATABASE_ID,
                tableId: this.table,
                rowId: targetId,
              });
            } catch (err: any) {
              if (err?.code === 404) return { data: [], error: null };
              throw err;
            }
          }
          try {
            await tablesDB.deleteRow({
              databaseId: APPWRITE_DATABASE_ID,
              tableId: this.table,
              rowId: targetId,
            });
          } catch (err: any) {
            if (err?.code === 404) return { data: [], error: null };
            throw err;
          }
          return { data: before ? [mapRow(this.table, before)] : null, error: null };
        }

        const matches = await findRawRows(this.table, this.filters);
        const deleted: any[] = [];
        for (const m of matches) {
          await tablesDB.deleteRow({
            databaseId: APPWRITE_DATABASE_ID,
            tableId: this.table,
            rowId: m.$id,
          });
          deleted.push(mapRow(this.table, m));
        }
        return { data: deleted, error: null };
      }

      return { data: null, error: { message: 'Operazione non supportata' } };
    } catch (err: any) {
      return {
        data: null,
        error: { message: err?.message || 'Errore database Appwrite' },
      };
    }
  }
}

const VALID_QTY_FIELDS = new Set(['qty_pt', 'qty_1', 'qty_2', 'qty_3', 'qty_mc', 'qty_pl']);
const PIANO_TO_COL: Record<string, string> = {
  PT: 'qty_pt',
  '1': 'qty_1',
  '2': 'qty_2',
  '3': 'qty_3',
  MC: 'qty_mc',
  PL: 'qty_pl',
};

async function executeRpc(fnName: string, params: Record<string, any> = {}): Promise<{ data: any; error: any }> {
  try {
    const nowIso = new Date().toISOString();

    if (fnName === 'adjust_qty') {
      const { p_id, p_field, p_delta } = params;
      if (!VALID_QTY_FIELDS.has(p_field)) {
        return { data: null, error: { message: `Campo non valido: ${p_field}` } };
      }

      let med: any;
      try {
        med = await tablesDB.getRow({
          databaseId: APPWRITE_DATABASE_ID,
          tableId: 'medications',
          rowId: String(p_id),
        });
      } catch (err: any) {
        if (err?.code === 404) return { data: null, error: { message: 'Farmaco non trovato' } };
        throw err;
      }

      const oldVal = Number(med[p_field]) || 0;
      const delta = Number(p_delta) || 0;
      const nuovo = Math.max(0, oldVal + delta);

      await tablesDB.updateRow({
        databaseId: APPWRITE_DATABASE_ID,
        tableId: 'medications',
        rowId: String(p_id),
        data: { [p_field]: nuovo, updated_at: nowIso },
      });

      await tablesDB.createRow({
        databaseId: APPWRITE_DATABASE_ID,
        tableId: 'medication_log',
        rowId: ID.unique(),
        data: {
          medication_id: String(p_id),
          field: p_field,
          delta,
          new_value: nuovo,
          user_id: null,
          created_at: nowIso,
        },
      });

      if (delta < 0) {
        const scaricato = oldVal - nuovo;
        if (scaricato > 0) {
          try {
            await scaricaLottiDaField({
              medicationId: String(p_id),
              field: p_field,
              quantitaDaScalare: scaricato,
              giacenzaPrima: oldVal,
            });
          } catch (lottiErr) {
            console.warn('[lotti] Scarico non bloccante adjust_qty fallito:', lottiErr);
          }
        }
      }

      return { data: nuovo, error: null };
    }

    if (fnName === 'prelievo_scatole') {
      const collega = String(params.p_collega ?? '').trim();
      const medicationId = String(params.p_medication_id ?? '');
      const farmaco = params.p_farmaco ?? null;
      const piano = String(params.p_piano ?? '').trim().toUpperCase();
      const scatole = Number(params.p_scatole);

      if (!collega) {
        return { data: null, error: { message: 'Nome mancante' } };
      }
      if (!Number.isInteger(scatole) || scatole < 1 || scatole > 100) {
        return { data: null, error: { message: 'Numero di scatole non valido' } };
      }

      const col = PIANO_TO_COL[piano];
      if (!col) {
        return { data: null, error: { message: 'Piano non valido' } };
      }

      let med: any;
      try {
        med = await tablesDB.getRow({
          databaseId: APPWRITE_DATABASE_ID,
          tableId: 'medications',
          rowId: medicationId,
        });
      } catch (err: any) {
        if (err?.code === 404) {
          return { data: null, error: { message: 'Scatole insufficienti in questo piano o farmaco non trovato' } };
        }
        throw err;
      }

      const currentQty = Number(med[col]) || 0;
      if (currentQty < scatole) {
        return { data: null, error: { message: 'Scatole insufficienti in questo piano o farmaco non trovato' } };
      }

      await tablesDB.updateRow({
        databaseId: APPWRITE_DATABASE_ID,
        tableId: 'medications',
        rowId: medicationId,
        data: { [col]: currentQty - scatole, updated_at: nowIso },
      });

 let nextId = await nextSeqId('prelievi_log');
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await tablesDB.createRow({
            databaseId: APPWRITE_DATABASE_ID,
            tableId: 'prelievi_log',
            rowId: String(nextId),
            data: {
              id: nextId,
              created_at: nowIso,
              collega,
              medication_id: medicationId,
              farmaco,
              piano,
              scatole,
              visto: false,
            },
          });
          break;
       } catch (err: any) {
          if (err?.code === 409 && attempt < 2) {
            nextId += 1;
            continue;
          }
          throw err;
        }
      }

      const pianoCanonico = normalizzaPianoCanonico(piano);
      if (pianoCanonico) {
        try {
          await scaricaLottiFEFO({
            medicationId,
            piano: pianoCanonico,
            quantitaDaScalare: scatole,
            giacenzaPrima: currentQty,
          });
        } catch (lottiErr) {
          console.warn('[lotti] Scarico non bloccante prelievo_scatole fallito:', lottiErr);
        }
      }

      return { data: null, error: null };
    }

    if (fnName === 'invia_segnalazione_prelievo') {

    if (fnName === 'invia_segnalazione_prelievo') {
      const collega = String(params.p_collega ?? '').trim();
      const errore = String(params.p_errore ?? '').trim();
      if (!collega) {
        return { data: null, error: { message: 'Scrivi il tuo nome.' } };
      }
      if (!errore) {
        return { data: null, error: { message: "Scrivi che errore c'è stato." } };
      }

      const farmaco = String(params.p_farmaco ?? '').trim() || null;
      const piano = String(params.p_piano ?? '').trim() || null;
      const scatole = String(params.p_scatole ?? '').trim() || null;

      let nextId = await nextSeqId('prelievi_segnalazioni');
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await tablesDB.createRow({
            databaseId: APPWRITE_DATABASE_ID,
            tableId: 'prelievi_segnalazioni',
            rowId: String(nextId),
            data: {
              id: nextId,
              created_at: nowIso,
              collega,
              farmaco,
              piano,
              scatole,
              errore,
              vista: false,
            },
          });
          break;
        } catch (err: any) {
          if (err?.code === 409 && attempt < 2) {
            nextId += 1;
            continue;
          }
          throw err;
        }
      }

      return { data: nextId, error: null };
    }

    if (fnName === 'elimina_prelievi') {
      const pIds: any[] = Array.isArray(params.p_ids) ? params.p_ids : [];
      if (pIds.length === 0) return { data: 0, error: null };

      let count = 0;
      for (const rawId of pIds) {
        try {
          await tablesDB.deleteRow({
            databaseId: APPWRITE_DATABASE_ID,
            tableId: 'prelievi_log',
            rowId: String(rawId),
          });
          count += 1;
        } catch (err: any) {
          if (err?.code === 404) {
            const matches = await findRawRows('prelievi_log', [{ col: 'id', val: Number(rawId) }]);
            for (const m of matches) {
              await tablesDB.deleteRow({
                databaseId: APPWRITE_DATABASE_ID,
                tableId: 'prelievi_log',
                rowId: m.$id,
              });
              count += 1;
            }
          } else {
            throw err;
          }
        }
      }

      return { data: count, error: null };
    }

    if (fnName === 'segna_prelievi_visti') {
      const pIds: any[] = Array.isArray(params.p_ids) ? params.p_ids : [];
      const visto = Boolean(params.p_visto);
      const updated: { updated_id: number }[] = [];

      for (const rawId of pIds) {
        try {
          const row = await tablesDB.updateRow({
            databaseId: APPWRITE_DATABASE_ID,
            tableId: 'prelievi_log',
            rowId: String(rawId),
            data: { visto },
          });
          updated.push({ updated_id: typeof row.id === 'number' ? row.id : Number(row.$id) });
        } catch (err: any) {
          if (err?.code === 404) {
            const matches = await findRawRows('prelievi_log', [{ col: 'id', val: Number(rawId) }]);
            for (const m of matches) {
              const row = await tablesDB.updateRow({
                databaseId: APPWRITE_DATABASE_ID,
                tableId: 'prelievi_log',
                rowId: m.$id,
                data: { visto },
              });
              updated.push({ updated_id: typeof row.id === 'number' ? row.id : Number(row.$id) });
            }
          } else {
            throw err;
          }
        }
      }

      return { data: updated, error: null };
    }

    if (fnName === 'segna_segnalazione_vista') {
      const id = String(params.p_id ?? '');
      const vista = Boolean(params.p_vista);

      try {
        const row = await tablesDB.updateRow({
          databaseId: APPWRITE_DATABASE_ID,
          tableId: 'prelievi_segnalazioni',
          rowId: id,
          data: { vista },
        });
        return {
          data: [{ id: typeof row.id === 'number' ? row.id : Number(row.$id) }],
          error: null,
        };
      } catch (err: any) {
        if (err?.code === 404) {
          const matches = await findRawRows('prelievi_segnalazioni', [
            { col: 'id', val: Number(params.p_id) },
          ]);
          const updated: { id: number }[] = [];
          for (const m of matches) {
            const row = await tablesDB.updateRow({
              databaseId: APPWRITE_DATABASE_ID,
              tableId: 'prelievi_segnalazioni',
              rowId: m.$id,
              data: { vista },
            });
            updated.push({
              id: typeof row.id === 'number' ? row.id : Number(row.$id),
            });
          }
          return { data: updated, error: null };
        }
        throw err;
      }
    }

    return { data: null, error: { message: `RPC sconosciuta: ${fnName}` } };
  } catch (err: any) {
    return {
      data: null,
      error: { message: err?.message || `Errore RPC ${fnName}` },
    };
  }
}

export const appwriteSupabase = {
  from(table: string) {
    return new AppwriteQueryBuilder(table);
  },
  rpc(fnName: string, params?: Record<string, any>) {
    return executeRpc(fnName, params);
  },
};