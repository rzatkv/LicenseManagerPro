"use client";
import React, {useState} from "react";
import {get, post, put, del} from "../utils/api";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import {useListFetch} from "../utils/useListFetch";
import {useLiveRefresh} from "../utils/useLiveRefresh";
import LiveIndicator from "../components/LiveIndicator";
import EmptyState from "../components/EmptyState";
import Modal from "../components/Modal";
import ConfirmModal from "../components/ConfirmModal";
import PageAuditLogs from "../components/PageAuditLogs";
import {TableSkeleton} from "../components/Skeleton";
import {Plus} from "lucide-react";
import "../styles/Firewall.css";
import "../styles/PageAuditLogs.css";

/**
 * Firewall page (admin only): status card (active backend, OS,
 * enabled state, unprivileged warning), enable/disable + default
 * policies, rules table (add/edit/delete via popups), service
 * presets. Every form and every destructive action is a popup —
 * the page itself stays a clean list of tables.
 */
function Firewall() {
    const {t} = useLanguage();
    const {toast} = useToast();
    const [status, setStatus] = useState(null);
    const [rules, setRules] = useState([]);
    const [presets, setPresets] = useState([]);
    const [statusError, setStatusError] = useState(null);
    const [ruleForm, setRuleForm] = useState(null); // null | {id?} + fields
    const [pendingDelete, setPendingDelete] = useState(null);
    const [pendingToggle, setPendingToggle] = useState(null); // "enable" | "disable"
    const [saving, setSaving] = useState(false);
    const [tab, setTab] = useState("main"); // "main" | "logs"

    const {loading, reload, reloadQuiet, lastUpdated} = useListFetch(
        async () => Promise.all([
            get("/firewall/status"),
            get("/firewall/rules"),
            get("/firewall/presets"),
        ]),
        [],
        {
            onData: ([st, rl, pr]) => {
                setStatus(st || null);
                setStatusError(null);
                setRules(Array.isArray(rl && rl.rules) ? rl.rules : []);
                setPresets(Array.isArray(pr && pr.presets) ? pr.presets : []);
            },
            onError: (err) => {
                // An unprivileged backend answers 503 here — show its
                // message honestly instead of faking a status.
                setStatusError(err.message || t("common.error"));
                setStatus(null);
                setRules([]);
                setPresets([]);
            },
        },
    );
    useLiveRefresh(reloadQuiet);

    const readOnly = status ? status.privileged === false : false;

    const openAddRule = (preset) => {
        setRuleForm({
            id: null,
            action: "allow",
            direction: "in",
            protocol: preset ? (preset.protocol || "tcp") : "tcp",
            port: preset ? String(preset.port || "") : "",
            source: "",
            comment: preset ? (preset.name || "") : "",
        });
        if (preset) toast.info(t("firewall.presetApplied"));
    };

    const openEditRule = (rule) => {
        setRuleForm({
            id: rule.id,
            action: rule.action || "allow",
            direction: rule.direction || "in",
            protocol: rule.protocol || "tcp",
            port: rule.port != null ? String(rule.port) : "",
            source: rule.source || "",
            comment: rule.comment || "",
        });
    };

    const handleSaveRule = async (e) => {
        e.preventDefault();
        if (!ruleForm) return;
        // The backend needs a port or a source (or both) — a rule with
        // neither is rejected with 400, so check it here first.
        if (!ruleForm.port.trim() && !ruleForm.source.trim()) {
            toast.error(t("firewall.portOrSourceRequired"));
            return;
        }
        const payload = {
            action: ruleForm.action,
            direction: ruleForm.direction,
            protocol: ruleForm.protocol,
            port: ruleForm.port.trim() || null,
            source: ruleForm.source.trim() || null,
            comment: ruleForm.comment.trim() || null,
        };
        setSaving(true);
        try {
            if (ruleForm.id == null) {
                await post("/firewall/rules", payload);
                toast.success(t("firewall.ruleCreated"));
            } else {
                await put(`/firewall/rules/${ruleForm.id}`, payload);
                toast.success(t("firewall.ruleUpdated"));
            }
            setRuleForm(null);
            reload();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSaving(false);
        }
    };

    const handleDeleteRule = async (id) => {
        try {
            await del(`/firewall/rules/${id}`);
            toast.success(t("firewall.ruleDeleted"));
            reload();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleEnableDisable = async () => {
        if (!pendingToggle) return;
        const action = pendingToggle;
        setPendingToggle(null);
        try {
            await post(`/firewall/${action}`, {});
            toast.success(action === "enable" ? t("firewall.enabledMsg") : t("firewall.disabledMsg"));
            reload();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleDefaults = async (incoming, outgoing) => {
        try {
            await put("/firewall/defaults", {incoming, outgoing});
            toast.success(t("firewall.defaultsSaved"));
            reload();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const actionLabel = (a) => t(`firewall.${a === "allow" ? "allow" : a === "deny" ? "deny" : "reject"}`);
    const directionLabel = (d) => t(d === "out" ? "firewall.outgoing" : "firewall.incoming");

    return (
        <div className="firewall-container page-enter">
            <h1 className="gradient-text">{t("firewall.title")}</h1>
            <div className="page-audit-tabs" role="tablist">
                <button type="button" role="tab" aria-selected={tab === "main"} className={tab === "main" ? "active" : ""} onClick={() => setTab("main")}>{t("firewall.title")}</button>
                <button type="button" role="tab" aria-selected={tab === "logs"} className={tab === "logs" ? "active" : ""} onClick={() => setTab("logs")}>{t("audit.pageLogs")}</button>
            </div>
            {tab === "main" && (<>
            <div className="toolbar">
                <LiveIndicator lastUpdated={lastUpdated} />
                <button type="button" onClick={() => openAddRule(null)} disabled={readOnly}><Plus size={16} />{t("firewall.addRule")}</button>
            </div>

            {statusError && (
                <div className="glass-card firewall-error" role="alert">{statusError}</div>
            )}
            {!statusError && status && !status.privileged && (
                <div className="glass-card firewall-warning" role="alert">{t("firewall.unprivileged")}</div>
            )}

            {loading ? (
                <TableSkeleton rows={4} />
            ) : (
                <>
                {status && (
                    <section className="glass-card firewall-status" aria-label={t("firewall.status")}>
                        <div className="firewall-status-row">
                            <span>{t("firewall.backend")}: <strong className="key-cell">{status.backend_label || status.backend || "-"}</strong></span>
                            <span>{t("firewall.os")}: <strong>{status.os_name || "-"}</strong></span>
                            <span className={`badge ${status.enabled ? "badge-success" : "badge-warning"}`}>
                                {status.enabled ? t("firewall.enabled") : t("firewall.disabled")}
                            </span>
                        </div>
                        {status.message && <p className="firewall-status-message">{status.message}</p>}
                        {(status.available_backends && status.available_backends.length > 0) && (
                            <p className="firewall-status-message">
                                {t("firewall.availableBackends")}: {status.available_backends.join(", ")}
                            </p>
                        )}
                        <div className="row-actions">
                            {status.enabled ? (
                                <button type="button" className="btn-danger" disabled={readOnly} onClick={() => setPendingToggle("disable")}>{t("firewall.disable")}</button>
                            ) : (
                                <button type="button" disabled={readOnly} onClick={() => setPendingToggle("enable")}>{t("firewall.enable")}</button>
                            )}
                            <span className="firewall-defaults-label">{t("firewall.defaults")}:</span>
                            <label>
                                {t("firewall.defaultIncoming")}
                                <select
                                    value={status.default_incoming || "deny"}
                                    disabled={readOnly}
                                    onChange={(e) => handleDefaults(e.target.value, status.default_outgoing || "allow")}
                                >
                                    <option value="allow">{t("firewall.allow")}</option>
                                    <option value="deny">{t("firewall.deny")}</option>
                                    <option value="reject">{t("firewall.reject")}</option>
                                </select>
                            </label>
                            <label>
                                {t("firewall.defaultOutgoing")}
                                <select
                                    value={status.default_outgoing || "allow"}
                                    disabled={readOnly}
                                    onChange={(e) => handleDefaults(status.default_incoming || "deny", e.target.value)}
                                >
                                    <option value="allow">{t("firewall.allow")}</option>
                                    <option value="deny">{t("firewall.deny")}</option>
                                    <option value="reject">{t("firewall.reject")}</option>
                                </select>
                            </label>
                        </div>
                    </section>
                )}

                {presets.length > 0 && (
                    <section className="glass-card firewall-presets" aria-label={t("firewall.presets")}>
                        <h2>{t("firewall.presets")}</h2>
                        <div className="firewall-preset-list">
                            {presets.map((p) => (
                                <span key={p.id} className="firewall-preset">
                                    {p.name} · {p.protocol}/{p.port}
                                    <button type="button" className="btn-ghost" disabled={readOnly} onClick={() => openAddRule(p)}>{t("firewall.applyPreset")}</button>
                                </span>
                            ))}
                        </div>
                    </section>
                )}

                <h2 className="firewall-section-title">{t("firewall.rules")}</h2>
                {rules.length === 0 ? (
                    <EmptyState title={t("firewall.noRules")} />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>{t("firewall.action")}</th>
                                    <th>{t("firewall.direction")}</th>
                                    <th>{t("firewall.protocol")}</th>
                                    <th>{t("firewall.port")}</th>
                                    <th>{t("firewall.source")}</th>
                                    <th>{t("firewall.comment")}</th>
                                    <th>{t("common.status")}</th>
                                    <th>{t("common.actions")}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rules.map((rule) => (
                                    <tr key={rule.id}>
                                        <td>
                                            <span className={`badge ${rule.action === "allow" ? "badge-success" : "badge-danger"}`}>
                                                {actionLabel(rule.action)}
                                            </span>
                                        </td>
                                        <td>{directionLabel(rule.direction)}</td>
                                        <td className="key-cell">{rule.protocol || t("firewall.any")}</td>
                                        <td className="key-cell">{rule.port != null && rule.port !== "" ? rule.port : t("firewall.any")}</td>
                                        <td className="key-cell">{rule.source || t("firewall.any")}</td>
                                        <td>{rule.comment || "-"}</td>
                                        <td>
                                            {/* A listed rule is enforced — the
                                                backend has no per-rule
                                                on/off switch, so this is a
                                                plain badge, not a toggle. */}
                                            <span className={`badge ${rule.enabled !== false ? "badge-success" : "badge-warning"}`}>
                                                {rule.enabled !== false ? t("firewall.enabled") : t("firewall.disabled")}
                                            </span>
                                        </td>
                                        <td>
                                            <div className="row-actions">
                                                <button className="btn-ghost" disabled={readOnly} onClick={() => openEditRule(rule)}>{t("common.edit")}</button>
                                                <button className="delete-btn" disabled={readOnly} onClick={() => setPendingDelete(rule.id)}>{t("common.delete")}</button>
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                </>
            )}
            </>)}
            {tab === "logs" && (<PageAuditLogs scope="firewall" />)}

            <Modal
                open={ruleForm !== null}
                title={ruleForm && ruleForm.id == null ? t("firewall.addRule") : t("firewall.editRule")}
                onClose={() => setRuleForm(null)}
            >
                {ruleForm && (
                    <form className="firewall-form" onSubmit={handleSaveRule}>
                        <div className="form-grid">
                            <label>
                                {t("firewall.action")}
                                <select value={ruleForm.action} onChange={(e) => setRuleForm({...ruleForm, action: e.target.value})}>
                                    <option value="allow">{t("firewall.allow")}</option>
                                    <option value="deny">{t("firewall.deny")}</option>
                                    <option value="reject">{t("firewall.reject")}</option>
                                </select>
                            </label>
                            <label>
                                {t("firewall.direction")}
                                <select value={ruleForm.direction} onChange={(e) => setRuleForm({...ruleForm, direction: e.target.value})}>
                                    <option value="in">{t("firewall.incoming")}</option>
                                    <option value="out">{t("firewall.outgoing")}</option>
                                </select>
                            </label>
                            <label>
                                {t("firewall.protocol")}
                                <select value={ruleForm.protocol} onChange={(e) => setRuleForm({...ruleForm, protocol: e.target.value})}>
                                    <option value="tcp">TCP</option>
                                    <option value="udp">UDP</option>
                                    <option value="any">{t("firewall.any")}</option>
                                </select>
                            </label>
                            <label>
                                {t("firewall.port")}
                                <input
                                    type="text" dir="ltr"
                                    placeholder={t("firewall.portHint")}
                                    value={ruleForm.port}
                                    onChange={(e) => setRuleForm({...ruleForm, port: e.target.value})}
                                />
                            </label>
                            <label>
                                {t("firewall.source")}
                                <input
                                    type="text" dir="ltr"
                                    placeholder={t("firewall.sourceHint")}
                                    value={ruleForm.source}
                                    onChange={(e) => setRuleForm({...ruleForm, source: e.target.value})}
                                />
                            </label>
                            <label>
                                {t("firewall.comment")}
                                <input
                                    type="text"
                                    value={ruleForm.comment}
                                    onChange={(e) => setRuleForm({...ruleForm, comment: e.target.value})}
                                />
                            </label>
                        </div>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={() => setRuleForm(null)}>{t("common.cancel")}</button>
                            <button type="submit" disabled={saving}>{t("common.save")}</button>
                        </div>
                    </form>
                )}
            </Modal>

            <ConfirmModal
                open={pendingDelete !== null}
                message={t("firewall.confirmDeleteRule")}
                onConfirm={() => { const id = pendingDelete; setPendingDelete(null); handleDeleteRule(id); }}
                onCancel={() => setPendingDelete(null)}
            />
            <ConfirmModal
                open={pendingToggle !== null}
                title={pendingToggle === "enable" ? t("firewall.enable") : t("firewall.disable")}
                message={pendingToggle === "enable" ? t("firewall.enableConfirm") : t("firewall.disableConfirm")}
                confirmLabel={pendingToggle === "enable" ? t("firewall.enable") : t("firewall.disable")}
                danger={pendingToggle === "disable"}
                onConfirm={handleEnableDisable}
                onCancel={() => setPendingToggle(null)}
            />
        </div>
    );
}

export default Firewall;
