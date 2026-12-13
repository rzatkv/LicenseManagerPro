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
import Firewall from "./pages/Firewall";
import Network from "./pages/Network";
import Database from "./pages/Database";
import Roles from "./pages/Roles";
import Profile from "./pages/Profile";
import Layout from "./components/Layout";
import AccessDenied from "./components/AccessDenied";
import {AccentCycle} from "./components/AccentCycle";
import ErrorBoundary from "./components/ErrorBoundary";
import {ToastProvider} from "./components/Toast";
import {LanguageProvider} from "./i18n";
import {ThemeProvider} from "./theme";
import {CalendarSystemProvider} from "./calendarSystem";
import {isAuthenticated, getCurrentRole, hasPermission} from "./utils/auth";
import {DEMO_MODE} from "./config";

function ProtectedRoute({children}) {
    return isAuthenticated() ? children : <Navigate to="/" replace/>;
}

function AdminRoute({children}) {
    if (!isAuthenticated()) return <Navigate to="/" replace/>;
    return getCurrentRole() === "admin" ? children : <Navigate to="/dashboard" replace/>;
}

// Permission-aware route guard (audit-logs round): the page renders
// only when the user holds `permission` (admin "*" passes via
// hasPermission). Without it the route renders an access-denied state
// — never the page, never a redirect that would hide the denial.
// Security (Reza 2026-12-13): this guard is presentation only. The
// server enforces the same keys on every API the page calls
// (require_permission → 403), so hiding a menu item or a route here
// never substitutes for server-side authorization.
function PermissionRoute({permission, children}) {
    if (!isAuthenticated()) return <Navigate to="/" replace/>;
    return hasPermission(permission) ? children : <AccessDenied/>;
}

const Router = DEMO_MODE ? HashRouter : BrowserRouter;

function App() {
    return (
        <ThemeProvider>
            <AccentCycle />
            <CalendarSystemProvider>
            <LanguageProvider>
                <ToastProvider>
                <Router>
                    <Routes>
                        <Route path="/" element={<Login/>}/>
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
                            <Route path="/firewall" element={<PermissionRoute permission="firewall:read"><Firewall/></PermissionRoute>}/>
                            <Route path="/network" element={<PermissionRoute permission="network:read"><Network/></PermissionRoute>}/>
                            <Route path="/database" element={<PermissionRoute permission="database:read"><Database/></PermissionRoute>}/>
                        </Route>
                    </Routes>
                </Router>
                </ToastProvider>
            </LanguageProvider>
            </CalendarSystemProvider>
        </ThemeProvider>
    );
}

export default App;
