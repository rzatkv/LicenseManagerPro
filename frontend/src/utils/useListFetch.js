"use client";
import {useState, useEffect, useCallback, useRef} from "react";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";

/**
 * Shared list-fetch behaviour (v3.0.6 — merges the ~20 hand-rolled
 * fetch blocks on the list pages: setLoading -> fetch -> setData ->
 * toast-on-error + empty fallback -> setLoading(false)).
 *
 * `fetcher`: async () => data — any shape (get, getList, Promise.all).
 * `deps`: the values `fetcher`/`onData`/`onError` close over. The hook
 *   refetches when any of them changes (compared element-wise with
 *   Object.is, exactly like React compares a dependency array), but
 *   `load` itself keeps a stable identity — it reads the latest
 *   callbacks through refs — because the callers pass inline closures:
 *   listing them in a dependency array would recreate `load` on every
 *   render and the fetch effect would refetch in a loop. The toast +
 *   `t` come from context here, so the page no longer threads them
 *   through the dep array for the default path.
 * `onData(data)`: apply a successful result (setters + totals).
 * `onStart()`: runs before each fetch, after setLoading(true) — for
 *   pages that reset a flag at fetch start (Roles clears `forbidden`).
 * `onError(err)`: extra failure handling AFTER the default toast —
 *   empty fallbacks, 403 -> forbidden flag. Pass `silent: true` and do
 *   the toast yourself inside onError when the page's error UX differs
 *   (AuditLogs toasts errors.forbidden on 403; Roles sets a forbidden
 *   flag instead of toasting). Auxiliary dropdown data (product/group
 *   pickers) uses `silent: true` + an empty fallback — a failed picker
 *   must never spam the user, same policy as before.
 * Returns {loading, reload, reloadQuiet, lastUpdated} — `reload` is the
 * old fetch function, used after creates/deletes. `reloadQuiet` (v3.0.11)
 * re-runs the fetcher WITHOUT touching `loading`, WITHOUT toasting and
 * WITHOUT the onError empty-fallbacks: a failed quiet tick must keep the
 * old data on screen and fail silently (the live-refresh hook drives it).
 * `lastUpdated` is the Date of the last successful load (either path).
 *
 * NOT for: parameterised fetches (fetchActivations(id),
 * fetchDeliveries(productId)), the Dashboard's multi-source orchestration
 * (fetchAll/fetchServiceStatus/fetchSmsBalance) or the login challenge —
 * those keep their own shapes deliberately.
 */
export function useListFetch(fetcher, deps, {onData, onStart, onError, silent = false} = {}) {
  const {t} = useLanguage();
  const {toast} = useToast();
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState(null);
  // Latest inputs, read through refs (see the `deps` note above): the
  // callbacks stay stable while always seeing the newest closures.
  const fetcherRef = useRef(fetcher);
  const onDataRef = useRef(onData);
  const onStartRef = useRef(onStart);
  const onErrorRef = useRef(onError);
  const silentRef = useRef(silent);
  const tRef = useRef(t);
  const toastRef = useRef(toast);
  fetcherRef.current = fetcher;
  onDataRef.current = onData;
  onStartRef.current = onStart;
  onErrorRef.current = onError;
  silentRef.current = silent;
  tRef.current = t;
  toastRef.current = toast;
  // Stable by design: identity never changes, so the mount effect
  // below runs exactly once.
  const load = useCallback(async () => {
    setLoading(true);
    if (onStartRef.current) onStartRef.current();
    try {
      const data = await fetcherRef.current();
      if (onDataRef.current) onDataRef.current(data);
      setLastUpdated(new Date());
    } catch (err) {
      if (!silentRef.current) toastRef.current.error(err.message || tRef.current("common.failedFetch"));
      if (onErrorRef.current) onErrorRef.current(err);
    } finally {
      setLoading(false);
    }
  }, []);
  // Quiet re-fetch for live auto-refresh (v3.0.11): same fetcher, no
  // loading flash, no toast, no empty-fallback — a failed tick keeps the
  // old data and retries on the next tick.
  const reloadQuiet = useCallback(async () => {
    try {
      const data = await fetcherRef.current();
      if (onDataRef.current) onDataRef.current(data);
      setLastUpdated(new Date());
    } catch (err) {
      // Silent by design: keep the old data, retry on the next tick.
    }
  }, []);
  // Initial load.
  useEffect(() => {
    load();
  }, [load]);
  // Refetch when a caller-supplied dep changes (page, filters, ...).
  // Runs after every render but only fetches when an element actually
  // changed, so renders caused by the fetch itself do not refetch.
  const prevDepsRef = useRef(deps);
  useEffect(() => {
    const prev = prevDepsRef.current;
    const changed = prev.length !== deps.length || deps.some((d, i) => !Object.is(d, prev[i]));
    prevDepsRef.current = deps;
    if (changed) load();
  });
  return {loading, reload: load, reloadQuiet, lastUpdated};
}
