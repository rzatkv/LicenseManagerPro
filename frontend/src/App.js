import React from "react";
import {BrowserRouter, HashRouter, Routes, Route, Navigate} from "react-router-dom";
import Login from "./pages/Login";
import ResetPassword from "./pages/ResetPassword";
import SocialCallback from "./pages/SocialCallback";
import Dashboard from "./pages/Dashboard";
import Settings from "./pages/Settings";
import LicenseList from "./pages/LicenseList";
import APIKeyList from "./pages/APIKeyList";
import UserManagement from "./pages/UserManagement";
import About from "./pages/About";
import Products from "./pages/Products";
import ProductGroups from "./pages/ProductGroups";
import ApiDocs from "./pages/ApiDocs";
import AuditLogs from "./pages/AuditLogs";
import Blacklist from "./pages/Blacklist";
import Downloads from "./pages/Downloads";
import Notifications from "./pages/Notifications";
import CalendarEvents from "./pages/CalendarEvents";
import Ippanel from "./pages/Ippanel";
import Roles from "./pages/Roles";
import AdminSessions from "./pages/AdminSessions";
import Profile from "./pages/Profile";
import Layout from "./components/Layout";
import AppBackdrop from "./components/AppBackdrop";
import ErrorBoundary from "./components/ErrorBoundary";
import {ToastProvider} from "./components/Toast";
import {LanguageProvider} from "./i18n";
import {ThemeProvider} from "./theme";
import {CalendarSystemProvider} from "./calendarSystem";
import {AnimationSettingsProvider} from "./animationSettings";
import {isAuthenticated, getCurrentRole} from "./utils/auth";
import {DEMO_MODE} from "./config";

function ProtectedRoute({children}) {
    return isAuthenticated() ? children : <Navigate to="/" replace/>;
}

function AdminRoute({children}) {
    if (!isAuthenticated()) return <Navigate to="/" replace/>;
    return getCurrentRole() === "admin" ? children : <Navigate to="/dashboard" replace/>;
}

const Router = DEMO_MODE ? HashRouter : BrowserRouter;

// First path segment of every route the app owns (v3.0.37): used to
// tell a subpath mount apart from a route. A non-demo build served
// under a subpath (e.g. https://host/LicenseManagerPro/) used to see
// pathname "/LicenseManagerPro/", match NO top-level route, fall into
// ProtectedRoute's "*" child, and — unauthenticated — Navigate to "/":
// the host root, OUTSIDE the app. The login page still rendered
// (client-side, no reload) but at the wrong URL, the logo 404'd
// ("./logo.svg" resolved against "/"), and a refresh at "/" lost the
// app entirely (directory listing / host-root 404 — a blank login
// page). The mount is the first segment whenever it is NOT one of
// our own routes; at the real root host (mrwhmcs.ir) the first
// segment is always a route (or absent), so the basename stays "".
const KNOWN_FIRST_SEGMENTS = new Set([
    "dashboard", "products", "product-groups", "licenses", "api-keys",
    "users", "roles", "admin-sessions", "profile", "audit-logs", "languages", "docs",
    "settings", "about", "blacklist", "downloads", "notifications",
    "calendar-events", "ippanel", "admins", "reset-password", "login",
    "auth",
]);
function getRouterBasename() {
    if (typeof window === "undefined") return "";
    const segments = window.location.pathname.split("/").filter(Boolean);
    if (segments.length === 0) return "";
    if (KNOWN_FIRST_SEGMENTS.has(segments[0])) return "";
    return `/${segments[0]}`;
}

// Top-level catch-all (v3.0.37): the v3.0.26 catch-all only lived
// INSIDE ProtectedRoute, so an unauthenticated visit to any URL that
// is not "/" — /login (there was no such route at all), a bookmarked
// deep link, a typo — matched no top-level route and rendered a
// blank #root. Now every unknown URL lands on the login page when
// logged out (or the dashboard when logged in); no URL can ever
// render blank again.
function FallbackRoute() {
    return isAuthenticated() ? <Navigate to="/dashboard" replace /> : <Login />;
}

function App() {
    return (
        <ThemeProvider>
            <CalendarSystemProvider>
            <AnimationSettingsProvider>
            <AppBackdrop />
            <LanguageProvider>
                <ToastProvider>
                <Router basename={DEMO_MODE ? undefined : getRouterBasename()}>
                    <Routes>
                        <Route path="/" element={<Login/>}/>
                        {/* v3.0.37: /login is the natural login URL — it
                            never existed as a route, so a typed or
                            bookmarked /login rendered a blank page. */}
                        <Route path="/login" element={<Login/>}/>
                        <Route path="/reset-password" element={<ResetPassword/>}/>
                        <Route path="/auth/callback" element={<SocialCallback/>}/>
                        <Route element={<ProtectedRoute><ErrorBoundary><Layout/></ErrorBoundary></ProtectedRoute>}>
                            <Route path="/dashboard" element={<Dashboard/>}/>
                            <Route path="/products" element={<Products/>}/>
                            <Route path="/product-groups" element={<ProductGroups/>}/>
                            <Route path="/licenses" element={<LicenseList/>}/>
                            <Route path="/api-keys" element={<APIKeyList/>}/>
                            <Route path="/users" element={<UserManagement/>}/>
                            <Route path="/roles" element={<AdminRoute><Roles/></AdminRoute>}/>
                            <Route path="/admin-sessions" element={<AdminRoute><AdminSessions/></AdminRoute>}/>
                            <Route path="/profile" element={<Profile/>}/>
                            <Route path="/audit-logs" element={<AuditLogs/>}/>
                            <Route path="/languages" element={<Navigate to="/settings?tab=languages" replace />} />
                            <Route path="/docs" element={<ApiDocs/>}/>
                            <Route path="/settings" element={<Settings/>}/>
                            <Route path="/about" element={<About/>}/>
                            <Route path="/blacklist" element={<Blacklist/>}/>
                            <Route path="/downloads" element={<Downloads/>}/>
                            <Route path="/notifications" element={<Notifications/>}/>
                            <Route path="/calendar-events" element={<CalendarEvents/>}/>
                            <Route path="/ippanel" element={<Ippanel/>}/>
                            {/* v3.0.26: /admins is not a page — admin management
                                lives at /users (and /roles). The sidebar never
                                linked here, but a typed/bookmarked #/admins
                                matched NO route and rendered a blank page.
                                Redirect it to Users instead. */}
                            <Route path="/admins" element={<Navigate to="/users" replace />} />
                            {/* v3.0.26: catch-all — NO unknown URL may ever
                                render a blank page again; unknown authed
                                URLs land on the dashboard. (Unauthenticated
                                visits still hit ProtectedRoute first and go
                                to the login page.) */}
                            <Route path="*" element={<Navigate to="/dashboard" replace />} />
                        </Route>
                        {/* v3.0.37: top-level catch-all — see FallbackRoute
                            above. No URL may ever render a blank page. */}
                        <Route path="*" element={<FallbackRoute/>} />
                    </Routes>
                </Router>
                </ToastProvider>
            </LanguageProvider>
            </AnimationSettingsProvider>
            </CalendarSystemProvider>
        </ThemeProvider>
    );
}

export default App;
