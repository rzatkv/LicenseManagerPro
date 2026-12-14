"use client";
import React, {useState} from "react";
import {get, post} from "../../utils/api";
import {useToast} from "../../components/Toast";
import Modal from "../../components/Modal";
import ConfirmModal from "../../components/ConfirmModal";
import EmptyState from "../../components/EmptyState";
import {formatDateTimeInSystem} from "../../utils/format";
import {StateBadge, Switch, downloadText, fmtNum, reasonLabel, useWaf} from "./shared";

/** Global tab (aaPanel Global screenshot): master switch card with
 *  simulated attack + config export/import/restore, CC defense card,
 *  request defence threshold, static-file protection, sensitive
 *  words editor, threat category toggles and scan detection. The
 *  screenshot's Malicious-IP-Sharing program is omitted — there is
 *  no external service behind it. Mutations are main-admin only. */

const THREATS = ["sqli", "xss", "cmdexec", "traversal", "scanner"];

/** Suspicious-IP challenge defaults (backend contract); used to guard
 *  payloads from a backend that predates the challenge object and to
 *  always send the complete nested object on save. */
const CHALLENGE_DEFAULTS = {
    enabled: false,
    cookie_hours: 24,
    sources: {threat_feeds: true, tor: true, behavioral: true},
    behavioral_block_threshold: 5,
    behavioral_window_minutes: 60,
    behavioral_rate_threshold: 600,
    pow_difficulty: 17,
    stage2_attempts: 3,
};

const CHALLENGE_SOURCES = [
    ["threat_feeds", "waf.challengeSourceThreatFeeds", "waf.challengeSourceThreatFeedsHint"],
    ["tor", "waf.challengeSourceTor", "waf.challengeSourceTorHint"],
    ["behavioral", "waf.challengeSourceBehavioral", "waf.challengeSourceBehavioralHint"],
];

/** Threat-feed display names (proper nouns, same in both languages). */
const FEED_NAMES = {firehol: "FireHOL", spamhaus: "Spamhaus DROP", tor: "Tor", ipsum: "IPsum"};

export default function Global() {
    const {t, lang, isMainAdmin, status, settings, saveSettings, saving, reportApply,
        refreshStatus, calendarSystem} = useWaf();
    const {toast} = useToast();
    const [simulateOpen, setSimulateOpen] = useState(false);
    const [simulateResults, setSimulateResults] = useState(null);
    const [importOpen, setImportOpen] = useState(false);
    const [importText, setImportText] = useState("");
    const [confirmRestore, setConfirmRestore] = useState(false);
    const [ccRuleOpen, setCcRuleOpen] = useState(false);
    const [ccDraft, setCcDraft] = useState({cc_rate_per_sec: "", cc_burst: ""});
    const [thresholdOpen, setThresholdOpen] = useState(false);
    const [threshold, setThreshold] = useState("");
    const [wordsOpen, setWordsOpen] = useState(false);
    const [wordsText, setWordsText] = useState("");
    const [challengeOpen, setChallengeOpen] = useState(false);
    const [challengeDraft, setChallengeDraft] = useState({});
    const [busy, setBusy] = useState(false);

    if (!settings) return null;

    const toggle = (key) => (value) => saveSettings({[key]: value});
    const switchOrBadge = (key, label) => (isMainAdmin ? (
        <Switch checked={!!settings[key]} disabled={saving} label={label} onChange={toggle(key)} />
    ) : <StateBadge on={!!settings[key]} t={t} />);

    const runSimulate = async () => {
        setBusy(true);
        setSimulateResults(null);
        setSimulateOpen(true);
        try {
            const res = await post("/waf/simulate", {});
            setSimulateResults(res && Array.isArray(res.results) ? res.results : []);
        } catch (err) {
            toast.error(err.message || t("common.error"));
            setSimulateResults([]);
        } finally {
            setBusy(false);
        }
    };

    const exportConfig = async () => {
        try {
            const res = await get("/waf/export-config");
            downloadText("waf-config.json",
                JSON.stringify((res && res.config) || {}, null, 2),
                "application/json;charset=utf-8");
            toast.success(t("waf.configExported"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const importConfig = async (e) => {
        e.preventDefault();
        let config;
        try {
            config = JSON.parse(importText);
        } catch (err) {
            toast.error(t("waf.invalidJson"));
            return;
        }
        setBusy(true);
        try {
            const res = await post("/waf/import-config", {config});
            reportApply(res);
            toast.success(t("waf.configImported"));
            setImportOpen(false);
            setImportText("");
            await refreshStatus();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setBusy(false);
        }
    };

    const restoreDefaults = async () => {
        setConfirmRestore(false);
        setBusy(true);
        try {
            const res = await post("/waf/restore-defaults", {});
            reportApply(res);
            toast.success(t("waf.defaultsRestored"));
            await refreshStatus();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setBusy(false);
        }
    };

    const submitCcRule = async (e) => {
        e.preventDefault();
        const payload = {
            cc_rate_per_sec: Number(ccDraft.cc_rate_per_sec),
            cc_burst: Number(ccDraft.cc_burst),
        };
        if (!(payload.cc_rate_per_sec > 0) || !(payload.cc_burst >= 0)) return;
        if (await saveSettings(payload)) setCcRuleOpen(false);
    };

    const submitThreshold = async (e) => {
        e.preventDefault();
        const value = Number(threshold);
        if (!Number.isInteger(value) || value < 0) return;
        if (await saveSettings({request_defense_threshold: value})) setThresholdOpen(false);
    };

    const submitWords = async (e) => {
        e.preventDefault();
        const words = wordsText.split("\n").map((w) => w.trim()).filter(Boolean);
        if (await saveSettings({sensitive_words: words})) setWordsOpen(false);
    };

    // Suspicious-IP challenge: the nested object is always sent
    // complete (merged client-side over the current settings).
    const challenge = {
        ...CHALLENGE_DEFAULTS,
        ...(settings.challenge || {}),
        sources: {...CHALLENGE_DEFAULTS.sources, ...((settings.challenge || {}).sources || {})},
    };
    const saveChallenge = (patch) => saveSettings({challenge: {...challenge, ...patch}});
    const challengeStats = status && status.challenge ? status.challenge.stats : null;
    const challengeFeeds = status && status.challenge && Array.isArray(status.challenge.feeds)
        ? status.challenge.feeds : [];

    const openChallengeSettings = () => {
        setChallengeDraft({
            cookie_hours: String(challenge.cookie_hours),
            behavioral_block_threshold: String(challenge.behavioral_block_threshold),
            behavioral_window_minutes: String(challenge.behavioral_window_minutes),
            behavioral_rate_threshold: String(challenge.behavioral_rate_threshold),
            stage2_attempts: String(challenge.stage2_attempts),
        });
        setChallengeOpen(true);
    };

    const submitChallenge = async (e) => {
        e.preventDefault();
        const payload = {
            cookie_hours: Number(challengeDraft.cookie_hours),
            behavioral_block_threshold: Number(challengeDraft.behavioral_block_threshold),
            behavioral_window_minutes: Number(challengeDraft.behavioral_window_minutes),
            behavioral_rate_threshold: Number(challengeDraft.behavioral_rate_threshold),
            stage2_attempts: Number(challengeDraft.stage2_attempts),
        };
        const inRange = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
        if (!inRange(payload.cookie_hours, 1, 720)
            || !inRange(payload.behavioral_block_threshold, 1, Number.MAX_SAFE_INTEGER)
            || !inRange(payload.behavioral_window_minutes, 1, Number.MAX_SAFE_INTEGER)
            || !inRange(payload.behavioral_rate_threshold, 1, Number.MAX_SAFE_INTEGER)
            || !inRange(payload.stage2_attempts, 1, 10)) return;
        if (await saveChallenge(payload)) setChallengeOpen(false);
    };

    const card = (title, hint, control, actions) => (
        <section className="glass-card waf-setting-card" aria-label={title}>
            <div className="waf-setting-head">
                <h3>{title}</h3>
                {control}
            </div>
            {hint && <p className="waf-hint">{hint}</p>}
            {actions}
        </section>
    );

    return (
        <div style={{display: "flex", flexDirection: "column", gap: 16}}>
            {card(t("waf.globalSwitch"), t("waf.globalSwitchHint"),
                switchOrBadge("enabled", t("waf.globalSwitch")),
                isMainAdmin && (
                    <div className="waf-setting-actions">
                        <button type="button" className="btn-ghost" disabled={busy} onClick={runSimulate}>
                            {t("waf.simulatedAttack")}
                        </button>
                        <button type="button" className="btn-ghost" disabled={busy} onClick={exportConfig}>
                            {t("waf.exportConfig")}
                        </button>
                        <button type="button" className="btn-ghost" disabled={busy}
                            onClick={() => setImportOpen(true)}>
                            {t("waf.importConfig")}
                        </button>
                        <button type="button" className="btn-ghost" disabled={busy}
                            onClick={() => setConfirmRestore(true)}>
                            {t("waf.restoreDefaults")}
                        </button>
                    </div>
                ))}

            <section className="glass-card waf-setting-card" aria-label={t("waf.challenge")}>
                <div className="waf-setting-head">
                    <h3>{t("waf.challenge")}</h3>
                    {isMainAdmin ? (
                        <Switch checked={!!challenge.enabled} disabled={saving}
                            label={t("waf.challenge")}
                            onChange={(value) => saveChallenge({enabled: value})} />
                    ) : <StateBadge on={!!challenge.enabled} t={t} />}
                </div>
                <p className="waf-hint">{t("waf.challengeHint")}</p>
                <div className="waf-threat-grid">
                    {CHALLENGE_SOURCES.map(([key, labelKey, hintKey]) => (
                        <div key={key} className="waf-challenge-source">
                            <div className="waf-challenge-source-text">
                                <div className="waf-challenge-source-label">{t(labelKey)}</div>
                                <p className="waf-hint">{t(hintKey)}</p>
                            </div>
                            {isMainAdmin ? (
                                <Switch small checked={!!challenge.sources[key]} disabled={saving}
                                    label={t(labelKey)}
                                    onChange={(value) => saveChallenge({
                                        sources: {...challenge.sources, [key]: value},
                                    })} />
                            ) : <StateBadge on={!!challenge.sources[key]} t={t} />}
                        </div>
                    ))}
                </div>
                {challengeStats && (
                    <>
                        <h4 className="waf-challenge-subhead">{t("waf.challengeStats")}</h4>
                        <div className="waf-challenge-stats">
                            {[
                                ["waf.challengeChallenged", challengeStats.challenged_today,
                                    challengeStats.challenged_total],
                                ["waf.challengePassed", challengeStats.passed_today,
                                    challengeStats.passed_total],
                                ["waf.challengeFailed", challengeStats.failed_today,
                                    challengeStats.failed_total],
                            ].map(([labelKey, today, total]) => (
                                <div key={labelKey} className="waf-stat">
                                    <div className="waf-stat-label">{t(labelKey)}</div>
                                    <div className="waf-stat-value">{fmtNum(today, lang)}</div>
                                    <div className="waf-prev">
                                        {t("waf.challengeTotal")}: {fmtNum(total, lang)}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </>
                )}
                {challengeFeeds.length > 0 && (
                    <>
                        <h4 className="waf-challenge-subhead">{t("waf.challengeFeedStatus")}</h4>
                        <div>
                            {challengeFeeds.map((feed) => (
                                <div key={feed.name} className="waf-challenge-feed">
                                    <span className="waf-challenge-feed-name" dir="ltr">
                                        {FEED_NAMES[feed.name] || feed.name}
                                    </span>
                                    {feed.available ? (
                                        <>
                                            <span className="waf-hint" style={{margin: 0}}>
                                                {t("waf.challengeFeedEntries")
                                                    .replace("{n}", fmtNum(feed.entries, lang))}
                                            </span>
                                            {feed.updated_at ? (
                                                <span className="waf-hint" style={{margin: 0}}>
                                                    {t("common.lastUpdated")}:{" "}
                                                    {formatDateTimeInSystem(
                                                        new Date(feed.updated_at * 1000),
                                                        calendarSystem, lang)}
                                                </span>
                                            ) : null}
                                            <span className="badge badge-success">
                                                {t("waf.challengeFeedReady")}
                                            </span>
                                        </>
                                    ) : (
                                        <span className="badge badge-warning">
                                            {t("waf.challengeFeedMissing")}
                                        </span>
                                    )}
                                </div>
                            ))}
                        </div>
                        {challengeFeeds.some((feed) => !feed.available) && (
                            <p className="waf-hint">{t("waf.challengeFeedUnavailableHint")}</p>
                        )}
                    </>
                )}
                {isMainAdmin && (
                    <div className="waf-setting-actions">
                        <button type="button" className="btn-ghost" disabled={busy}
                            onClick={openChallengeSettings}>
                            {t("waf.challengeSettings")}
                        </button>
                    </div>
                )}
            </section>

            {card(t("waf.ccDefense"), t("waf.ccDefenseHint"),
                switchOrBadge("cc_enabled", t("waf.ccDefense")),
                isMainAdmin && (
                    <div className="waf-setting-actions">
                        <select value={String(settings.cc_status)} disabled={saving}
                            aria-label={t("waf.ccStatus")}
                            onChange={(e) => saveSettings({cc_status: Number(e.target.value)})}>
                            <option value="444">{t("waf.code444")}</option>
                            <option value="403">{t("waf.code403")}</option>
                            <option value="503">{t("waf.code503")}</option>
                        </select>
                        <button type="button" className="btn-ghost" disabled={busy}
                            onClick={() => {
                                setCcDraft({
                                    cc_rate_per_sec: String(settings.cc_rate_per_sec ?? ""),
                                    cc_burst: String(settings.cc_burst ?? ""),
                                });
                                setCcRuleOpen(true);
                            }}>
                            {t("waf.setRule")}
                        </button>
                    </div>
                ))}

            {card(t("waf.requestDefence"), t("waf.requestDefenceHint"),
                null,
                isMainAdmin && (
                    <div className="waf-setting-actions">
                        <button type="button" className="btn-ghost" disabled={busy}
                            onClick={() => {
                                setThreshold(String(settings.request_defense_threshold ?? 0));
                                setThresholdOpen(true);
                            }}>
                            {t("waf.setRule")}
                        </button>
                    </div>
                ))}

            {card(t("waf.staticProtection"), t("waf.staticProtectionHint"),
                switchOrBadge("static_protection", t("waf.staticProtection")))}

            {card(t("waf.sensitiveWords"), t("waf.sensitiveWordsHint"),
                null,
                isMainAdmin && (
                    <div className="waf-setting-actions">
                        <button type="button" className="btn-ghost" disabled={busy}
                            onClick={() => {
                                setWordsText((settings.sensitive_words || []).join("\n"));
                                setWordsOpen(true);
                            }}>
                            {t("waf.modify")}
                        </button>
                    </div>
                ))}

            <section className="glass-card waf-setting-card" aria-label={t("waf.threatCategories")}>
                <div className="waf-setting-head"><h3>{t("waf.threatCategories")}</h3></div>
                <p className="waf-hint">{t("waf.threatCategoriesHint")}</p>
                <div className="waf-threat-grid">
                    {THREATS.map((threat) => (
                        <div key={threat} className="waf-threat-item">
                            <span>{reasonLabel(threat, t)}</span>
                            {isMainAdmin ? (
                                <Switch small
                                    checked={!!(settings.threat_categories && settings.threat_categories[threat])}
                                    disabled={saving}
                                    label={reasonLabel(threat, t)}
                                    onChange={(value) => saveSettings({
                                        threat_categories: {...(settings.threat_categories || {}), [threat]: value},
                                    })} />
                            ) : (
                                <StateBadge
                                    on={!!(settings.threat_categories && settings.threat_categories[threat])}
                                    t={t} />
                            )}
                        </div>
                    ))}
                </div>
            </section>

            {card(t("waf.scanDetection"), t("waf.scanDetectionHint"),
                switchOrBadge("scan_detection", t("waf.scanDetection")))}

            {!isMainAdmin && <p className="waf-hint">{t("waf.readOnlyHint")}</p>}

            <Modal open={simulateOpen} title={t("waf.simulateTitle")}
                onClose={() => setSimulateOpen(false)}>
                <div style={{padding: 16}}>
                    {simulateResults === null ? (
                        <p className="waf-hint">{t("common.loading")}</p>
                    ) : simulateResults.length === 0 ? (
                        <EmptyState title={t("common.noData")} />
                    ) : simulateResults.map((row, i) => (
                        <div key={`${row.name}-${i}`} className="waf-sim-row">
                            <span className="waf-sim-name">{row.name}</span>
                            {row.blocked ? (
                                <>
                                    <span className="badge badge-danger">{t("waf.blockedLabel")}</span>
                                    <span className="waf-hint" style={{margin: 0}}>
                                        {reasonLabel(row.reason, t)}
                                    </span>
                                </>
                            ) : (
                                <span className="badge badge-success">{t("waf.passedLabel")}</span>
                            )}
                        </div>
                    ))}
                </div>
            </Modal>

            <Modal open={importOpen} title={t("waf.importConfig")} onClose={() => setImportOpen(false)}>
                <form className="waf-form" onSubmit={importConfig}>
                    <p className="waf-hint" style={{margin: 0}}>{t("waf.importConfigHint")}</p>
                    <label>
                        {t("waf.configJson")}
                        <textarea dir="ltr" rows={10} value={importText}
                            onChange={(e) => setImportText(e.target.value)} />
                    </label>
                    <div className="modal-actions">
                        <button type="button" className="btn-ghost" onClick={() => setImportOpen(false)}>
                            {t("common.cancel")}
                        </button>
                        <button type="submit" disabled={busy}>{t("waf.import")}</button>
                    </div>
                </form>
            </Modal>

            <Modal open={ccRuleOpen} title={t("waf.ccRuleTitle")} onClose={() => setCcRuleOpen(false)}>
                <form className="waf-form" onSubmit={submitCcRule}>
                    <div className="form-grid">
                        <label>
                            {t("waf.ccRate")}
                            <input type="number" min="1" dir="ltr" value={ccDraft.cc_rate_per_sec}
                                onChange={(e) => setCcDraft({...ccDraft, cc_rate_per_sec: e.target.value})} />
                        </label>
                        <label>
                            {t("waf.ccBurst")}
                            <input type="number" min="0" dir="ltr" value={ccDraft.cc_burst}
                                onChange={(e) => setCcDraft({...ccDraft, cc_burst: e.target.value})} />
                        </label>
                    </div>
                    <div className="modal-actions">
                        <button type="button" className="btn-ghost" onClick={() => setCcRuleOpen(false)}>
                            {t("common.cancel")}
                        </button>
                        <button type="submit" disabled={saving}>{t("common.save")}</button>
                    </div>
                </form>
            </Modal>

            <Modal open={thresholdOpen} title={t("waf.requestDefence")}
                onClose={() => setThresholdOpen(false)}>
                <form className="waf-form" onSubmit={submitThreshold}>
                    <p className="waf-hint" style={{margin: 0}}>{t("waf.thresholdHint")}</p>
                    <label>
                        {t("waf.threshold")}
                        <input type="number" min="0" dir="ltr" value={threshold}
                            onChange={(e) => setThreshold(e.target.value)} />
                    </label>
                    <div className="modal-actions">
                        <button type="button" className="btn-ghost" onClick={() => setThresholdOpen(false)}>
                            {t("common.cancel")}
                        </button>
                        <button type="submit" disabled={saving}>{t("common.save")}</button>
                    </div>
                </form>
            </Modal>

            <Modal open={wordsOpen} title={t("waf.sensitiveWords")} onClose={() => setWordsOpen(false)}>
                <form className="waf-form" onSubmit={submitWords}>
                    <p className="waf-hint" style={{margin: 0}}>{t("waf.sensitiveWordsHint")}</p>
                    <label>
                        {t("waf.sensitiveWords")}
                        <textarea rows={8} value={wordsText}
                            onChange={(e) => setWordsText(e.target.value)} />
                    </label>
                    <div className="modal-actions">
                        <button type="button" className="btn-ghost" onClick={() => setWordsOpen(false)}>
                            {t("common.cancel")}
                        </button>
                        <button type="submit" disabled={saving}>{t("common.save")}</button>
                    </div>
                </form>
            </Modal>

            <Modal open={challengeOpen} title={t("waf.challengeSettings")}
                onClose={() => setChallengeOpen(false)}>
                <form className="waf-form" onSubmit={submitChallenge}>
                    <p className="waf-hint" style={{margin: 0}}>{t("waf.challengeSettingsHint")}</p>
                    <div className="form-grid">
                        <label>
                            {t("waf.challengeCookieHours")}
                            <input type="number" min="1" max="720" step="1" required dir="ltr"
                                value={challengeDraft.cookie_hours || ""}
                                onChange={(e) => setChallengeDraft(
                                    {...challengeDraft, cookie_hours: e.target.value})} />
                        </label>
                        <label>
                            {t("waf.challengeBlockThreshold")}
                            <input type="number" min="1" step="1" required dir="ltr"
                                value={challengeDraft.behavioral_block_threshold || ""}
                                onChange={(e) => setChallengeDraft(
                                    {...challengeDraft, behavioral_block_threshold: e.target.value})} />
                        </label>
                        <label>
                            {t("waf.challengeWindowMinutes")}
                            <input type="number" min="1" step="1" required dir="ltr"
                                value={challengeDraft.behavioral_window_minutes || ""}
                                onChange={(e) => setChallengeDraft(
                                    {...challengeDraft, behavioral_window_minutes: e.target.value})} />
                        </label>
                        <label>
                            {t("waf.challengeRateThreshold")}
                            <input type="number" min="1" step="1" required dir="ltr"
                                value={challengeDraft.behavioral_rate_threshold || ""}
                                onChange={(e) => setChallengeDraft(
                                    {...challengeDraft, behavioral_rate_threshold: e.target.value})} />
                        </label>
                        <label>
                            {t("waf.challengeStage2Attempts")}
                            <input type="number" min="1" max="10" step="1" required dir="ltr"
                                value={challengeDraft.stage2_attempts || ""}
                                onChange={(e) => setChallengeDraft(
                                    {...challengeDraft, stage2_attempts: e.target.value})} />
                        </label>
                    </div>
                    <div className="modal-actions">
                        <button type="button" className="btn-ghost" onClick={() => setChallengeOpen(false)}>
                            {t("common.cancel")}
                        </button>
                        <button type="submit" disabled={saving}>{t("common.save")}</button>
                    </div>
                </form>
            </Modal>

            <ConfirmModal
                open={confirmRestore}
                title={t("waf.restoreDefaults")}
                message={t("waf.restoreConfirm")}
                confirmLabel={t("waf.restoreDefaults")}
                onConfirm={restoreDefaults}
                onCancel={() => setConfirmRestore(false)}
            />
        </div>
    );
}
