import { supabaseAdmin } from './supabase';

export async function generateDocumentNumber(documentTypeId: string, prefix: string): Promise<string> {
  const buddhistYear = new Date().getFullYear() + 543;
  const { data: seq } = await supabaseAdmin
    .from('document_sequences').select('id, last_number')
    .eq('document_type_id', documentTypeId).eq('year', buddhistYear).single();
  let nextNumber = 1;
  if (seq) {
    nextNumber = seq.last_number + 1;
    await supabaseAdmin.from('document_sequences').update({ last_number: nextNumber }).eq('id', seq.id);
  } else {
    await supabaseAdmin.from('document_sequences').insert({ document_type_id: documentTypeId, year: buddhistYear, last_number: 1 });
  }
  return `${prefix}${String(nextNumber).padStart(4, '0')}/${buddhistYear}`;
}

// Cache document types — they never change at runtime
let _docTypesCache: any[] | null = null;
export async function getJobs(search?: string) {
  let query = supabaseAdmin.from('jobs').select('id, name, description').order('name');
  if (search) query = query.ilike('name', '%'+search+'%');
  const { data } = await query.limit(1000); // 71 jobs on 7 Dec 2026; 100 would soon hide jobs from the picker
  return data || [];
}

export async function createJob(name: string, description: string, userId: string) {
  const { data, error } = await supabaseAdmin.from('jobs').insert({ name, description, created_by: userId }).select().single();
  return { data, error };
}

// Jobs list with a count of documents linked to each — used on the job management page
export async function getJobsWithCount() {
  const { data: jobs } = await supabaseAdmin.from('jobs').select('id, name, description').order('name');
  if (!jobs || jobs.length === 0) return [];
  const { data: docs } = await supabaseAdmin.from('documents').select('job_id').not('job_id', 'is', null);
  const counts: Record<string, number> = {};
  (docs || []).forEach((d: any) => { counts[d.job_id] = (counts[d.job_id] || 0) + 1; });
  return jobs.map((j: any) => ({ ...j, doc_count: counts[j.id] || 0 }));
}

// Renaming a job here updates it everywhere at once — every document, print page,
// and view page pulls the job name live via the job_id foreign key.
export async function updateJob(id: string, name: string, description: string) {
  const { data, error } = await supabaseAdmin.from('jobs').update({ name, description }).eq('id', id).select().single();
  return { data, error };
}

export async function deleteJob(id: string) {
  const { error } = await supabaseAdmin.from('jobs').delete().eq('id', id);
  return { error };
}

export async function getDocumentTypes() {
  if (_docTypesCache) return _docTypesCache;
  const { data } = await supabaseAdmin.from('document_types').select('id,code,name_th,name_en,prefix,is_active,sort_order').eq('is_active', true).order('sort_order');
  _docTypesCache = data || [];
  return _docTypesCache;
}

export async function getCustomers(search?: string) {
  let query = supabaseAdmin.from('customers').select('id,customer_code,company_name,contact_name,address,phone,fax,tax_id,email,notes,credit_days,branch,created_by,created_at,updated_at').order('customer_code');
  if (search) {
    query = query.or(`company_name.ilike.%${search}%,customer_code.ilike.%${search}%`).limit(50);
  } else {
    query = query.limit(200);
  }
  const { data } = await query;
  return data || [];
}

export async function createCustomer(data: any) {
  const { data: customer, error } = await supabaseAdmin.from('customers').insert(data).select().single();
  return { customer, error };
}

/** Branch for the duplicate rule. Empty, "สำนักงานใหญ่" and 00000 all mean head office;
 *  "สาขา 1" / "00001" mean branch 00001; anything else is compared as typed. */
export function branchKey(b: any): string {
  const s = String(b ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!s || /สำนักงานใหญ่|headoffice|^hq$/.test(s)) return 'HQ';
  const m = s.match(/^(?:สาขา(?:ที่)?|branch|no\.?)?0*(\d{1,5})$/);
  if (m) return Number(m[1]) === 0 ? 'HQ' : m[1].padStart(5, '0');
  return s;
}

/** How a branch prints: "" (not set), "สำนักงานใหญ่" or "สาขาที่ 00001". */
export function branchLabel(b: any): string {
  if (!String(b ?? '').trim()) return '';
  const k = branchKey(b);
  return k === 'HQ' ? 'สำนักงานใหญ่' : /^\d{5}$/.test(k) ? 'สาขาที่ ' + k : String(b).trim();
}

/** Another customer with the same 13-digit tax ID AND the same branch, or null.
 *  One customer per (tax ID, branch): this is what blocks duplicate customers. */
export async function findTaxDuplicate(taxId: any, branch: any, excludeId?: string) {
  const t = String(taxId || '').replace(/\D/g, '');
  if (t.length !== 13) return null;
  const { data } = await supabaseAdmin.from('customers').select('id, customer_code, company_name, tax_id, branch');
  const k = branchKey(branch);
  return (data || []).find((c: any) =>
    c.id !== excludeId && String(c.tax_id || '').replace(/\D/g, '') === t && branchKey(c.branch) === k) || null;
}

/** Deletes a customer, but only one with no documents at all (trash included),
 *  so no quotation, invoice or tax invoice can ever lose its customer. */
export async function deleteCustomer(id: string) {
  const { count, error: cErr } = await supabaseAdmin
    .from('documents').select('id', { count: 'exact', head: true }).eq('customer_id', id);
  if (cErr) return { error: cErr };
  if ((count || 0) > 0) return { error: { message: `ลบไม่ได้ เพราะลูกค้ารายนี้มีเอกสาร ${count} ฉบับ (รวมในถังขยะ)` } };
  const { error } = await supabaseAdmin.from('customers').delete().eq('id', id);
  return { error };
}

/** Credit days from a form/JSON value: whole days 0–365, or null when blank. */
export function parseCreditDays(v: any): number | null {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(0, Math.min(365, n)) : null;
}

/** YYYY-MM-DD plus n days (date only, no time zone shift). */
export function addDaysIso(iso: string, n: number): string {
  const d = new Date(String(iso).slice(0, 10) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Suggests the next customer code as TNC{currentYear}_{seq}, where seq is the next
// sequential number within the current year. Purely a default — the field on the
// create-customer page stays editable.
export async function getNextCustomerCode() {
  const year = new Date().getFullYear();
  const { data } = await supabaseAdmin
    .from('customers')
    .select('customer_code')
    .ilike('customer_code', `TNC${year}_%`);
  const seqs = (data || []).map((c: any) => {
    const m = (c.customer_code || '').match(/^TNC\d{4}_(\d+)$/);
    return m ? parseInt(m[1], 10) : 0;
  });
  const nextSeq = (seqs.length ? Math.max(...seqs) : 0) + 1;
  return `TNC${year}_${String(nextSeq).padStart(4, '0')}`;
}

export async function getDocuments(filters?: any) {
  const limit = filters?.limit || 50;
  const offset = filters?.offset || 0;
  let query = supabaseAdmin.from('documents').select(`
    id, document_number, document_type_id, customer_id, job_id, status, issue_date, due_date,
    reference_po, payment_condition, subtotal, discount_design, discount_trade,
    price_before_vat, vat_amount, total_amount, notes, created_by, issued_by,
    created_at, updated_at, source_document_id,
    document_types(code, name_th, name_en, prefix),
    customers(customer_code, company_name),
    tnc_users!documents_issued_by_fkey(full_name)
  `, { count: 'exact' }).order('created_at', { ascending: false }).range(offset, offset + limit - 1);
  if (filters?.status) {
    query = query.eq('status', filters.status);
  } else {
    // Default dashboard view: never show removed documents unless the caller
    // explicitly asked for status: 'removed' (e.g. the customer trash bucket,
    // which uses getRemovedDocumentsForCustomer instead of this function).
    query = query.neq('status', 'removed');
  }
  const { data, count } = await query;
  return { data: data || [], count: count || 0 };
}

/** Every non-removed document in ONE lightweight query, for the dashboard's
 *  instant client-side search. The whole table is small (hundreds of rows), so
 *  loading it all means search/filter can never miss a document just because it
 *  wasn't in the first page, and nested installments / tax invoices (at any
 *  depth: quotation → installment invoice → tax invoice) are always findable. */
export async function getDocumentIndex() {
  const { data } = await supabaseAdmin.from('documents').select(`
    id, document_number, customer_id, job_id, status, issue_date, reference_po,
    payment_condition, total_amount, price_before_vat, apply_wht, notes, last_activity_at, created_at, updated_at, source_document_id,
    document_types(code, name_th),
    customers(customer_code, company_name, tax_id),
    jobs(name),
    tnc_users!documents_issued_by_fkey(full_name)
  `).neq('status', 'removed').order('created_at', { ascending: false }).limit(5000);
  return data || [];
}

/** Category + line-item text per document, for the dashboard's full-text search.
 *  Paged in 1000-row chunks because PostgREST caps a single response. */
export async function getDocumentSearchText(): Promise<Record<string, string>> {
  const out: Record<string, string[]> = {};
  const add = (id: string, t: string) => { if (!t) return; const a = (out[id] ||= []); if (!a.includes(t)) a.push(t); };
  async function pull(table: string, cols: string, pick: (r: any) => string) {
    for (let from = 0; from < 100000; from += 1000) {
      const { data, error } = await supabaseAdmin.from(table).select(cols).order('id').range(from, from + 999);
      if (error || !data?.length) break;
      for (const r of data as any[]) add(r.document_id, pick(r));
      if (data.length < 1000) break;
    }
  }
  await Promise.all([
    pull('document_categories', 'id, document_id, name_th', (r) => String(r.name_th || '').trim()),
    pull('document_items', 'id, document_id, description_th, is_subtotal_row', (r) => r.is_subtotal_row ? '' : String(r.description_th || '').trim()),
  ]);
  const res: Record<string, string> = {};
  for (const id in out) res[id] = out[id].join(' · ');
  return res;
}

export async function getDocument(id: string) {
  const { data: doc } = await supabaseAdmin.from('documents').select(`
    *, document_types(code, name_th, name_en, prefix),
    customers(*), tnc_users!documents_issued_by_fkey(full_name, username),
    jobs(id, name, description)
  `).eq('id', id).single();
  if (!doc) return null;
  // Parallel fetch — linked invoices, categories, items all at once
  const [linkedResult, catsResult, itemsResult, sourceResult] = await Promise.all([
    supabaseAdmin
      .from('documents')
      .select('id, document_number, status, total_amount, issue_date, due_date, payment_condition, document_type_id, document_types(code)')
      .eq('source_document_id', id)
      .neq('status', 'removed')
      .order('created_at', { ascending: true }),
    supabaseAdmin.from('document_categories').select('*').eq('document_id', id).order('sort_order'),
    supabaseAdmin.from('document_items').select('*').eq('document_id', id).order('sort_order'),
    doc.source_document_id
      ? supabaseAdmin.from('documents').select('id, document_number, status, document_types(code, name_th)').eq('id', doc.source_document_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  return {
    ...doc,
    source_document: (sourceResult as any).data || null,
    categories: catsResult.data || [],
    items: itemsResult.data || [],
    linked_invoices: linkedResult.data || [],
  };
}

/** Round to satang (2 decimals) the way a Thai tax invoice is written. */
export function round2(n: number) {
  return Math.round((Number(n) || 0) * 100 + Number.EPSILON) / 100;
}

// Every stored money figure is rounded to 2 decimals, and total is ALWAYS
// exactly price_before_vat + vat_amount (the DB used to round VAT and total
// separately, which can leave a 0.01 gap on the printed tax invoice).
/** Single source of truth for a BOQ row's amount (same rule the save uses). */
export function computeItemAmount(item: any) {
  const q = Number(item.quantity) || 0;
  const mc = Number(item.material_cost) || 0, lc = Number(item.labor_cost) || 0;
  if (mc + lc > 0) return round2(q * mc) + round2(q * lc);
  const mt = Number(item.material_total) || 0, lt = Number(item.labor_total) || 0;
  if (mt + lt > 0) return round2(mt + lt);
  const up = Number(item.unit_price) || 0;
  if (up > 0) return round2(q * up);
  return round2(Number(item.amount) || 0);
}

/** VAT 7% of the before-VAT amount, or 0 when the document has VAT switched off. */
export function vatOf(priceBeforeVat: number, applyVat: boolean = true) {
  return applyVat ? round2(Number(priceBeforeVat) * 0.07) : 0;
}

export function calculateTotals(items: any[], discountDesign: number, discountTrade: number, applyVat: boolean = true) {
  const subtotal = round2(items.filter(i => !i.is_subtotal_row).reduce((s, i) => s + computeItemAmount(i), 0));
  const priceBeforeVat = round2(subtotal - (Number(discountDesign) || 0) - (Number(discountTrade) || 0));
  const vatAmount = vatOf(priceBeforeVat, applyVat);
  const totalAmount = round2(priceBeforeVat + vatAmount);
  return { subtotal, price_before_vat: priceBeforeVat, vat_amount: vatAmount, total_amount: totalAmount };
}

/** 3% withholding and net-payable, computed once so every page shows the same
 *  numbers and the lines visibly add up (net = total − rounded WHT). */
export function whtInfo(doc: any) {
  const applies = doc?.apply_wht !== false;
  const wht = applies ? round2(Number(doc?.price_before_vat || 0) * 0.03) : 0;
  return { applies, wht, net: round2(Number(doc?.total_amount || 0) - wht) };
}

export async function saveDocument(docData: any, categories: any[], items: any[], userId: string, skipBOQ: boolean = false) {
  const isNew = !docData.id;
  // When BOQ isn't being touched on an edit, recompute totals using the
  // EXISTING items in the DB so discount changes always reflect correctly.
  let itemsForTotals = items;
  // VAT on/off: taken from the request when sent; on an edit that doesn't send
  // it, keep the document's current setting; new documents default to VAT on.
  let applyVat = true;
  if ('apply_vat' in docData) applyVat = docData.apply_vat !== false;
  else if (!isNew) {
    const { data: cur } = await supabaseAdmin.from('documents').select('apply_vat').eq('id', docData.id).single();
    applyVat = cur?.apply_vat !== false;
  }
  docData = { ...docData, apply_vat: applyVat };
  if (!isNew && (!items || items.length === 0)) {
    const { data: existingItems } = await supabaseAdmin
      .from('document_items')
      .select('*')
      .eq('document_id', docData.id);
    itemsForTotals = existingItems || [];
  }
  const totals = calculateTotals(itemsForTotals, docData.discount_design || 0, docData.discount_trade || 0, applyVat);
  if ('credit_days' in docData) docData = { ...docData, credit_days: parseCreditDays(docData.credit_days) };
  if (isNew) {
    const { data: docType } = await supabaseAdmin.from('document_types').select('prefix').eq('id', docData.document_type_id).single();
    const docNumber = await generateDocumentNumber(docData.document_type_id, docType?.prefix || 'DOC');
    // LIFECYCLE CHANGE: every document gets its real, permanent number and an
    // 'in_progress' status the moment it's created. There is no unnumbered
    // draft state anymore — see Migration 001. status is intentionally NOT
    // taken from docData here, so callers can't accidentally create a
    // pre-published or pre-removed document.
    const { data: newDoc, error } = await supabaseAdmin.from('documents').insert({
      ...docData, document_number: docNumber, ...totals, created_by: userId, issued_by: userId,
      status: 'in_progress', last_activity_at: new Date().toISOString(),
    }).select().single();
    if (error || !newDoc) return { error };
    await saveDocumentDetails(newDoc.id, categories, items);
    await logAction(newDoc.id, 'document_created', userId);
    return { document: newDoc };
  } else {
    // Fetch existing doc to preserve status (removed/stale/in_progress/published/draft —
    // whatever it currently is, this save should never silently change it).
    const { data: existingDoc } = await supabaseAdmin.from('documents').select('status').eq('id', docData.id).single();
    const { status: _, ...docDataWithoutStatus } = docData;
    const existingStatus = existingDoc?.status || 'in_progress';

    // A real edit clears 'stale' back to 'in_progress' automatically — touching
    // the document is what stale flagging exists to detect the absence of.
    const nextStatus = existingStatus === 'stale' ? 'in_progress' : existingStatus;

    // For published docs: only replace BOQ rows if categories were actually provided,
    // but ALWAYS save recalculated totals (itemsForTotals covers both cases).
    const hasNewBOQ = categories && categories.length > 0;

    const { data: updatedDoc, error } = await supabaseAdmin.from('documents')
      .update({ ...docDataWithoutStatus, ...totals, status: nextStatus, last_activity_at: new Date().toISOString() })
      .eq('id', docData.id).select().single();
    if (error || !updatedDoc) return { error };
    
    // Only replace BOQ if explicitly requested
    if (!skipBOQ && hasNewBOQ) {
      console.log('[saveDocument] Replacing BOQ - cats:', categories.length, 'items:', items.length);
      await supabaseAdmin.from('document_items').delete().eq('document_id', docData.id);
      await supabaseAdmin.from('document_categories').delete().eq('document_id', docData.id);
      await saveDocumentDetails(docData.id, categories, items);
      // Verify after save
      const { data: verCats } = await supabaseAdmin.from('document_categories').select('id').eq('document_id', docData.id);
      const { data: verItems } = await supabaseAdmin.from('document_items').select('id').eq('document_id', docData.id);
      console.log('[saveDocument] After save - cats in DB:', verCats?.length, 'items in DB:', verItems?.length);
    } else {
      console.log('[saveDocument] skipBOQ:', skipBOQ, 'hasNewBOQ:', hasNewBOQ, '- BOQ not touched');
    }
    await logAction(docData.id, 'document_saved', userId);
    return { document: updatedDoc };
  }
}

// ============================================================
// LIFECYCLE: stale flagging, soft-delete (customer-scoped trash), restore, purge
// ============================================================

/** Run on a schedule (e.g. daily cron / Cloudflare Cron Trigger). Flags anything
 *  idle 5+ days that isn't already stale/removed. Never touches removed docs. */
export async function flagStaleDocuments() {
  const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabaseAdmin.from('documents')
    .update({ status: 'stale' })
    .lt('last_activity_at', fiveDaysAgo)
    .in('status', ['in_progress'])
    .neq('document_type_id', '574ecc98-dd0b-4a7a-8eb2-39dedbcb1011') // TAX_INVOICE
    .select('id');
  if (!error && data) {
    for (const d of data) await logAction(d.id, 'auto_flagged_stale', null);
  }
  return { flagged: data?.length || 0, error };
}

/** Soft-delete: moves a document into its customer's trash bucket. Works on any
 *  status (flagged or not) per the "manual removal always available" rule.
 *  Keeps document_number and full history intact for audit purposes. */
export async function removeDocument(id: string, userId: string) {
  const purgeAt = new Date(Date.now() + 45 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabaseAdmin.from('documents')
    .update({ status: 'removed', removed_at: new Date().toISOString(), removed_by: userId, purge_at: purgeAt })
    .eq('id', id).select().single();
  if (!error) await logAction(id, 'removed', userId);
  return { document: data, error };
}

/** Restore from a customer's trash bucket back to active (in_progress). Must be
 *  called before purge_at or the row will already be gone. */
export async function restoreDocument(id: string, userId: string) {
  const { data, error } = await supabaseAdmin.from('documents')
    .update({ status: 'in_progress', removed_at: null, removed_by: null, purge_at: null, last_activity_at: new Date().toISOString() })
    .eq('id', id).select().single();
  if (!error) await logAction(id, 'restored', userId);
  return { document: data, error };
}

/** Trash bucket for a single customer — feeds the "Removed" tab inside the
 *  customer editor page. */
export async function getRemovedDocumentsForCustomer(customerId: string) {
  const { data } = await supabaseAdmin.from('documents')
    .select('id, document_number, document_type_id, status, removed_at, purge_at, total_amount, document_types(code, prefix)')
    .eq('customer_id', customerId).eq('status', 'removed')
    .order('removed_at', { ascending: false });
  return data || [];
}

/** Run on a schedule (daily). Permanently deletes anything past its 45-day
 *  purge_at. This is the one irreversible step in the whole lifecycle —
 *  logAction is called BEFORE the delete so the audit trail survives the
 *  document itself. */
export async function purgeExpiredDocuments() {
  const now = new Date().toISOString();
  const { data: toPurge } = await supabaseAdmin.from('documents')
    .select('id, document_number').eq('status', 'removed').lt('purge_at', now);
  if (!toPurge || toPurge.length === 0) return { purged: 0 };
  for (const doc of toPurge) {
    await logAction(doc.id, `auto_purged (was ${doc.document_number})`, null);
  }
  const ids = toPurge.map(d => d.id);
  await supabaseAdmin.from('document_items').delete().in('document_id', ids);
  await supabaseAdmin.from('document_categories').delete().in('document_id', ids);
  await supabaseAdmin.from('documents').delete().in('id', ids);
  return { purged: ids.length };
}

async function saveDocumentDetails(documentId: string, categories: any[], items: any[]) {
  if (categories.length > 0) {
    const cats = categories.map((c, i) => ({ category_number: c.category_number, name_th: c.name_th, sort_order: i, document_id: documentId }));
    const { data: savedCats, error: catsError } = await supabaseAdmin.from('document_categories').insert(cats).select();
    if (catsError) console.error('[saveDocumentDetails] cats insert error:', catsError);
    if (savedCats && items.length > 0) {
      const catMap: Record<string, string> = {};
      // Map by temp_id AND by index as fallback
      savedCats.forEach((sc, i) => {
        const tid = categories[i].temp_id;
        if (tid) catMap[tid] = sc.id;
        catMap[String(i)] = sc.id;
        console.log('[catMap] mapped', tid, '->', sc.id);
      });
      const mappedItems = items.map((item, i) => ({
        document_id: documentId,
        category_id: item.temp_category_id ? catMap[item.temp_category_id] : null,
        item_number: item.item_number || '',
        item_code: item.item_code || '',
        description_th: item.description_th || '',
        quantity: Number(item.quantity) || 0,
        unit_th: item.unit_th || '',
        unit_price: Number(item.unit_price) || 0,
        material_cost: Number(item.material_cost) || 0,
        // Row totals are recomputed here from qty × unit cost, so a stale value
        // sent by the browser can never be saved (the SV0087 / SV0031 bug).
        material_total: round2((Number(item.quantity) || 0) * (Number(item.material_cost) || 0)) || round2(Number(item.material_total) || 0),
        labor_cost: Number(item.labor_cost) || 0,
        labor_total: round2((Number(item.quantity) || 0) * (Number(item.labor_cost) || 0)) || round2(Number(item.labor_total) || 0),
        amount: item.is_subtotal_row ? round2(Number(item.amount) || 0) : (
          (Number(item.material_cost) || 0) + (Number(item.labor_cost) || 0) > 0
            ? round2((Number(item.quantity) || 0) * (Number(item.material_cost) || 0)) + round2((Number(item.quantity) || 0) * (Number(item.labor_cost) || 0))
            : (Number(item.material_total) || 0) + (Number(item.labor_total) || 0) > 0
              ? round2((Number(item.material_total) || 0) + (Number(item.labor_total) || 0))
              : round2((Number(item.quantity) || 0) * (Number(item.unit_price) || 0))
        ),
        is_subtotal_row: item.is_subtotal_row || false,
        sort_order: i,
      }));
      const { error: itemsError } = await supabaseAdmin.from('document_items').insert(mappedItems);
      if (itemsError) console.error('[saveDocumentDetails] items insert error:', itemsError);
    }
  } else if (items.length > 0) {
    const mappedItems = items.map((item, i) => ({
      document_id: documentId,
      category_id: item.category_id || null,
      item_number: item.item_number || '',
      item_code: item.item_code || '',
      description_th: item.description_th || '',
      quantity: Number(item.quantity) || 0,
      unit_th: item.unit_th || '',
      unit_price: Number(item.unit_price) || 0,
      amount: item.is_subtotal_row ? round2(Number(item.amount) || 0) : round2((Number(item.quantity) || 0) * (Number(item.unit_price) || 0)),
      is_subtotal_row: item.is_subtotal_row || false,
      sort_order: i,
    }));
    const { error: itemsError2 } = await supabaseAdmin.from('document_items').insert(mappedItems);
    if (itemsError2) console.error('[saveDocumentDetails] items insert error2:', itemsError2);
  }
}

export async function deleteDocument(id: string, userId: string) {
  await logAction(id, 'deleted', userId).catch(() => {});
  await supabaseAdmin.from('document_items').delete().eq('document_id', id);
  await supabaseAdmin.from('document_categories').delete().eq('document_id', id);
  await supabaseAdmin.from('export_logs').delete().eq('document_id', id);
  const { error } = await supabaseAdmin.from('documents').delete().eq('id', id);
  return { error };
}

// Shared status label/styling — single source of truth so this doesn't drift
// across pages the way it did before (dashboard, document view, and the print
// page each had their own copy-pasted version, some hardcoded to English
// Published/Draft and blind to the newer in_progress/stale/removed statuses).
/** Real server-side search across the ENTIRE documents table — not limited to
 *  whatever page happens to be loaded in the browser (unlike the dashboard's
 *  client-side filter, which only searches already-loaded rows). Matches on
 *  document number OR customer name/code, and finds a document regardless of
 *  whether it's a top-level document or a nested Tax Invoice / installment. */
export async function searchDocuments(rawQuery: string) {
  const q = (rawQuery || '').trim();
  if (q.length < 2) return [];

  const selectShape = `
    id, document_number, document_type_id, customer_id, status, issue_date, total_amount,
    source_document_id,
    document_types(code, name_th, prefix),
    customers(customer_code, company_name)
  `;

  const [byNumber, matchingCustomers] = await Promise.all([
    supabaseAdmin.from('documents').select(selectShape)
      .ilike('document_number', `%${q}%`).neq('status', 'removed')
      .order('created_at', { ascending: false }).limit(20),
    supabaseAdmin.from('customers').select('id')
      .or(`company_name.ilike.%${q}%,customer_code.ilike.%${q}%`).limit(10),
  ]);

  let byCustomer: any = { data: [] };
  const custIds = (matchingCustomers.data || []).map((c: any) => c.id);
  if (custIds.length > 0) {
    byCustomer = await supabaseAdmin.from('documents').select(selectShape)
      .in('customer_id', custIds).neq('status', 'removed')
      .order('created_at', { ascending: false }).limit(20);
  }

  const merged = new Map<string, any>();
  for (const d of (byNumber.data || [])) merged.set(d.id, d);
  for (const d of (byCustomer.data || [])) merged.set(d.id, d);

  return Array.from(merged.values())
    .sort((a, b) => (a.document_number < b.document_number ? 1 : -1))
    .slice(0, 30);
}

export function statusInfo(status: string) {
  if (status === 'published') return { label: 'เผยแพร่แล้ว', cls: 'published' };
  if (status === 'stale') return { label: 'ไม่เคลื่อนไหว 5+ วัน', cls: 'stale' };
  if (status === 'removed') return { label: 'ในถังขยะ', cls: 'removed' };
  return { label: 'กำลังดำเนินการ', cls: 'active' }; // draft, in_progress, or unrecognized
}

export async function logAction(documentId: string, action: string, userId: string | null, notes?: string) {
  // userId can be null for system-triggered actions (auto_flagged_stale, auto_purged)
  // so the audit trail still records what happened even when no human clicked anything.
  await supabaseAdmin.from('export_logs').insert({ document_id: documentId, action, performed_by: userId, notes });
}

export async function publishDocument(id: string, userId: string) {
  const { error } = await supabaseAdmin.from('documents').update({ status: 'published' }).eq('id', id);
  if (!error) await logAction(id, 'published', userId);
  return { error };
}

export async function getUsers() {
  const { data } = await supabaseAdmin.from('tnc_users')
    .select('id, username, full_name, role, is_active, created_at').order('created_at');
  return data || [];
}
