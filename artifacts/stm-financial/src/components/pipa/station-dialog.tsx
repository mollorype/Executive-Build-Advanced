import { useState } from "react";
import { supabase } from "@/lib/supabase";
import { PIPA_STATIONS_TABLE, type PipaStation } from "@/lib/pipa-ledger";
import PipaModal, { ErrorNote, fieldCls, labelCls, primaryBtn } from "./modal";
import { Archive, Loader2, RotateCcw } from "lucide-react";
import { usePipaT } from "@/lib/pipa-i18n";
import { confirmDialog } from "@/components/confirm-dialog";

/** Add a station, or edit/archive an existing one. */
export default function StationDialog({ station, onClose, onSaved }: {
  station: PipaStation | null;
  onClose: () => void;
  onSaved: (action?: "removed" | "restored") => void;
}) {
  const t = usePipaT();
  const [name, setName] = useState(station?.name ?? "");
  const [phone, setPhone] = useState(station?.phone ?? "");
  const [note, setNote] = useState(station?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) { setError(t("nameRequired")); return; }
    setBusy(true); setError("");
    const row = { name: name.trim(), phone: phone.trim() || null, note: note.trim() || null };
    const { error: err } = station
      ? await supabase.from(PIPA_STATIONS_TABLE).update(row).eq("id", station.id)
      : await supabase.from(PIPA_STATIONS_TABLE).insert(row);
    setBusy(false);
    if (err) { setError(err.message); return; }
    onSaved();
  }

  async function changeAvailability() {
    if (!station || busy) return;
    const restoring = !!station.archived_at;
    setBusy(true); setError("");
    try {
      if (!restoring && !(await confirmDialog(t("confirmRemoveStation", { name: station.name }), {
        danger: true,
        confirmLabel: t("removeStation"),
      }))) return;
      const { error: err, count } = await supabase.from(PIPA_STATIONS_TABLE)
        .update({ archived_at: restoring ? null : new Date().toISOString() }, { count: "exact" })
        .eq("id", station.id);
      if (err || !count) {
        setError(err?.code === "PGRST204" || err?.code === "42703" ? t("needsUpdate") : err?.message ?? t("stationUpdateFailed"));
        return;
      }
      onSaved(restoring ? "restored" : "removed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PipaModal title={station ? t("editStation") : t("addStation")} subtitle={t("stationSub")} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        <div>
          <label htmlFor="st-name" className={labelCls}>{t("name")}</label>
          <input id="st-name" value={name} onChange={e => setName(e.target.value)} className={fieldCls} placeholder={t("namePh")} autoFocus />
        </div>
        <div>
          <label htmlFor="st-phone" className={labelCls}>{t("phone")}</label>
          <input id="st-phone" type="tel" value={phone} onChange={e => setPhone(e.target.value)} className={fieldCls} placeholder="09-…" />
        </div>
        <div>
          <label htmlFor="st-note" className={labelCls}>{t("note")}</label>
          <input id="st-note" value={note} onChange={e => setNote(e.target.value)} className={fieldCls} placeholder={t("stationNotePh")} />
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
        <button type="submit" disabled={busy} className={primaryBtn}>
          {busy && <Loader2 className="w-4 h-4 animate-spin" />} {station ? t("saveChanges") : t("addStation")}
        </button>
        {station && (
          <button type="button" onClick={changeAvailability} disabled={busy}
            className={`w-full min-h-11 flex items-center justify-center gap-2 text-sm font-semibold rounded-xl transition-colors disabled:opacity-50 ${station.archived_at ? "text-blue-700 hover:bg-blue-50" : "text-pale-red-foreground hover:bg-pale-red"}`}>
            {station.archived_at ? <RotateCcw className="size-4" /> : <Archive className="size-4" />}
            {station.archived_at ? t("restoreStation") : t("removeStation")}
          </button>
        )}
      </form>
    </PipaModal>
  );
}
