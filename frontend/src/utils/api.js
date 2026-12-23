"use client";
import {API_BASE_URL} from "../config";
import {handleSessionExpired, isSessionExpiredDetail} from "./auth";
// v3.0.6 (security, M7): demoData is loaded LAZILY, only in demo mode.
// It used to be a static import, so the demo mock (demo users, demo API
// keys, the demo 2FA code) shipped inside EVERY production bundle even
// though it never ran there. A dynamic import keeps it in a separate
// chunk that only the demo build loads; the main bundle carries no
// demo secrets at all.
// Audit E#5 (2026-12-13): the dynamic import ALONE did not remove the
// chunk from production builds — the bundler still emitted it. The
// demo branches below therefore test the build-time env literal
// directly (`process.env.NEXT_PUBLIC_DEMO_MODE === "true"`, inlined
// as "false" by the `env` default in next.config.js) instead of the
// imported DEMO_MODE binding: a cross-module binding stays a runtime
// read the minifier cannot fold, while the literal folds in-module
// and the dead branch — with its import — is eliminated. Do NOT
// "simplify" these back to DEMO_MODE; that re-ships the demo secrets.
const loadMockRequest = async () => (await import("./demoData")).mockRequest;

const authHeaders = () => {
    const token = localStorage.getItem("token");
    return token ? {Authorization: `Bearer ${token}`} : {};
};

// Shared error parsing for non-2xx responses (v3.0.6): getList used to
// re-implement this inline instead of calling handleResponse.
// Login audit 2026-12-14: login-step endpoints must never trigger
// the session-expiry redirect — their 401s are credential answers
// (e.g. "User not found or inactive" from a temp token), and the
// never-settling promise would swallow the error + skip finallys.
const AUTH_STEP_ENDPOINTS = [
    "/auth/login", "/auth/verify-2fa", "/auth/2fa/resend-login",
    "/auth/phone/request-code", "/auth/phone/verify",
    "/auth/telegram", "/auth/google", "/auth/github",
    "/auth/forgot-password", "/auth/reset-password",
];
const isAuthStepEndpoint = (endpoint) =>
    AUTH_STEP_ENDPOINTS.some((prefix) => String(endpoint || "").startsWith(prefix));

const throwForBadResponse = async (response, endpoint) => {
    if (response.ok) return;
    let detail = `Error: ${response.status}`;
    let parsed = null;
    try {
        const err = await response.json();
        parsed = err;
        detail = err.detail || detail;
    } catch (e) {
        // Keep the status-based message when the body is not JSON.
    }
    // A dict detail (e.g. the 429 cooldown/blocked answers from the
    // phone-login endpoints) becomes "[object Object]" through
    // new Error() and its machine-readable fields are lost — keep
    // its .message as the readable text and attach the parsed body
    // so callers can read err.detail.error /
    // err.detail.retry_after_seconds.
    // Session expiry (2026-12-14): a session 401 anywhere returns
    // the user to the login page automatically — never surface the
    // raw "Token has expired" detail. The promise never settles:
    // the page is unloading, and rejecting would let the caller
    // toast the error first.
    if (!isAuthStepEndpoint(endpoint) && isSessionExpiredDetail(response.status, detail)) {
        handleSessionExpired();
        await new Promise(() => {});
    }
    const message = typeof detail === "string" ? detail : (detail && detail.message) || `Error: ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    if (parsed && parsed.detail !== undefined) error.detail = parsed.detail;
    throw error;
};

const handleResponse = async (response, endpoint) => {
    await throwForBadResponse(response, endpoint);
    // v3.0.23: 204 No Content (e.g. DELETE /calendar-events/{id})
    // carries no body — response.json() would throw on the empty body.
    if (response.status === 204) return null;
    return response.json();
};

// Single implementation behind get/post/put/del (v3.0.6 — the four verbs
// used to be four copies of the same ~15-line block: demo branch ->
// mockRequest -> log -> rethrow; live branch -> fetch with authHeaders
// -> handleResponse). Behaviour is unchanged: GET/DELETE send no body
// and no Content-Type; POST/PUT always send Content-Type and a JSON
// body (JSON.stringify(undefined) is undefined, so a missing body sends
// nothing, as before). Errors are logged as `${METHOD} ${endpoint}
// failed:` and rethrown in both modes.
// In-flight counter for the branded data loader
// (components/LoadingExperience.js): every API call broadcasts the
// running count; the loader shows its top bar only when a request
// is still running after 350ms, so fast polls never flash it.
let inFlightCount = 0;
const broadcastInFlight = () => {
    try {
        window.dispatchEvent(new CustomEvent("lmp:api-loading", {detail: {count: inFlightCount}}));
    } catch (e) { /* non-browser context */ }
};
const withLoading = async (fn) => {
    inFlightCount += 1;
    broadcastInFlight();
    try {
        return await fn();
    } finally {
        inFlightCount = Math.max(0, inFlightCount - 1);
        broadcastInFlight();
    }
};

async function request(method, endpoint, body) {
    if (process.env.NEXT_PUBLIC_DEMO_MODE === "true") {
        try {
            return await (await loadMockRequest())(method, endpoint, body);
        } catch (error) {
            console.error(`${method} ${endpoint} failed:`, error);
            throw error;
        }
    }
    const hasBody = method === "POST" || method === "PUT" || method === "PATCH" || (method === "DELETE" && body !== undefined);
    try {
        const response = await fetch(`${API_BASE_URL}${endpoint}`, {
            method,
            headers: {
                ...(hasBody ? {"Content-Type": "application/json"} : {}),
                ...authHeaders(),
            },
            ...(hasBody ? {body: JSON.stringify(body)} : {}),
        });
        return await handleResponse(response, endpoint);
    } catch (error) {
        console.error(`${method} ${endpoint} failed:`, error);
        throw error;
    }
}

/**
 * Send a GET request to the API
 * @param {string} endpoint
 * @returns {Promise<any>}
 */
export const get = (endpoint) => withLoading(() => request("GET", endpoint));

/**
 * Send a POST request to the API
 * @param {string} endpoint
 * @param {object} body
 * @returns {Promise<any>}
 */
export const post = (endpoint, body) => withLoading(() => request("POST", endpoint, body));

/**
 * Send a PUT request to the API
 * @param {string} endpoint
 * @param {object} body
 * @returns {Promise<any>}
 */
export const put = (endpoint, body) => withLoading(() => request("PUT", endpoint, body));

/**
 * Send a PATCH request to the API (partial update, e.g. the Jibit
 * history note)
 * @param {string} endpoint
 * @param {object} body
 * @returns {Promise<any>}
 */
export const patch = (endpoint, body) => withLoading(() => request("PATCH", endpoint, body));

/**
 * Send a DELETE request to the API
 * @param {string} endpoint
 * @returns {Promise<any>}
 */
export const del = (endpoint) => withLoading(() => request("DELETE", endpoint));

/**
 * DELETE with a JSON body (e.g. DELETE /database/{db}/tables/{t}/rows
 * carries {pk}). Plain del() sends no body, as before.
 * @param {string} endpoint
 * @param {object} body
 * @returns {Promise<any>}
 */
export const delBody = (endpoint, body) => withLoading(() => request("DELETE", endpoint, body));

/**
 * Authenticated binary GET (Trends picture proxy): an <img> cannot
 * send the Bearer token and the CSP blocks the picture host, so the
 * caller fetches same-origin bytes here and shows an object URL
 * (blob: is allowed by img-src). Demo has no proxy: returns null so
 * the caller renders its placeholder instead of a broken image.
 */
const getBlobInner = async (endpoint) => {
    if (process.env.NEXT_PUBLIC_DEMO_MODE === "true") {
        // File Manager (2026-12-23): the demo mock filesystem serves
        // real bytes for /files/download, so downloading in the demo
        // actually downloads the file. Every other endpoint keeps
        // returning null (placeholder), as before. The env literal
        // test is load-bearing — see the tree-shaking note at top.
        if (String(endpoint || "").startsWith("/files/download")) {
            const data = await (await loadMockRequest())("GET", endpoint);
            if (data && data.blob) return data.blob;
            return new Blob([String((data && data.content) || "")], {type: "text/plain;charset=utf-8"});
        }
        return null;
    }
    const response = await fetch(`${API_BASE_URL}${endpoint}`, {
        headers: {...authHeaders()},
    });
    await throwForBadResponse(response, endpoint);
    return response.blob();
};

/**
 * Send a multipart/form-data POST (v3.0.20, logo upload): the file
 * travels as a real file, never as a base64 string in JSON. The
 * Content-Type is left to the browser (it sets the multipart
 * boundary). Demo mode has no server to receive files — the demo
 * keeps data URLs — so this throws there instead of silently
 * pretending to upload.
 * @param {string} endpoint
 * @param {FormData} formData
 * @returns {Promise<any>}
 */
const postFormInner = async (endpoint, formData) => {
    if (process.env.NEXT_PUBLIC_DEMO_MODE === "true") {
        // File Manager (2026-12-23): the demo mock filesystem accepts
        // the FormData itself (file name/size metadata), so uploading
        // in the demo really adds the file to the tree. Every other
        // endpoint keeps throwing, as before. The env literal test
        // is load-bearing — see the tree-shaking note at top; the
        // old DEMO_MODE binding test could not fold, so this branch
        // now follows the same literal pattern as request()/getBlob.
        if (String(endpoint || "").startsWith("/files/upload")) {
            return (await loadMockRequest())("POST", endpoint, formData);
        }
        throw new Error("File upload is not available in demo mode");
    }
    try {
        const response = await fetch(`${API_BASE_URL}${endpoint}`, {
            method: "POST",
            headers: {...authHeaders()},
            body: formData,
        });
        return await handleResponse(response, endpoint);
    } catch (error) {
        console.error(`POST ${endpoint} failed:`, error);
        throw error;
    }
};

/**
 * Paginated list fetch: GET path?skip=&limit= (+ any query already in path).
 * Returns {items, total}. In real mode the total comes from the
 * X-Total-Count response header and the body stays a JSON array; in demo
 * mode the mock returns the same {items, total} shape. get() is unchanged
 * and keeps returning a plain array for backward compatibility.
 * @param {string} path
 * @param {{skip?: number, limit?: number}} opts
 * @returns {Promise<{items: any[], total: number}>}
 */
const getListInner = async (path, {skip = 0, limit = 10} = {}) => {
    const sep = path.includes("?") ? "&" : "?";
    const url = `${path}${sep}skip=${skip}&limit=${limit}`;
    if (process.env.NEXT_PUBLIC_DEMO_MODE === "true") {
        try {
            const data = await (await loadMockRequest())("GET", url);
            if (data && Array.isArray(data.items)) {
                return {items: data.items, total: data.total != null ? data.total : data.items.length};
            }
            if (data && Array.isArray(data.api_keys)) {
                return {items: data.api_keys, total: data.total != null ? data.total : data.api_keys.length};
            }
            if (Array.isArray(data)) return {items: data, total: data.length};
            return {items: [], total: 0};
        } catch (error) {
            console.error(`GET ${url} failed:`, error);
            throw error;
        }
    }
    try {
        const response = await fetch(`${API_BASE_URL}${url}`, {
            headers: {...authHeaders()},
        });
        await throwForBadResponse(response, url);
        const body = await response.json();
        const totalHeader = Number(response.headers.get("X-Total-Count"));
        const items = Array.isArray(body) ? body : (body.api_keys || []);
        return {items, total: Number.isFinite(totalHeader) ? totalHeader : items.length};
    } catch (error) {
        console.error(`GET ${url} failed:`, error);
        throw error;
    }
};

export const getBlob = (endpoint) => withLoading(() => getBlobInner(endpoint));
export const postForm = (endpoint, formData) => withLoading(() => postFormInner(endpoint, formData));
export const getList = (path, opts) => withLoading(() => getListInner(path, opts));
