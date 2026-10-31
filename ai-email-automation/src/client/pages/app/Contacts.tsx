/**
 * Contacts.tsx — Contact table with search, filters, lists, tags, bulk
 * actions, CSV import/export and import history.
 */
import { useCallback, useEffect, useState } from "react";
import { LuDownload, LuPlus, LuSearch, LuTag, LuTrash2, LuUpload, LuUsers } from "react-icons/lu";
import { Badge, Button, Callout, Dialog, EmptyState, ErrorState, PageHead, Skeleton, TextField, useConfirm, useToast } from "../../components/ui";
import { ContactForm } from "../../features/contacts/ContactForm";
import { ImportWizard } from "../../features/contacts/ImportWizard";
import { api, errorMessage, qs } from "../../lib/api";
import { fmtDate, fullName } from "../../lib/format";
import { Link, navigate, useRoute } from "../../lib/router";
import { useAsync } from "../../lib/useAsync";
import type { Contact, ContactList } from "../../lib/types";

interface Page { items: Contact[]; total: number; page: number; pageSize: number }
interface Batch { id: string; source: string; filename: string; totalRows: number; imported: number; updated: number; skipped: number; errors: { rowNumber: number; email: string; reasons: string[] }[]; createdAt: string }

export function Contacts() {
  const toast = useToast();
  const confirm = useConfirm();
  const { query } = useRoute();
  // --- Page state ---------------------------------------------------------------
  // search/debounced: the search box value, and the same value 250 ms after typing stops
  // filters: tag / list / status / missing-data filters (list can come from ?list= in the URL)
  // selected: ids of ticked rows, used by the bulk actions bar
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [filters, setFilters] = useState({ tag: "", listId: query.get("list") ?? "", status: "", missing: "" });
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(query.get("import") === "1");
  const [tagDialog, setTagDialog] = useState(false);
  const [tagValue, setTagValue] = useState("");
  const [listDialog, setListDialog] = useState(false);
  const [newList, setNewList] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);

  useEffect(() => {
    // Debounce: wait until the user pauses typing before querying the server.
    const t = setTimeout(() => { setDebounced(search); setPage(1); }, 250);
    return () => clearTimeout(t);
  }, [search]);

  // Every filter becomes a query-string parameter; the SERVER does the filtering and
  // paging (GET /api/contacts?search=…&tag=…&page=…), so this scales past 50 rows.
  const params = { search: debounced, ...filters, page, pageSize: 50 };
  const contacts = useAsync(() => api.get<Page>(`/api/contacts${qs(params)}`), [JSON.stringify(params)]);
  const lists = useAsync(() => api.get<ContactList[]>("/api/lists"));
  const tags = useAsync(() => api.get<{ name: string; count: number }[]>("/api/tags"));
  // Import reports are only fetched when the "Import history" dialog is opened.
  const history = useAsync(() => (historyOpen ? api.get<Batch[]>("/api/imports") : Promise.resolve([] as Batch[])), [historyOpen]);
  // After any change: reload contacts, list counts and tag counts, and clear the selection.
  const refresh = useCallback(() => { contacts.reload(true); lists.reload(true); tags.reload(true); setSelected(new Set()); }, [contacts, lists, tags]);

  const items = contacts.data?.items ?? [];
  // Header checkbox selects/deselects only the rows on this page…
  const allOnPage = items.length > 0 && items.every((c) => selected.has(c.id));
  const toggleAll = () => setSelected(allOnPage ? new Set() : new Set(items.map((c) => c.id)));
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  // …while this asks the server for the ids of ALL contacts matching the current filters.
  const selectAllMatching = async () => {
    const { ids } = await api.post<{ ids: string[] }>("/api/contacts/matching-ids", { search: debounced || undefined, tag: filters.tag || undefined, listId: filters.listId || undefined, status: filters.status || undefined, missing: filters.missing || undefined });
    setSelected(new Set(ids));
  };

  // Bulk actions. Each sends the selected ids; the server checks that every id belongs to
  // the signed-in user before touching it (ids belonging to someone else are ignored).
  const bulkDelete = async () => {
    if (!(await confirm({ title: `Delete ${selected.size} contacts?`, body: "This removes them and their campaign history. It cannot be undone.", confirmLabel: "Delete contacts", danger: true }))) return;
    try { const r = await api.post<{ deleted: number }>("/api/contacts/bulk-delete", { ids: [...selected] }); toast(`Deleted ${r.deleted} contacts.`); refresh(); }
    catch (e) { toast(errorMessage(e), "err"); }
  };
  const bulkTag = async (action: "add" | "remove") => {
    try { await api.post("/api/contacts/bulk-tag", { ids: [...selected], tag: tagValue, action }); toast(action === "add" ? `Tagged ${selected.size} contacts.` : "Tag removed."); setTagDialog(false); setTagValue(""); refresh(); }
    catch (e) { toast(errorMessage(e), "err"); }
  };
  const addToList = async (listId: string) => {
    try {
      let id = listId;
      if (id === "__new") id = (await api.post<{ id: string }>("/api/lists", { name: newList.trim() })).id;
      const r = await api.post<{ added: number }>(`/api/lists/${id}/members`, { ids: [...selected] });
      toast(`Added ${r.added} contacts to the list.`); setListDialog(false); setNewList(""); refresh();
    } catch (e) { toast(errorMessage(e), "err"); }
  };
  // Adds 10 example.com contacts tagged "demo" — clearly labelled sample data that cannot receive email.
  const loadDemo = async () => {
    const r = await api.post<{ added: number }>("/api/contacts/demo");
    toast(r.added ? `Added ${r.added} demo contacts (tagged “demo”).` : "Demo contacts are already loaded.");
    refresh();
  };
  const deleteList = async (l: ContactList) => {
    if (!(await confirm({ title: `Delete the list “${l.name}”?`, body: "Contacts stay in your account; only the list is removed.", confirmLabel: "Delete list", danger: true }))) return;
    await api.del(`/api/lists/${l.id}`);
    if (filters.listId === l.id) setFilters({ ...filters, listId: "" });
    refresh();
  };

  const total = contacts.data?.total ?? 0;
  const hasFilters = Boolean(debounced || filters.tag || filters.listId || filters.status || filters.missing);

  return (
    <>
      <PageHead
        title="Contacts"
        description="Everyone you can email. Import, tag and group contacts, and check for missing details before a campaign."
        actions={<>
          <a className="btn" href={`/api/contacts/export.csv${qs({ search: debounced, ...filters })}`} download><LuDownload /> Export CSV</a>
          <Button icon={<LuUpload />} onClick={() => setImporting(true)}>Import</Button>
          <Button variant="primary" icon={<LuPlus />} onClick={() => setAdding(true)}>Add contact</Button>
        </>}
      />

      <div className="contacts-layout">
        <aside className="panel" aria-label="Lists and tags">
          <div className="panel-head"><h3>Lists</h3></div>
          <div>
            <button className={`recipient-item ${!filters.listId ? "sel" : ""}`} onClick={() => { setFilters({ ...filters, listId: "" }); setPage(1); }}><LuUsers /> <span className="who">All contacts</span></button>
            {(lists.data ?? []).map((l) => (
              <div key={l.id} className="row" style={{ gap: 0 }}>
                <button className={`recipient-item ${filters.listId === l.id ? "sel" : ""}`} style={{ flex: 1 }} onClick={() => { setFilters({ ...filters, listId: l.id }); setPage(1); }}>
                  <span className="who"><div>{l.name}</div></span><span className="muted small">{l.count}</span>
                </button>
                <button className="btn btn-ghost btn-sm" aria-label={`Delete list ${l.name}`} onClick={() => deleteList(l)}><LuTrash2 /></button>
              </div>
            ))}
          </div>
          <div className="panel-head" style={{ borderTop: "1px solid var(--line)" }}><h3>Tags</h3></div>
          <div className="panel-pad chips" style={{ paddingTop: 12 }}>
            {(tags.data ?? []).length === 0 && <span className="small muted">No tags yet.</span>}
            {(tags.data ?? []).map((t) => (
              <button key={t.name} className="chip" aria-pressed={filters.tag === t.name} style={filters.tag === t.name ? { borderColor: "var(--accent)", color: "var(--accent)" } : undefined} onClick={() => { setFilters({ ...filters, tag: filters.tag === t.name ? "" : t.name }); setPage(1); }}>
                {t.name} · {t.count}
              </button>
            ))}
          </div>
          <div className="panel-pad" style={{ borderTop: "1px solid var(--line)" }}>
            <Button size="sm" variant="ghost" onClick={() => setHistoryOpen(true)}>Import history</Button>
          </div>
        </aside>

        <section className="panel" aria-label="Contact list">
          <div className="panel-head" style={{ flexWrap: "wrap" }}>
            <div className="row" style={{ flex: 1, minWidth: 220 }}>
              <LuSearch aria-hidden className="muted" />
              <input className="input" style={{ flex: 1 }} placeholder="Search name, email, company…" aria-label="Search contacts" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <select className="select" style={{ width: "auto" }} aria-label="Filter by status" value={filters.status} onChange={(e) => { setFilters({ ...filters, status: e.target.value }); setPage(1); }}>
              <option value="">Any status</option><option value="active">Active</option><option value="unsubscribed">Unsubscribed</option><option value="bounced">Bounced</option><option value="suppressed">On suppression list</option>
            </select>
            <select className="select" style={{ width: "auto" }} aria-label="Filter by missing data" value={filters.missing} onChange={(e) => { setFilters({ ...filters, missing: e.target.value }); setPage(1); }}>
              <option value="">Any details</option><option value="first_name">Missing first name</option><option value="company">Missing company</option><option value="any">Missing name or company</option>
            </select>
          </div>

          {selected.size > 0 && (
            <div className="row" style={{ padding: "10px 20px", background: "var(--accent-soft)", borderBottom: "1px solid var(--line)" }}>
              <strong>{selected.size} selected</strong>
              {selected.size < total && <Button size="sm" variant="ghost" onClick={selectAllMatching}>Select all {total} matching</Button>}
              <span style={{ flex: 1 }} />
              <Button size="sm" icon={<LuTag />} onClick={() => setTagDialog(true)}>Tag</Button>
              <Button size="sm" icon={<LuUsers />} onClick={() => setListDialog(true)}>Add to list</Button>
              <Button size="sm" variant="danger" icon={<LuTrash2 />} onClick={bulkDelete}>Delete</Button>
            </div>
          )}

          {contacts.loading && !contacts.data ? <div style={{ padding: 20 }}><Skeleton /></div>
          : contacts.error ? <ErrorState message={contacts.error} onRetry={() => contacts.reload()} />
          : items.length === 0 ? (
            hasFilters ? <EmptyState title="No contacts match these filters" actions={<Button onClick={() => { setSearch(""); setFilters({ tag: "", listId: "", status: "", missing: "" }); }}>Clear filters</Button>} />
            : <EmptyState title="No contacts yet" actions={<>
                <Button icon={<LuUpload />} onClick={() => setImporting(true)}>Import CSV or paste</Button>
                <Button onClick={loadDemo}>Load demo contacts</Button>
              </>}>Add people one by one, import a spreadsheet, or load 10 clearly-labelled demo contacts (example.com addresses that cannot receive mail).</EmptyState>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead><tr>
                  <th style={{ width: 36 }}><input type="checkbox" className="check" aria-label="Select all on this page" checked={allOnPage} onChange={toggleAll} /></th>
                  <th>Name</th><th>Email</th><th>Company</th><th>Tags & lists</th><th>Status</th>
                </tr></thead>
                <tbody>
                  {items.map((c) => (
                    <tr key={c.id}>
                      <td><input type="checkbox" aria-label={`Select ${c.email}`} checked={selected.has(c.id)} onChange={() => toggle(c.id)} /></td>
                      <td><Link className="row-link cell-strong" to={`/app/contacts/${c.id}`}>{fullName(c) || <em className="muted">No name</em>}</Link>{c.jobTitle && <div className="small muted">{c.jobTitle}</div>}</td>
                      <td>{c.email}</td>
                      <td>{c.company || <span className="muted">—</span>}</td>
                      <td>{c.tags.map((t) => <span key={t} className="tag">{t}</span>)}{c.lists.map((l) => <span key={l.id} className="tag" style={{ borderStyle: "dashed" }}>{l.name}</span>)}</td>
                      <td>
                        {c.suppressed ? <Badge tone="err">Suppressed</Badge> : c.status !== "active" ? <Badge tone="err">{c.status}</Badge> : c.missingFields.length ? <Badge tone="warn" title={`Missing: ${c.missingFields.join(", ")}`}>Missing details</Badge> : <Badge tone="ok">Ready</Badge>}
                        {c.isDemo && <> <Badge tone="sim">Demo</Badge></>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {total > 50 && (
            <div className="row" style={{ padding: "12px 20px", borderTop: "1px solid var(--line)" }}>
              <span className="muted small" style={{ flex: 1 }}>Showing {(page - 1) * 50 + 1}–{Math.min(page * 50, total)} of {total}</span>
              <Button size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <Button size="sm" disabled={page * 50 >= total} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          )}
        </section>
      </div>

      <Dialog open={adding} title="Add contact" onClose={() => setAdding(false)}>
        <ContactForm onCancel={() => setAdding(false)} onSaved={(c) => { setAdding(false); toast(`Added ${c.email}.`); refresh(); }} />
      </Dialog>
      <ImportWizard open={importing} onClose={() => { setImporting(false); if (query.get("import")) navigate("/app/contacts", true); }} onDone={refresh} lists={lists.data ?? []} />
      <Dialog open={tagDialog} title={`Tag ${selected.size} contacts`} onClose={() => setTagDialog(false)}
        footer={<><Button onClick={() => bulkTag("remove")} disabled={!tagValue.trim()}>Remove tag</Button><Button variant="primary" onClick={() => bulkTag("add")} disabled={!tagValue.trim()}>Add tag</Button></>}>
        <TextField label="Tag" value={tagValue} onChange={(e) => setTagValue(e.target.value)} placeholder="e.g. webinar-2026" />
      </Dialog>
      <Dialog open={listDialog} title={`Add ${selected.size} contacts to a list`} onClose={() => setListDialog(false)}>
        <div className="stack">
          {(lists.data ?? []).map((l) => <Button key={l.id} onClick={() => addToList(l.id)}>{l.name} ({l.count})</Button>)}
          <div className="row">
            <input className="input" style={{ flex: 1 }} placeholder="New list name" aria-label="New list name" value={newList} onChange={(e) => setNewList(e.target.value)} />
            <Button variant="primary" disabled={!newList.trim()} onClick={() => addToList("__new")}>Create and add</Button>
          </div>
        </div>
      </Dialog>
      <Dialog open={historyOpen} title="Import history" onClose={() => setHistoryOpen(false)} wide>
        {(history.data ?? []).length === 0 ? <p className="muted">No imports yet.</p> : (
          <div className="stack">
            {(history.data ?? []).map((b) => (
              <details key={b.id} className="panel panel-pad">
                <summary><strong>{b.filename || (b.source === "paste" ? "Pasted addresses" : "CSV")}</strong> — {fmtDate(b.createdAt)}: {b.imported} added, {b.updated} updated, {b.skipped} not imported</summary>
                {b.errors.length === 0 ? <p className="muted small">No problems.</p> : (
                  <table className="data" style={{ marginTop: 10 }}><tbody>{b.errors.map((e) => <tr key={e.rowNumber}><td>Row {e.rowNumber}</td><td>{e.email}</td><td>{e.reasons.join(" ")}</td></tr>)}</tbody></table>
                )}
              </details>
            ))}
          </div>
        )}
      </Dialog>
      {contacts.data && items.some((c) => c.isDemo) && <div style={{ marginTop: 16 }}><Callout tone="sim">Contacts marked “Demo” are sample data using example.com addresses, which cannot receive email.</Callout></div>}
    </>
  );
}
