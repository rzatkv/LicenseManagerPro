"use client";
import React, {useState, useEffect, useRef, useCallback} from "react";
import {get, post} from "../utils/api";
import {API_BASE_URL} from "../config";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import Modal from "../components/Modal";
import OtpInput, {normalizeOtpDigits} from "../components/OtpInput";
import PageAuditLogs from "../components/PageAuditLogs";
import {Plug, Unplug, RotateCw} from "lucide-react";
import "@xterm/xterm/css/xterm.css";
import "../styles/Terminal.css";
import "../styles/PageAuditLogs.css";

/**
 * Web terminal page (terminal round): an aaPanel-like root terminal
 * under the add-ons submenu, next to firewall/network/database.
 *
 * Flow: GET /terminal/config says which gate the main admin chose
 * (account password OR a 6-digit TOTP code); the gate popup collects
 * it, POST /terminal/verify trades it for a short-lived single-use
 * ticket, and the WebSocket /terminal/ws?ticket=... carries the
 * session. Client frames are JSON text ({type:"input",data} /
 * {type:"resize",cols,rows}); server frames are raw terminal output
 * as text. A blocked command is refused server-side and the refusal
 * ("Permission denied: you are not allowed to use this command.")
 * arrives inside the output stream — the main admin is exempt.
 *
 * Demo mode has no server and no real shell: the config/verify calls
 * hit the demo mock (gate password = the demo account password, TOTP
 * code = the demo 2FA code) and the "session" is a local canned shell
 * (help/whoami/pwd/ls/echo/date/uname, the blocked list honoured with
 * the exact refusal line). The demo branch tests the build-time env
 * literal directly — the same folding rule as utils/api.js — so the
 * mock shell is eliminated from live bundles.
 */

const DEMO_BLOCKED_DEFAULT = ["rm", "reboot", "shutdown"];

function wsUrl(ticket) {
    // API_BASE_URL is http(s)://host/api on the live panel (or a
    // relative path behind a proxy) — the socket lives under the
    // same base, ws/wss matching the page/API scheme.
    const base = new URL(API_BASE_URL, window.location.origin);
    base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
    base.pathname = `${base.pathname.replace(/\/$/, "")}/terminal/ws`;
    base.search = `?ticket=${encodeURIComponent(ticket)}`;
    return base.toString();
}

function Terminal() {
    const {t} = useLanguage();
    const {toast} = useToast();
    const [tab, setTab] = useState("main"); // "main" | "logs"
    const [gateMode, setGateMode] = useState(null); // "password" | "totp"
    const [configError, setConfigError] = useState(null);
    const [gateOpen, setGateOpen] = useState(false);
    const [gateValue, setGateValue] = useState("");
    const [gateError, setGateError] = useState(null);
    const [verifying, setVerifying] = useState(false);
    // "disconnected" | "connecting" | "connected"
    const [status, setStatus] = useState("disconnected");
    const [hasConnected, setHasConnected] = useState(false);

    const hostRef = useRef(null);
    const termRef = useRef(null);
    const fitRef = useRef(null);
    const wsRef = useRef(null);
    const demoRef = useRef(null); // demo shell handle while it runs
    const statusRef = useRef(status);
    statusRef.current = status;
    // t() inside socket callbacks must not go stale.
    const tRef = useRef(t);
    tRef.current = t;

    const writeOut = useCallback((data) => {
        if (termRef.current) termRef.current.write(data);
    }, []);

    const sendResize = useCallback(() => {
        const term = termRef.current;
        if (!term) return;
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({type: "resize", cols: term.cols, rows: term.rows}));
        }
    }, []);

    const fit = useCallback(() => {
        try {
            if (fitRef.current) fitRef.current.fit();
        } catch (e) { /* host not laid out yet */ }
        sendResize();
    }, [sendResize]);

    // ---- Demo shell (demo builds only) ------------------------------
    // The mock shell lives in ./terminalDemoShell and is imported
    // only inside the demo branch below — the build-time literal
    // folds in live builds and the import (with the shell) is
    // eliminated, exactly like utils/demoData.js.
    const startDemoShell = useCallback(async () => {
        // Honour the blocked list the main admin saved in Settings
        // (demo mock); fall back to the seeded default.
        let blocked = DEMO_BLOCKED_DEFAULT;
        try {
            const res = await get("/settings/terminal_blocked_commands");
            const parsed = JSON.parse((res && res.value) || "[]");
            if (Array.isArray(parsed)) blocked = parsed.map(String);
        } catch (e) { /* keep the default list */ }
        const {createDemoShell} = await import("./terminalDemoShell");
        const shell = createDemoShell({
            write: writeOut,
            clear: () => { if (termRef.current) termRef.current.clear(); },
            onExit: () => {
                demoRef.current = null;
                setStatus("disconnected");
            },
            blocked,
        });
        demoRef.current = shell;
        setStatus("connected");
        setHasConnected(true);
        shell.start();
        if (termRef.current) termRef.current.focus();
    }, [writeOut]);

    // ---- Live WebSocket ---------------------------------------------
    const startSocket = useCallback((ticket) => {
        setStatus("connecting");
        let ws;
        try {
            ws = new WebSocket(wsUrl(ticket));
        } catch (e) {
            setStatus("disconnected");
            toast.error(tRef.current("terminal.connectionFailed"));
            return;
        }
        wsRef.current = ws;
        ws.onopen = () => {
            setStatus("connected");
            setHasConnected(true);
            fit();
            if (termRef.current) termRef.current.focus();
        };
        ws.onmessage = (event) => {
            // Server frames are JSON: {type:"output",data} for PTY
            // output, {type:"error",message} / {type:"exit",code} for
            // lifecycle. Anything unparseable is written raw.
            const handle = (text) => {
                try {
                    const frame = JSON.parse(text);
                    if (frame && frame.type === "output") {
                        writeOut(frame.data || "");
                        return;
                    }
                    if (frame && frame.type === "error") {
                        writeOut(`\r\n${frame.message || ""}\r\n`);
                        return;
                    }
                    if (frame && frame.type === "exit") return;
                } catch (e) { /* raw output */ }
                writeOut(text);
            };
            if (typeof event.data === "string") {
                handle(event.data);
            } else if (event.data instanceof Blob) {
                event.data.text().then(handle).catch(() => {});
            } else if (event.data instanceof ArrayBuffer) {
                handle(new TextDecoder().decode(event.data));
            }
        };
        ws.onerror = () => {
            // The close event right after carries the state change;
            // surface one honest toast here.
            toast.error(tRef.current("terminal.connectionFailed"));
        };
        ws.onclose = () => {
            if (wsRef.current === ws) wsRef.current = null;
            setStatus((prev) => {
                if (prev === "connected") {
                    writeOut("\r\n");
                    toast.info(tRef.current("terminal.connectionClosed"));
                }
                return "disconnected";
            });
        };
    }, [fit, toast, writeOut]);

    const disconnect = useCallback(() => {
        demoRef.current = null;
        const ws = wsRef.current;
        wsRef.current = null;
        if (ws) {
            ws.onclose = null;
            ws.onerror = null;
            try { ws.close(); } catch (e) { /* already closed */ }
        }
        setStatus("disconnected");
    }, []);

    // ---- xterm lifecycle ---------------------------------------------
    useEffect(() => {
        let disposed = false;
        let resizeObserver = null;
        (async () => {
            const [{Terminal: XTerm}, {FitAddon}] = await Promise.all([
                import("@xterm/xterm"),
                import("@xterm/addon-fit"),
            ]);
            if (disposed || !hostRef.current) return;
            const term = new XTerm({
                cursorBlink: true,
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace",
                fontSize: 14,
                scrollback: 5000,
                theme: {
                    background: "#0b1020",
                    foreground: "#e6e9f5",
                    cursor: "#e6e9f5",
                    selectionBackground: "rgba(124, 92, 191, 0.45)",
                },
            });
            const fitAddon = new FitAddon();
            term.loadAddon(fitAddon);
            term.open(hostRef.current);
            termRef.current = term;
            fitRef.current = fitAddon;
            term.onData((data) => {
                if (demoRef.current) {
                    demoRef.current.input(data);
                    return;
                }
                const ws = wsRef.current;
                if (ws && ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({type: "input", data}));
                }
            });
            fit();
            if (typeof ResizeObserver !== "undefined" && hostRef.current) {
                resizeObserver = new ResizeObserver(() => fit());
                resizeObserver.observe(hostRef.current);
            }
        })();
        return () => {
            disposed = true;
            if (resizeObserver) resizeObserver.disconnect();
            disconnect();
            if (termRef.current) {
                termRef.current.dispose();
                termRef.current = null;
                fitRef.current = null;
            }
        };
        // Mount-only: the terminal instance lives for the page's life.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // The terminal host unmounts while the logs tab shows (the tab
    // switch below keeps it mounted but hidden instead, so a live
    // session survives a peek at the logs); refit when it returns.
    useEffect(() => {
        if (tab === "main") fit();
    }, [tab, fit]);

    // ---- Gate ---------------------------------------------------------
    const loadConfig = useCallback(async () => {
        try {
            const cfg = await get("/terminal/config");
            setGateMode(cfg && cfg.gate_mode === "totp" ? "totp" : "password");
            setConfigError(null);
            return true;
        } catch (err) {
            setConfigError(err.message || tRef.current("common.error"));
            return false;
        }
    }, []);

    useEffect(() => { loadConfig(); }, [loadConfig]);

    const openGate = async () => {
        if (statusRef.current !== "disconnected") return;
        if (!gateMode) {
            const ok = await loadConfig();
            if (!ok) return;
        }
        setGateValue("");
        setGateError(null);
        setGateOpen(true);
    };

    const submitGate = async (e) => {
        e.preventDefault();
        if (verifying) return;
        const value = gateMode === "totp" ? normalizeOtpDigits(gateValue) : gateValue;
        if (!value) {
            setGateError(t(gateMode === "totp" ? "terminal.gateCodeRequired" : "terminal.gatePasswordRequired"));
            return;
        }
        setVerifying(true);
        setGateError(null);
        try {
            const res = await post("/terminal/verify", gateMode === "totp" ? {code: value} : {password: value});
            setGateOpen(false);
            setGateValue("");
            if (process.env.NEXT_PUBLIC_DEMO_MODE === "true") {
                await startDemoShell();
            } else {
                startSocket(res && res.ticket);
            }
        } catch (err) {
            // 400/401/403/429 all carry a detail — show it in the
            // popup and stay open so the admin can retry.
            setGateError(err.message || t("common.error"));
        } finally {
            setVerifying(false);
        }
    };

    const statusLabel = t(
        status === "connected" ? "terminal.statusConnected"
            : status === "connecting" ? "terminal.statusConnecting"
                : "terminal.statusDisconnected"
    );

    return (
        <div className="terminal-container page-enter">
            <h1 className="gradient-text">{t("terminal.title")}</h1>
            <div className="page-audit-tabs" role="tablist">
                <button type="button" role="tab" aria-selected={tab === "main"} className={tab === "main" ? "active" : ""} onClick={() => setTab("main")}>{t("terminal.title")}</button>
                <button type="button" role="tab" aria-selected={tab === "logs"} className={tab === "logs" ? "active" : ""} onClick={() => setTab("logs")}>{t("audit.pageLogs")}</button>
            </div>

            {/* Kept mounted (hidden) under the logs tab so switching
                tabs never kills a live session. */}
            <div hidden={tab !== "main"}>
                <div className="toolbar terminal-toolbar">
                    <span className={`badge terminal-status ${status === "connected" ? "badge-success" : status === "connecting" ? "badge-warning" : "badge-danger"}`} role="status">
                        {statusLabel}
                    </span>
                    {status === "disconnected" ? (
                        <button type="button" onClick={openGate} data-testid="terminal-connect">
                            {hasConnected ? <RotateCw size={16} /> : <Plug size={16} />}
                            {hasConnected ? t("terminal.reconnect") : t("terminal.connect")}
                        </button>
                    ) : (
                        <button type="button" className="btn-danger" onClick={disconnect} data-testid="terminal-disconnect">
                            <Unplug size={16} />{t("terminal.disconnect")}
                        </button>
                    )}
                </div>

                {configError && (
                    <div className="glass-card terminal-error" role="alert">{configError}</div>
                )}

                <section className="glass-card terminal-card" aria-label={t("terminal.title")}>
                    {/* The shell itself is LTR English, always — even
                        inside the Persian RTL panel. */}
                    <div className="terminal-host" dir="ltr" ref={hostRef} data-testid="terminal-host" />
                </section>
                <p className="hint terminal-hint">{t("terminal.hint")}</p>
            </div>

            {tab === "logs" && (<PageAuditLogs scope="terminal" />)}

            <Modal open={gateOpen} title={t("terminal.gateTitle")} onClose={() => setGateOpen(false)}>
                <form className="terminal-gate-form" onSubmit={submitGate}>
                    <p className="hint">
                        {t(gateMode === "totp" ? "terminal.gateTotpHint" : "terminal.gatePasswordHint")}
                    </p>
                    {gateMode === "totp" ? (
                        <div className="terminal-gate-otp" dir="ltr">
                            <OtpInput
                                value={gateValue}
                                onChange={setGateValue}
                                disabled={verifying}
                                autoFocus
                                length={6}
                            />
                        </div>
                    ) : (
                        <label className="terminal-gate-field">
                            {t("terminal.password")}
                            <input
                                type="password"
                                dir="ltr"
                                autoComplete="current-password"
                                autoFocus
                                value={gateValue}
                                disabled={verifying}
                                onChange={(e) => setGateValue(e.target.value)}
                                data-testid="terminal-gate-password"
                            />
                        </label>
                    )}
                    {gateError && (
                        <div className="terminal-gate-error" role="alert">{gateError}</div>
                    )}
                    <div className="modal-actions">
                        <button type="button" className="btn-ghost" onClick={() => setGateOpen(false)}>{t("common.cancel")}</button>
                        <button type="submit" disabled={verifying} data-testid="terminal-gate-submit">
                            {t("terminal.verifyAndConnect")}
                        </button>
                    </div>
                </form>
            </Modal>
        </div>
    );
}

export default Terminal;
