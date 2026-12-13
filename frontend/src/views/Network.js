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
import "../styles/Network.css";
import "../styles/PageAuditLogs.css";

/**
 * Network page (admin only): interfaces table (name, MAC, state,
 * MTU, IPv4/IPv6, gateway) with add/remove IP, up/down and MTU
 * edit; routing table with add/delete static route; default
 * gateway setting. Every form and every destructive action is a
 * popup — the page itself stays a clean list of tables.
 */
function Network() {
    const {t} = useLanguage();
    const {toast} = useToast();
    const [interfaces, setInterfaces] = useState([]);
    const [routes, setRoutes] = useState([]);
    const [gateway, setGateway] = useState(null);
    const [addrForm, setAddrForm] = useState(null); // {iface}
    const [addrValue, setAddrValue] = useState("");
    const [addrPrefix, setAddrPrefix] = useState("24");
    const [mtuForm, setMtuForm] = useState(null); // {iface, mtu}
    const [routeForm, setRouteForm] = useState(null); // {destination, gateway, interface, metric}
    const [gatewayForm, setGatewayForm] = useState(null); // {gateway, interface}
    const [pendingRemoveAddr, setPendingRemoveAddr] = useState(null); // {iface, address, prefix}
    const [pendingDeleteRoute, setPendingDeleteRoute] = useState(null); // {destination, gateway, interface}
    const [pendingState, setPendingState] = useState(null); // {iface, up: bool}
    const [saving, setSaving] = useState(false);
    const [tab, setTab] = useState("main"); // "main" | "logs"

    const {loading, reload, reloadQuiet, lastUpdated} = useListFetch(
        async () => Promise.all([
            get("/network/interfaces"),
            get("/network/routes"),
        ]),
        [],
        {
            onData: ([ifs, rt]) => {
                setInterfaces(Array.isArray(ifs && ifs.interfaces) ? ifs.interfaces : []);
                setRoutes(Array.isArray(rt && rt.routes) ? rt.routes : []);
                const gws = (ifs && ifs.interfaces ? ifs.interfaces : []).map((i) => i.gateway).filter(Boolean);
                setGateway(gws.length ? gws[0] : null);
            },
            onError: () => { setInterfaces([]); setRoutes([]); setGateway(null); },
        },
    );
    useLiveRefresh(reloadQuiet);

    const openAddAddress = (iface) => {
        setAddrForm({iface});
        setAddrValue("");
        setAddrPrefix("24");
    };

    const handleAddAddress = async (e) => {
        e.preventDefault();
        if (!addrForm || !addrValue.trim()) return;
        setSaving(true);
        try {
            await post(`/network/interfaces/${encodeURIComponent(addrForm.iface)}/addresses`, {
                address: addrValue.trim(),
                prefix: Number(addrPrefix),
            });
            toast.success(t("network.addressAdded"));
            setAddrForm(null);
            reload();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSaving(false);
        }
    };

    const handleRemoveAddress = async () => {
        if (!pendingRemoveAddr) return;
        const {iface, address, prefix} = pendingRemoveAddr;
        setPendingRemoveAddr(null);
        try {
            await del(`/network/interfaces/${encodeURIComponent(iface)}/addresses?address=${encodeURIComponent(address)}&prefix=${encodeURIComponent(prefix)}`);
            toast.success(t("network.addressRemoved"));
            reload();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleStateChange = async () => {
        if (!pendingState) return;
        const {iface, up} = pendingState;
        setPendingState(null);
        try {
            await post(`/network/interfaces/${encodeURIComponent(iface)}/${up ? "up" : "down"}`, {});
            toast.success(up ? t("network.interfaceUp") : t("network.interfaceDown"));
            reload();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleSaveMtu = async (e) => {
        e.preventDefault();
        if (!mtuForm) return;
        setSaving(true);
        try {
            await put(`/network/interfaces/${encodeURIComponent(mtuForm.iface)}/mtu`, {mtu: Number(mtuForm.mtu)});
            toast.success(t("network.mtuUpdated"));
            setMtuForm(null);
            reload();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSaving(false);
        }
    };

    const handleAddRoute = async (e) => {
        e.preventDefault();
        if (!routeForm) return;
        setSaving(true);
        try {
            await post("/network/routes", {
                destination: routeForm.destination.trim(),
                gateway: routeForm.gateway.trim(),
                interface: routeForm.interface || undefined,
                metric: routeForm.metric === "" ? undefined : Number(routeForm.metric),
            });
            toast.success(t("network.routeAdded"));
            setRouteForm(null);
            reload();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSaving(false);
        }
    };

    const handleDeleteRoute = async () => {
        if (!pendingDeleteRoute) return;
        const {destination, gateway: gw, interface: iface} = pendingDeleteRoute;
        setPendingDeleteRoute(null);
        try {
            const qs = new URLSearchParams({destination, gateway: gw || "", interface: iface || ""});
            await del(`/network/routes?${qs.toString()}`);
            toast.success(t("network.routeDeleted"));
            reload();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleSaveGateway = async (e) => {
        e.preventDefault();
        if (!gatewayForm) return;
        setSaving(true);
        try {
            await put("/network/gateway", {
                gateway: gatewayForm.gateway.trim(),
                interface: gatewayForm.interface || undefined,
            });
            toast.success(t("network.gatewayUpdated"));
            setGatewayForm(null);
            reload();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSaving(false);
        }
    };

    const addrList = (list) => (Array.isArray(list) ? list : []);

    return (
        <div className="network-container page-enter">
            <h1 className="gradient-text">{t("network.title")}</h1>
            <div className="page-audit-tabs" role="tablist">
                <button type="button" role="tab" aria-selected={tab === "main"} className={tab === "main" ? "active" : ""} onClick={() => setTab("main")}>{t("network.title")}</button>
                <button type="button" role="tab" aria-selected={tab === "logs"} className={tab === "logs" ? "active" : ""} onClick={() => setTab("logs")}>{t("audit.pageLogs")}</button>
            </div>
            {tab === "main" && (<>
            <div className="toolbar">
                <LiveIndicator lastUpdated={lastUpdated} />
                <button type="button" onClick={() => setRouteForm({destination: "", gateway: "", interface: interfaces[0] ? interfaces[0].name : "", metric: ""})}>
                    <Plus size={16} />{t("network.addRoute")}
                </button>
                <button type="button" className="btn-ghost" onClick={() => setGatewayForm({gateway: gateway || "", interface: interfaces[0] ? interfaces[0].name : ""})}>
                    {t("network.setGateway")}
                </button>
            </div>

            {loading ? (
                <TableSkeleton rows={4} />
            ) : (
                <>
                <section className="glass-card network-gateway" aria-label={t("network.defaultGateway")}>
                    <span>{t("network.defaultGateway")}: <strong className="key-cell" dir="ltr">{gateway || t("network.noGateway")}</strong></span>
                </section>

                <h2 className="network-section-title">{t("network.interfaces")}</h2>
                {interfaces.length === 0 ? (
                    <EmptyState title={t("network.noInterfaces")} />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>{t("network.name")}</th>
                                    <th>{t("network.mac")}</th>
                                    <th>{t("network.state")}</th>
                                    <th>{t("network.mtu")}</th>
                                    <th>{t("network.ipv4")}</th>
                                    <th>{t("network.ipv6")}</th>
                                    <th>{t("network.gateway")}</th>
                                    <th>{t("common.actions")}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {interfaces.map((iface) => (
                                    <tr key={iface.name}>
                                        <td className="key-cell" dir="ltr">{iface.name}</td>
                                        <td className="key-cell" dir="ltr">{iface.mac || "-"}</td>
                                        <td>
                                            <span className={`badge ${iface.state === "up" ? "badge-success" : "badge-warning"}`}>
                                                {iface.state === "up" ? t("network.up") : t("network.down")}
                                            </span>
                                        </td>
                                        <td className="key-cell">{iface.mtu != null ? iface.mtu : "-"}</td>
                                        <td>
                                            <div className="network-addr-list">
                                                {addrList(iface.ipv4).length === 0 && <span className="network-addr-none">-</span>}
                                                {addrList(iface.ipv4).map((a) => (
                                                    <span key={`${a.address}/${a.prefix}`} className="network-addr" dir="ltr">
                                                        {a.address}/{a.prefix}
                                                        <button
                                                            type="button"
                                                            className="network-addr-remove"
                                                            aria-label={t("network.removeAddress")}
                                                            onClick={() => setPendingRemoveAddr({iface: iface.name, address: a.address, prefix: a.prefix})}
                                                        >×</button>
                                                    </span>
                                                ))}
                                            </div>
                                        </td>
                                        <td>
                                            <div className="network-addr-list">
                                                {addrList(iface.ipv6).length === 0 && <span className="network-addr-none">-</span>}
                                                {addrList(iface.ipv6).map((a) => (
                                                    <span key={`${a.address}/${a.prefix}`} className="network-addr" dir="ltr">
                                                        {a.address}/{a.prefix}
                                                        <button
                                                            type="button"
                                                            className="network-addr-remove"
                                                            aria-label={t("network.removeAddress")}
                                                            onClick={() => setPendingRemoveAddr({iface: iface.name, address: a.address, prefix: a.prefix})}
                                                        >×</button>
                                                    </span>
                                                ))}
                                            </div>
                                        </td>
                                        <td className="key-cell" dir="ltr">{iface.gateway || "-"}</td>
                                        <td>
                                            <div className="row-actions">
                                                <button className="btn-ghost" onClick={() => openAddAddress(iface.name)}>{t("network.addAddress")}</button>
                                                <button className="btn-ghost" onClick={() => setMtuForm({iface: iface.name, mtu: String(iface.mtu || 1500)})}>{t("network.editMtu")}</button>
                                                {iface.state === "up" ? (
                                                    <button className="btn-ghost" onClick={() => setPendingState({iface: iface.name, up: false})}>{t("network.bringDown")}</button>
                                                ) : (
                                                    <button className="btn-ghost" onClick={() => setPendingState({iface: iface.name, up: true})}>{t("network.bringUp")}</button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}

                <h2 className="network-section-title">{t("network.routes")}</h2>
                {routes.length === 0 ? (
                    <EmptyState title={t("network.noRoutes")} />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>{t("network.destination")}</th>
                                    <th>{t("network.gateway")}</th>
                                    <th>{t("network.interface")}</th>
                                    <th>{t("network.metric")}</th>
                                    <th>{t("common.actions")}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {routes.map((r, i) => (
                                    <tr key={`${r.destination}-${r.gateway}-${r.interface}-${i}`}>
                                        <td className="key-cell" dir="ltr">{r.destination}</td>
                                        <td className="key-cell" dir="ltr">{r.gateway || "-"}</td>
                                        <td className="key-cell" dir="ltr">{r.interface || "-"}</td>
                                        <td className="key-cell">{r.metric != null ? r.metric : "-"}</td>
                                        <td>
                                            <div className="row-actions">
                                                <button className="delete-btn" onClick={() => setPendingDeleteRoute({destination: r.destination, gateway: r.gateway, interface: r.interface})}>{t("common.delete")}</button>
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
            {tab === "logs" && (<PageAuditLogs scope="network" />)}

            <Modal
                open={addrForm !== null}
                title={t("network.addAddress")}
                onClose={() => setAddrForm(null)}
            >
                {addrForm && (
                    <form className="network-form" onSubmit={handleAddAddress}>
                        <p className="network-form-iface"><span className="key-cell" dir="ltr">{addrForm.iface}</span></p>
                        <div className="form-grid">
                            <label>
                                {t("network.address")}
                                <input type="text" dir="ltr" required placeholder="192.168.0.10" value={addrValue} onChange={(e) => setAddrValue(e.target.value)} />
                            </label>
                            <label>
                                {t("network.prefix")}
                                <input type="number" min="0" max="128" required value={addrPrefix} onChange={(e) => setAddrPrefix(e.target.value)} />
                            </label>
                        </div>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={() => setAddrForm(null)}>{t("common.cancel")}</button>
                            <button type="submit" disabled={saving}>{t("common.add")}</button>
                        </div>
                    </form>
                )}
            </Modal>

            <Modal
                open={mtuForm !== null}
                title={t("network.editMtu")}
                onClose={() => setMtuForm(null)}
            >
                {mtuForm && (
                    <form className="network-form" onSubmit={handleSaveMtu}>
                        <p className="network-form-iface"><span className="key-cell" dir="ltr">{mtuForm.iface}</span></p>
                        <div className="form-grid">
                            <label>
                                {t("network.mtu")}
                                <input type="number" min="68" max="9000" required value={mtuForm.mtu} onChange={(e) => setMtuForm({...mtuForm, mtu: e.target.value})} />
                            </label>
                        </div>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={() => setMtuForm(null)}>{t("common.cancel")}</button>
                            <button type="submit" disabled={saving}>{t("common.save")}</button>
                        </div>
                    </form>
                )}
            </Modal>

            <Modal
                open={routeForm !== null}
                title={t("network.addRoute")}
                onClose={() => setRouteForm(null)}
            >
                {routeForm && (
                    <form className="network-form" onSubmit={handleAddRoute}>
                        <div className="form-grid">
                            <label>
                                {t("network.destination")}
                                <input type="text" dir="ltr" required placeholder="10.0.0.0/8" value={routeForm.destination} onChange={(e) => setRouteForm({...routeForm, destination: e.target.value})} />
                            </label>
                            <label>
                                {t("network.gateway")}
                                <input type="text" dir="ltr" required placeholder="192.168.0.1" value={routeForm.gateway} onChange={(e) => setRouteForm({...routeForm, gateway: e.target.value})} />
                            </label>
                            <label>
                                {t("network.interface")}
                                <select value={routeForm.interface} onChange={(e) => setRouteForm({...routeForm, interface: e.target.value})}>
                                    <option value="">{t("common.all")}</option>
                                    {interfaces.map((i) => (
                                        <option key={i.name} value={i.name}>{i.name}</option>
                                    ))}
                                </select>
                            </label>
                            <label>
                                {t("network.metric")}
                                <input type="number" min="0" value={routeForm.metric} onChange={(e) => setRouteForm({...routeForm, metric: e.target.value})} />
                            </label>
                        </div>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={() => setRouteForm(null)}>{t("common.cancel")}</button>
                            <button type="submit" disabled={saving}>{t("common.add")}</button>
                        </div>
                    </form>
                )}
            </Modal>

            <Modal
                open={gatewayForm !== null}
                title={t("network.setGateway")}
                onClose={() => setGatewayForm(null)}
            >
                {gatewayForm && (
                    <form className="network-form" onSubmit={handleSaveGateway}>
                        <div className="form-grid">
                            <label>
                                {t("network.gateway")}
                                <input type="text" dir="ltr" required placeholder="192.168.0.1" value={gatewayForm.gateway} onChange={(e) => setGatewayForm({...gatewayForm, gateway: e.target.value})} />
                            </label>
                            <label>
                                {t("network.interface")}
                                <select value={gatewayForm.interface} onChange={(e) => setGatewayForm({...gatewayForm, interface: e.target.value})}>
                                    <option value="">{t("common.all")}</option>
                                    {interfaces.map((i) => (
                                        <option key={i.name} value={i.name}>{i.name}</option>
                                    ))}
                                </select>
                            </label>
                        </div>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={() => setGatewayForm(null)}>{t("common.cancel")}</button>
                            <button type="submit" disabled={saving}>{t("common.save")}</button>
                        </div>
                    </form>
                )}
            </Modal>

            <ConfirmModal
                open={pendingRemoveAddr !== null}
                title={t("network.removeAddress")}
                message={t("network.confirmRemoveAddress")}
                onConfirm={handleRemoveAddress}
                onCancel={() => setPendingRemoveAddr(null)}
            />
            <ConfirmModal
                open={pendingDeleteRoute !== null}
                message={t("network.confirmDeleteRoute")}
                onConfirm={handleDeleteRoute}
                onCancel={() => setPendingDeleteRoute(null)}
            />
            <ConfirmModal
                open={pendingState !== null}
                title={pendingState && pendingState.up ? t("network.bringUp") : t("network.bringDown")}
                message={pendingState && pendingState.up ? t("network.interfaceUp") : t("network.interfaceDown")}
                confirmLabel={pendingState && pendingState.up ? t("network.bringUp") : t("network.bringDown")}
                danger={pendingState ? !pendingState.up : true}
                onConfirm={handleStateChange}
                onCancel={() => setPendingState(null)}
            />
        </div>
    );
}

export default Network;
