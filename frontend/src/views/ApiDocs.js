"use client";
import React, {useState} from "react";
import {useLanguage} from "../i18n";
import CopyButton from "../components/CopyButton";
import TabDropdown from "../components/TabDropdown";
import {BookOpen, Send, Braces, TriangleAlert, Code} from "lucide-react";
import "../styles/ApiDocs.css";

/** A code sample with a copy button: copying the whole text at once. */
function DocsSample({text, label}) {
  const {t} = useLanguage();
  return (
    <>
      <div className="docs-sample-head">
        {label ? <span className="docs-sample-lang">{label}</span> : <span />}
        <CopyButton text={text} label={t("common.copy")} />
      </div>
      <pre>{text}</pre>
    </>
  );
}

// API Docs (2026-12-15): the ONLY public/external API is product
// license verification. No API keys, no module/addon endpoints, no
// license CRUD over HTTP. The admin panel lives under /admin and its
// session-authenticated endpoints are internal, not a public API.
const TABS = ["overview", "request", "response", "errors", "samples"];
const DOC_TAB_ICONS = {
  overview: <BookOpen size={16} />,
  request: <Send size={16} />,
  response: <Braces size={16} />,
  errors: <TriangleAlert size={16} />,
  samples: <Code size={16} />,
};
const SAMPLE_LANGS = ["curl", "python", "javascript", "php", "go"];

function samples(base) {
  return {
    curl: `curl -X POST ${base}/api/licenses/validate \\
  -H "Content-Type: application/json" \\
  -d '{"key": "LIC-XXXX-XXXX-XXXX", "domain": "example.com", "install_path": "/var/www/app"}'`,
    python: `import requests

resp = requests.post(
    "${base}/api/licenses/validate",
    json={"key": "LIC-XXXX-XXXX-XXXX", "domain": "example.com"},
    timeout=15,
)
data = resp.json()
if data["valid"]:
    pass  # unlock the product
else:
    print(data["detail"])`,
    javascript: `const res = await fetch("${base}/api/licenses/validate", {
  method: "POST",
  headers: {"Content-Type": "application/json"},
  body: JSON.stringify({key: "LIC-XXXX-XXXX-XXXX", domain: "example.com"}),
});
const data = await res.json();
if (data.valid) {
  // unlock the product
} else {
  console.warn(data.detail);
}`,
    php: `<?php
$ch = curl_init('${base}/api/licenses/validate');
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
    CURLOPT_POSTFIELDS => json_encode([
        'key' => 'LIC-XXXX-XXXX-XXXX',
        'domain' => 'example.com',
    ]),
]);
$data = json_decode(curl_exec($ch), true);
curl_close($ch);
if (!empty($data['valid'])) {
    // unlock the product
}`,
    go: `package main

import (
\t"bytes"
\t"encoding/json"
\t"fmt"
\t"net/http"
)

func main() {
\tbody, _ := json.Marshal(map[string]string{
\t\t"key": "LIC-XXXX-XXXX-XXXX", "domain": "example.com",
\t})
\tresp, err := http.Post("${base}/api/licenses/validate",
\t\t"application/json", bytes.NewReader(body))
\tif err != nil {
\t\tpanic(err)
\t}
\tdefer resp.Body.Close()
\tvar out struct {
\t\tValid  bool   \`json:"valid"\`
\t\tDetail string \`json:"detail"\`
\t}
\tif err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
\t\tpanic(err)
\t}
\tfmt.Println(out.Valid, out.Detail)
}`,
  };
}

const REQUEST_EXAMPLE = `{
  "key": "LIC-XXXX-XXXX-XXXX",
  "domain": "example.com",
  "install_path": "/var/www/app"
}`;

const RESPONSE_EXAMPLE = `{
  "valid": true,
  "detail": "License is valid",
  "license": {
    "product": "CRM Suite",
    "product_id": 1,
    "billing_cycle": "annual",
    "status": "active",
    "expires_at": "2027-12-15T00:00:00",
    "max_activations": 1,
    "activations": 0
  },
  "grace": false,
  "warnings": []
}`;

const RESPONSE_INVALID = `{
  "valid": false,
  "detail": "License has expired",
  "license": { "...": "..." },
  "grace": false,
  "warnings": []
}`;

export default function ApiDocs() {
  const {t} = useLanguage();
  const [tab, setTab] = useState("overview");
  const [lang, setLang] = useState("curl");
  const base = typeof window !== "undefined" && window.location
    ? window.location.origin
    : "https://panel.example.com";
  const code = samples(base);

  return (
    <div className="docs-container page-enter">
      <h1 className="gradient-text">{t("docs.title")}</h1>
      <p className="docs-subtitle">{t("docs.subtitle")}</p>
      <div className="docs-tabs" role="tablist">
        {TABS.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`docs-tab${tab === id ? " active" : ""}`}
            onClick={() => setTab(id)}
          >
            {DOC_TAB_ICONS[id]}
            <span>{t(`docs.tabs.${id}`)}</span>
          </button>
        ))}
      </div>

      {tab === "overview" && (
        <section className="docs-section glass-card" role="tabpanel">
          <h2>{t("docs.onlyTitle")}</h2>
          <p>{t("docs.onlyText")}</p>
          <p className="docs-path"><code>POST /api/licenses/validate</code></p>
          <h3>{t("docs.authTitle")}</h3>
          <p>{t("docs.authText")}</p>
          <h3>{t("docs.panelTitle")}</h3>
          <p>{t("docs.panelText")}</p>
          <h3>{t("docs.limitsTitle")}</h3>
          <p>{t("docs.limitsText")}</p>
        </section>
      )}

      {tab === "request" && (
        <section className="docs-section glass-card" role="tabpanel">
          <h2>{t("docs.requestTitle")}</h2>
          <p className="docs-path"><code>POST {base}/api/licenses/validate</code></p>
          <p>{t("docs.requestText")}</p>
          <table className="rich-table">
            <thead>
              <tr><th>{t("docs.field")}</th><th>{t("docs.required")}</th><th>{t("docs.description")}</th></tr>
            </thead>
            <tbody>
              <tr><td><code>key</code></td><td>{t("common.yes")}</td><td>{t("docs.fieldKey")}</td></tr>
              <tr><td><code>domain</code></td><td>{t("common.no")}</td><td>{t("docs.fieldDomain")}</td></tr>
              <tr><td><code>install_path</code></td><td>{t("common.no")}</td><td>{t("docs.fieldInstallPath")}</td></tr>
              <tr><td><code>ip</code></td><td>{t("common.no")}</td><td>{t("docs.fieldIp")}</td></tr>
            </tbody>
          </table>
          <DocsSample text={REQUEST_EXAMPLE} label="JSON" />
        </section>
      )}

      {tab === "response" && (
        <section className="docs-section glass-card" role="tabpanel">
          <h2>{t("docs.responseTitle")}</h2>
          <p>{t("docs.responseText")}</p>
          <table className="rich-table">
            <thead>
              <tr><th>{t("docs.field")}</th><th>{t("docs.description")}</th></tr>
            </thead>
            <tbody>
              <tr><td><code>valid</code></td><td>{t("docs.respValid")}</td></tr>
              <tr><td><code>detail</code></td><td>{t("docs.respDetail")}</td></tr>
              <tr><td><code>license</code></td><td>{t("docs.respLicense")}</td></tr>
              <tr><td><code>grace</code></td><td>{t("docs.respGrace")}</td></tr>
              <tr><td><code>warnings</code></td><td>{t("docs.respWarnings")}</td></tr>
            </tbody>
          </table>
          <h3>{t("docs.responseValid")}</h3>
          <DocsSample text={RESPONSE_EXAMPLE} label="JSON" />
          <h3>{t("docs.responseInvalid")}</h3>
          <DocsSample text={RESPONSE_INVALID} label="JSON" />
          <p>{t("docs.responseNote")}</p>
        </section>
      )}

      {tab === "errors" && (
        <section className="docs-section glass-card" role="tabpanel">
          <h2>{t("docs.errorsTitle")}</h2>
          <p>{t("docs.errorsText")}</p>
          <table className="rich-table">
            <thead>
              <tr><th>{t("docs.detailValue")}</th><th>{t("docs.description")}</th></tr>
            </thead>
            <tbody>
              <tr><td><code>License is valid</code></td><td>{t("docs.errValid")}</td></tr>
              <tr><td><code>License key not found</code></td><td>{t("docs.errNotFound")}</td></tr>
              <tr><td><code>License has expired</code></td><td>{t("docs.errExpired")}</td></tr>
              <tr><td><code>License is inactive / revoked</code></td><td>{t("docs.errInactive")}</td></tr>
              <tr><td><code>domain not allowed</code></td><td>{t("docs.errDomain")}</td></tr>
              <tr><td><code>ip not allowed</code></td><td>{t("docs.errIp")}</td></tr>
              <tr><td><code>install path not allowed</code></td><td>{t("docs.errPath")}</td></tr>
              <tr><td><code>blocked: blacklisted</code></td><td>{t("docs.errBlacklist")}</td></tr>
            </tbody>
          </table>
          <h3>{t("docs.httpTitle")}</h3>
          <table className="rich-table">
            <thead>
              <tr><th>{t("docs.httpStatus")}</th><th>{t("docs.description")}</th></tr>
            </thead>
            <tbody>
              <tr><td><code>200</code></td><td>{t("docs.http200")}</td></tr>
              <tr><td><code>422</code></td><td>{t("docs.http422")}</td></tr>
              <tr><td><code>429</code></td><td>{t("docs.http429")}</td></tr>
              <tr><td><code>503</code></td><td>{t("docs.http503")}</td></tr>
            </tbody>
          </table>
        </section>
      )}

      {tab === "samples" && (
        <section className="docs-section glass-card" role="tabpanel">
          <h2>{t("docs.samplesTitle")}</h2>
          <p>{t("docs.samplesText")}</p>
          <TabDropdown
            value={lang}
            options={SAMPLE_LANGS.map((id) => ({value: id, label: t(`docs.langs.${id}`)}))}
            onChange={setLang}
          />
          <DocsSample text={code[lang]} label={t(`docs.langs.${lang}`)} />
        </section>
      )}
    </div>
  );
}
