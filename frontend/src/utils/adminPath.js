"use client";
// Admin move (2026-12-15): the whole admin panel lives under
// /admin. Notification/search links stored before the move (in the
// DB, or returned by an older backend) are bare page paths like
// "/licenses"; normalize them at navigation time so they land on
// the admin page directly instead of bouncing through the legacy
// redirect route. External/absolute URLs and already-prefixed
// paths pass through unchanged.
export function toAdminPath(link) {
    if (typeof link !== "string" || !link.startsWith("/") || link.startsWith("//")) {
        return link;
    }
    if (link === "/admin" || link.startsWith("/admin/") || link.startsWith("/admin?") || link.startsWith("/admin#")) {
        return link;
    }
    return `/admin${link}`;
}
