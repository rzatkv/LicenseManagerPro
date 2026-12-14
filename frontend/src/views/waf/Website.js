"use client";
import React, {useState} from "react";
import Modal from "../../components/Modal";
import {StateBadge, Switch, fmtNum, useWaf} from "./shared";

/** Website tab: the single panel site row (aaPanel Website table) —
 *  total interceptions, fake-spider / crawl / waiting-room / CC
 *  defense toggles with thresholds, master status toggle and the log
 *  shortcut to the Blockade tab. Edits go through PUT /waf/settings
 *  (main admin only; waf:read users see read-only badges). */
export default function Website() {
    const {t, lang, isMainAdmin, status, settings, saveSettings, gotoTab, saving} = useWaf();
    const [modifyOpen, setModifyOpen] = useState(false);
    const [draft, setDraft] = useState(null);

    if (!settings) return null;

    const toggle = (key) => (value) => saveSettings({[key]: value});
    const cellToggle = (key, label) => (isMainAdmin ? (
        <Switch small checked={!!settings[key]} disabled={saving} label={label}
            onChange={toggle(key)} />
    ) : <StateBadge on={!!settings[key]} t={t} />);

    const openModify = () => {
        setDraft({
            cc_rate_per_sec: String(settings.cc_rate_per_sec ?? ""),
            cc_burst: String(settings.cc_burst ?? ""),
            cc_status: String(settings.cc_status ?? 503),
            waiting_room_rate_per_sec: String(settings.waiting_room_rate_per_sec ?? ""),
        });
        setModifyOpen(true);
    };

    const submitModify = async (e) => {
        e.preventDefault();
        const payload = {
            cc_rate_per_sec: Number(draft.cc_rate_per_sec),
            cc_burst: Number(draft.cc_burst),
            cc_status: Number(draft.cc_status),
            waiting_room_rate_per_sec: Number(draft.waiting_room_rate_per_sec),
        };
        if (Object.values(payload).some((v) => !Number.isFinite(v) || v < 0)) return;
        if (await saveSettings(payload)) setModifyOpen(false);
    };

    return (
        <section className="glass-card waf-card" aria-label={t("waf.tabWebsite")}>
            <div className="waf-table-wrap">
                <table>
                    <thead>
                        <tr>
                            <th>{t("waf.site")}</th>
                            <th>{t("waf.totalInterceptions")}</th>
                            <th>{t("waf.fakeSpider")}</th>
                            <th>{t("waf.crawlProtection")}</th>
                            <th>{t("waf.waitingRoom")}</th>
                            <th>{t("waf.ccDefense")}</th>
                            <th>{t("common.status")}</th>
                            <th>{t("common.actions")}</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr>
                            <td>{t("waf.panelSite")}</td>
                            <td style={{color: "var(--danger)", fontWeight: 700}}>
                                {fmtNum(status ? status.interceptions_total : 0, lang)}
                            </td>
                            <td>{cellToggle("fake_spider", t("waf.fakeSpider"))}</td>
                            <td>{cellToggle("crawl_protection", t("waf.crawlProtection"))}</td>
                            <td>
                                <span style={{display: "inline-flex", alignItems: "center", gap: 8}}>
                                    {cellToggle("waiting_room", t("waf.waitingRoom"))}
                                    <span className="waf-hint" style={{margin: 0}}>
                                        {fmtNum(settings.waiting_room_rate_per_sec, lang)} {t("waf.perSecond")}
                                    </span>
                                </span>
                            </td>
                            <td>
                                <span style={{display: "inline-flex", alignItems: "center", gap: 8}}>
                                    {cellToggle("cc_enabled", t("waf.ccDefense"))}
                                    <span className="waf-hint" style={{margin: 0}}>
                                        {fmtNum(settings.cc_rate_per_sec, lang)} {t("waf.perSecond")}
                                    </span>
                                </span>
                            </td>
                            <td>{cellToggle("enabled", t("common.status"))}</td>
                            <td>
                                <span className="waf-row-actions">
                                    <button type="button" className="waf-link-btn"
                                        onClick={() => gotoTab("blockade")}>
                                        {t("waf.log")}
                                    </button>
                                    {isMainAdmin && (
                                        <button type="button" className="waf-link-btn" onClick={openModify}>
                                            {t("waf.modify")}
                                        </button>
                                    )}
                                </span>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>
            <ul className="waf-help">
                <li>{t("waf.websiteHint1")}</li>
                <li>{t("waf.websiteHint2")}</li>
            </ul>
            {!isMainAdmin && <p className="waf-hint">{t("waf.readOnlyHint")}</p>}

            <Modal open={modifyOpen} title={t("waf.modifySite")} onClose={() => setModifyOpen(false)}>
                {draft && (
                    <form className="waf-form" onSubmit={submitModify}>
                        <div className="form-grid">
                            <label>
                                {t("waf.ccRate")}
                                <input type="number" min="1" dir="ltr" value={draft.cc_rate_per_sec}
                                    onChange={(e) => setDraft({...draft, cc_rate_per_sec: e.target.value})} />
                            </label>
                            <label>
                                {t("waf.ccBurst")}
                                <input type="number" min="0" dir="ltr" value={draft.cc_burst}
                                    onChange={(e) => setDraft({...draft, cc_burst: e.target.value})} />
                            </label>
                            <label>
                                {t("waf.ccStatus")}
                                <select value={draft.cc_status}
                                    onChange={(e) => setDraft({...draft, cc_status: e.target.value})}>
                                    <option value="444">{t("waf.code444")}</option>
                                    <option value="403">{t("waf.code403")}</option>
                                    <option value="503">{t("waf.code503")}</option>
                                </select>
                            </label>
                            <label>
                                {t("waf.waitingRoomRate")}
                                <input type="number" min="1" dir="ltr" value={draft.waiting_room_rate_per_sec}
                                    onChange={(e) => setDraft({...draft, waiting_room_rate_per_sec: e.target.value})} />
                            </label>
                        </div>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={() => setModifyOpen(false)}>
                                {t("common.cancel")}
                            </button>
                            <button type="submit" disabled={saving}>{t("common.save")}</button>
                        </div>
                    </form>
                )}
            </Modal>
        </section>
    );
}
