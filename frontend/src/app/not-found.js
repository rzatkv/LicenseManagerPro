"use client";
// 404 page — new in the Next.js migration (the CRA app had no
// catch-all route; an unknown path rendered a blank outlet). Static
// export emits 404.html; GitHub Pages serves it for unknown demo
// paths, nginx for unknown live paths. Glass design + language,
// like the rest of the panel.
import Link from "next/link";
import {useLanguage} from "../i18n";

export default function NotFound() {
    const {t} = useLanguage();
    return (
        <div className="login-container">
            <div className="login-layout">
                <div className="login-form">
                    <h1>404</h1>
                    <h1>{t("notFound.title")}</h1>
                    <p className="login-subtitle">{t("notFound.body")}</p>
                    <p className="login-subtitle">
                        <Link href="/admin/login">{t("notFound.backHome")}</Link>
                    </p>
                </div>
            </div>
        </div>
    );
}
