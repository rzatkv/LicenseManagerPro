/**
 * SocialCallback tests — E#1 (security audit, 2026-12-13).
 *
 * The migration left `navigate` (react-router) in the effect dep
 * array while the component itself uses Next's useRouter/router —
 * `navigate` was never declared, so rendering the callback threw
 * `ReferenceError: navigate is not defined` and Google/GitHub login
 * was broken. The render test below reproduces that crash; the
 * login/link tests assert the callback exchanges the code and
 * navigates without crashing.
 *
 * Pattern follows AccentCycle.test.js: react-dom/client + act, no
 * testing library. next/navigation, the API layer, i18n, Toast and
 * lucide-react are mocked; window.location + sessionStorage carry
 * the OAuth round-trip state exactly like the real flow.
 */
import React, {act} from "react";
import {createRoot} from "react-dom/client";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockPost = jest.fn();
const mockGet = jest.fn();
const mockToastSuccess = jest.fn();

jest.mock("next/navigation", () => ({
    useRouter: () => ({push: mockPush, replace: mockReplace}),
}));
jest.mock("next/link", () => ({href, children}) => {
    const React = require("react");
    return React.createElement("a", {href}, children);
});
jest.mock("../utils/api", () => ({
    get: (...args) => mockGet(...args),
    post: (...args) => mockPost(...args),
}));
jest.mock("../i18n", () => ({
    useLanguage: () => ({t: (k) => k, lang: "en"}),
}));
jest.mock("../components/Toast", () => ({
    useToast: () => ({toast: {success: mockToastSuccess, error: jest.fn()}}),
}));
jest.mock("../utils/socialAuth", () => ({
    getSocialRedirectUri: () => "https://panel.example/auth/callback",
}));
jest.mock("lucide-react", () => ({
    LogIn: () => null,
}));

import SocialCallback from "./SocialCallback";

describe("SocialCallback", () => {
    let container;
    let root;

    beforeEach(() => {
        container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
        jest.clearAllMocks();
        localStorage.clear();
        sessionStorage.clear();
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
    });

    const renderCallback = async () => {
        await act(async () => {
            root.render(<SocialCallback />);
        });
        // Flush the async effect (code exchange + profile fetch).
        await act(async () => {});
        await act(async () => {});
    };

    test("login intent exchanges the code and navigates to /admin/dashboard", async () => {
        window.history.pushState({}, "", "/admin/auth/callback?code=authcode123&state=google:login:nonce1");
        sessionStorage.setItem("lmp-oauth-state", "google:login:nonce1");
        mockPost.mockResolvedValue({access_token: "jwt-1"});
        mockGet.mockResolvedValue({id: 1, email: "admin@example.com", role: "admin", display_name: "Admin"});

        await renderCallback();

        expect(mockPost).toHaveBeenCalledWith("/auth/google", {
            code: "authcode123",
            redirect_uri: "https://panel.example/auth/callback",
        });
        expect(localStorage.getItem("token")).toBe("jwt-1");
        expect(mockPush).toHaveBeenCalledWith("/admin/dashboard");
    });

    test("link intent sends the step-up password and navigates to /admin/profile", async () => {
        window.history.pushState({}, "", "/admin/auth/callback?code=authcode456&state=github:link:nonce2");
        sessionStorage.setItem("lmp-oauth-state", "github:link:nonce2");
        // Audit fix F2: Profile stores the confirmed current password
        // here before the OAuth redirect; the callback sends it with
        // the link exchange and removes it immediately after.
        sessionStorage.setItem("lmp-oauth-link-password", "current-pw");
        mockPost.mockResolvedValue({linked: true});

        await renderCallback();

        expect(mockPost).toHaveBeenCalledWith("/auth/github/link", {
            code: "authcode456",
            redirect_uri: "https://panel.example/auth/callback",
            current_password: "current-pw",
        });
        expect(sessionStorage.getItem("lmp-oauth-link-password")).toBeNull();
        expect(mockPush).toHaveBeenCalledWith("/admin/profile");
    });

    test("login intent with 2FA step-up stashes temp token, stores no empty token", async () => {
        window.history.pushState({}, "", "/admin/auth/callback?code=authcode789&state=google:login:nonce3");
        sessionStorage.setItem("lmp-oauth-state", "google:login:nonce3");
        mockPost.mockResolvedValue({access_token: "", requires_2fa: true, temp_token: "temp-1", twofa_channel: "totp"});

        await renderCallback();

        expect(localStorage.getItem("token")).toBeNull();
        expect(mockPush).not.toHaveBeenCalled();
        expect(mockReplace).toHaveBeenCalledWith("/admin/login");
        expect(JSON.parse(sessionStorage.getItem("lmp-pending-2fa"))).toEqual({
            temp_token: "temp-1", twofa_channel: "totp",
        });
    });

    test("missing code shows an error instead of crashing", async () => {
        window.history.pushState({}, "", "/admin/auth/callback");

        await renderCallback();

        expect(container.textContent).toContain("social.missingCode");
        expect(mockPush).not.toHaveBeenCalled();
    });
});
