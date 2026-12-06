import React, {useState, useEffect} from "react";
import {listAdminSessions, terminateAdminSession, terminateUserSessions} from "../utils/api";
import {formatDateTimeInSystem} from "../utils/format";
import {parseUserAgent} from "../utils/sessionDevice";
import {useLanguage} from "../i18n";
import {useCalendarSystem} from "../calendarSystem";
import {useToast} from "../components/Toast";
import {useListFetch} from "../utils/useListFetch";
import {useLiveRefresh} from "../utils/useLiveRefresh";
import LiveIndicator from "../components/LiveIndicator";
import ConfirmModal from "../components/ConfirmModal";
import Modal from "../components/Modal";
import EmptyState from "../components/EmptyState";
import {TableSkeleton} from "../components/Skeleton";
import {UserX} from "lucide-react";
import "../styles/AdminSessions.css";

// Row-action icons (same set as AuditLogs): 32px icon buttons; at
// ≤640px only the eye stays in the row (global .row-action-extra
// rule), the two terminates live in the details popup.
const ICONS = {
  view: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>,
  delete: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>,
};

/** Admin-only: every user's active sessions (v3.0.39). AdminRoute
 * keeps viewer/support/manager off this page; the API 403s them too,
 * and that case renders the standard access-denied EmptyState (the
 * Roles pattern) instead of other users' sessions. */
function AdminSessions() {
  const {t, lang} = useLanguage();
  const {calendarSystem} = useCalendarSystem();
  const {toast} = useToast();
  const [sessions, setSessions] = useState([]);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [forbidden, setForbidden] = useState(false);
  const [selected, setSelected] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [pendingUserDelete, setPendingUserDelete] = useState(null);
  const [busy, setBusy] = useState(false);

  // Debounce the search input so each keystroke does not fire a request.
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 400);
    return () => clearTimeout(timer);
  }, [search]);

  // v3.0.6: shared list fetch. The 403 case keeps its exact UX
  // (errors.forbidden instead of the raw message), so it runs silent
  // with a reproducing onError — same as AuditLogs / Roles.
  const {loading, reloadQuiet: fetchSessionsQuiet, lastUpdated} = useListFetch(
    async () => listAdminSessions(debouncedSearch),
    [debouncedSearch],
    {
      silent: true,
      onStart: () => setForbidden(false),
      onData: (data) => { setSessions(Array.isArray(data && data.sessions) ? data.sessions : []); },
      onError: (err) => {
        if (err.status === 403) setForbidden(true);
        else toast.error(err.message || t("common.failedFetch"));
        setSessions([]);
      },
    },
  );

  // Live auto-refresh (v3.0.11): quiet 60s tick, pauses when hidden.
  useLiveRefresh(fetchSessionsQuiet);

  const handleDelete = async (id) => {
    setBusy(true);
    try {
      await terminateAdminSession(id);
      setSessions((prev) => prev.filter((s) => s.id !== id));
      setSelected((prev) => (prev && prev.id === id ? null : prev));
      toast.success(t("sessions.terminated"));
    } catch (err) {
      toast.error(err.message || t("common.error"));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteUser = async (userId, name) => {
    setBusy(true);
    try {
      const data = await terminateUserSessions(userId);
      const count = data && typeof data.deleted === "number" ? data.deleted : null;
      setSessions((prev) => prev.filter((s) => s.user_id !== userId));
      setSelected(null);
      toast.success(count != null
        ? t("sessions.userSessionsTerminated").replace("{name}", name).replace("{count}", String(count))
        : t("sessions.terminated"));
    } catch (err) {
      toast.error(err.message || t("common.error"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-sessions-container page-enter">
      <h1 className="gradient-text">{t("sessions.title")}</h1>

      <div className="toolbar">
        <LiveIndicator lastUpdated={lastUpdated} />
        <div className="search-wrap">
          <span className="search-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>
          </span>
          <input
            type="text"
            className="search-input"
            placeholder={t("sessions.searchPlaceholder")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {forbidden ? (
        <EmptyState title={t("errors.forbidden")} />
      ) : loading ? (
        <TableSkeleton rows={5} />
      ) : sessions.length === 0 ? (
        <EmptyState title={t("sessions.noSessionsAdmin")} text={t("common.noResults")} />
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t("sessions.user")}</th>
                <th>{t("sessions.device")}</th>
                <th>{t("sessions.ip")}</th>
                <th>{t("sessions.location")}</th>
                <th>{t("sessions.loginAt")}</th>
                <th>{t("sessions.lastActive")}</th>
                <th>{t("common.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s, i) => {
                const dev = parseUserAgent(s.user_agent, lang);
                const displayName = s.user_name || s.user_email;
                return (
                  <tr key={s.id} className="stagger-item" style={{animationDelay: `${i * 40}ms`}}>
                    <td>
                      <div className="admin-session-user">
                        <span className="admin-session-name">{displayName}</span>
                        <span className="admin-session-email" dir="ltr">{s.user_email}</span>
                      </div>
                    </td>
                    <td>{dev.device}</td>
                    <td className="nowrap" dir="ltr">{s.ip}</td>
                    <td>{s.location || "—"}</td>
                    <td className="nowrap">{s.created_at ? formatDateTimeInSystem(s.created_at, calendarSystem, lang) : "-"}</td>
                    <td className="nowrap">{s.last_active_at ? formatDateTimeInSystem(s.last_active_at, calendarSystem, lang) : "-"}</td>
                    <td>
                      <div className="row-actions">
                        <button className="view-btn icon-btn" title={t("common.view")} aria-label={t("common.view")} onClick={() => setSelected(s)}>{ICONS.view}</button>
                        <button className="delete-btn icon-btn row-action-extra" title={t("sessions.endSession")} aria-label={t("sessions.endSession")} onClick={() => setPendingDelete(s.id)}>{ICONS.delete}</button>
                        <button className="delete-btn icon-btn row-action-extra" title={t("sessions.endAllOfUser")} aria-label={t("sessions.endAllOfUser")} onClick={() => setPendingUserDelete({userId: s.user_id, name: displayName})}>
                          <UserX size={16} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Modal open={!!selected} title={selected ? `${t("sessions.title")} #${selected.id}` : ""} onClose={() => setSelected(null)}>
        {selected && (<>
          <p><strong>{t("sessions.user")}:</strong> {selected.user_name || selected.user_email} ({selected.user_email})</p>
          <p><strong>{t("sessions.device")}:</strong> {parseUserAgent(selected.user_agent, lang).device}</p>
          <p><strong>{t("sessions.ip")}:</strong> <span dir="ltr">{selected.ip}</span></p>
          <p><strong>{t("sessions.location")}:</strong> {selected.location || "—"}</p>
          <p><strong>{t("sessions.loginAt")}:</strong> {selected.created_at ? formatDateTimeInSystem(selected.created_at, calendarSystem, lang) : "-"}</p>
          <p><strong>{t("sessions.lastActive")}:</strong> {selected.last_active_at ? formatDateTimeInSystem(selected.last_active_at, calendarSystem, lang) : "-"}</p>
          <div className="row-actions modal-actions">
            <button className="btn-danger" disabled={busy} onClick={() => { const id = selected.id; setSelected(null); setPendingDelete(id); }}>{t("sessions.endSession")}</button>
            <button className="btn-danger" disabled={busy} onClick={() => { const s = selected; setSelected(null); setPendingUserDelete({userId: s.user_id, name: s.user_name || s.user_email}); }}>{t("sessions.endAllOfUser")}</button>
          </div>
        </>)}
      </Modal>
      <ConfirmModal
        open={pendingDelete !== null}
        message={t("sessions.endSessionConfirm")}
        confirmLabel={t("sessions.endSession")}
        onConfirm={() => { const id = pendingDelete; setPendingDelete(null); handleDelete(id); }}
        onCancel={() => setPendingDelete(null)}
      />
      <ConfirmModal
        open={pendingUserDelete !== null}
        message={pendingUserDelete ? t("sessions.endAllOfUserConfirm").replace("{name}", pendingUserDelete.name) : ""}
        confirmLabel={t("sessions.endAllOfUser")}
        onConfirm={() => { const target = pendingUserDelete; setPendingUserDelete(null); if (target) handleDeleteUser(target.userId, target.name); }}
        onCancel={() => setPendingUserDelete(null)}
      />
    </div>
  );
}

export default AdminSessions;
