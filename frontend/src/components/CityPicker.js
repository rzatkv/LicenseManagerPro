"use client";
import React, {useState, useEffect, useRef} from "react";
import {getCountries, getProvinces, getCities, getCountry, findLocation, TEHRAN_LOCATION} from "../utils/locations";
import {useLanguage} from "../i18n";
import "./CityPicker.css";

export {TEHRAN_LOCATION};
export {findLocation};

/** Default location when nothing is set anywhere (shared contract). */
// (TEHRAN_LOCATION lives in utils/locations; re-exported above so the
// existing `import {TEHRAN_LOCATION} from "../components/CityPicker"`
// in Profile/Settings keeps working.)

export function formatLocation(loc) {
    if (!loc) return "";
    return loc.country ? `${loc.name}, ${loc.country}` : loc.name;
}

/**
 * Cascading location picker (v3.0.25, seasonal/weather background).
 * Props: {value (location|null), onChange, lang, inputId?, ns?}.
 * Three native <select> dropdowns — Country -> Province/State ->
 * City — no free-text typing anywhere (the admin may not know how
 * to type the city name). Selecting a country loads its provinces
 * (resetting province/city); selecting a province loads its cities
 * (resetting city); selecting a city calls onChange with the full
 * location {name, country, countryCode, latitude, longitude,
 * province}. Changing country/province clears the value (null = use
 * the Settings default / Tehran fallback) until a city is picked.
 * `ns` is the i18n prefix for the labels ("profile.weather" in
 * Profile, "settings.weather" in Settings); defaults to
 * "profile.weather". The dropdowns use the app's native select
 * styling (custom chevron 12px from the edge); nothing here overrides
 * it. The stored value pre-selects all three dropdowns when it
 * matches the dataset (the Tehran seed resolves to Iran -> Tehran
 * Province -> Tehran).
 */
function CityPicker({value, onChange, lang, inputId, ns}) {
    const {t, lang: uiLang} = useLanguage();
    const searchLang = lang || uiLang;
    const prefix = ns || "profile.weather";

    const [countryCode, setCountryCode] = useState(() => {
        const r = findLocation(value);
        return r ? r.countryCode : "";
    });
    const [province, setProvince] = useState(() => {
        const r = findLocation(value);
        return r ? r.province : "";
    });
    const [city, setCity] = useState(() => {
        const r = findLocation(value);
        return r ? r.name : "";
    });
    // The parent owns the value (loaded async, or set by GPS detect):
    // re-sync the three dropdowns whenever it changes from outside.
    const lastValueRef = useRef(value);
    useEffect(() => {
        if (value !== lastValueRef.current) {
            lastValueRef.current = value;
            const r = findLocation(value);
            setCountryCode(r ? r.countryCode : "");
            setProvince(r ? r.province : "");
            setCity(r ? r.name : "");
        }
    }, [value]);

    const countries = getCountries(searchLang);
    const provinces = countryCode ? getProvinces(countryCode, searchLang) : [];
    const cities = countryCode && province ? getCities(countryCode, province, searchLang) : [];

    const onCountryChange = (code) => {
        setCountryCode(code);
        setProvince("");
        setCity("");
        onChange(null);
    };

    const onProvinceChange = (prov) => {
        setProvince(prov);
        setCity("");
        onChange(null);
    };

    const onCityChange = (cityKey) => {
        setCity(cityKey);
        if (!cityKey) {
            onChange(null);
            return;
        }
        const country = getCountry(countryCode);
        const hit = getCities(countryCode, province, "en").find((c) => c.key === cityKey);
        if (!hit || !country) {
            onChange(null);
            return;
        }
        // Stored names stay English (same as the seeded Tehran default),
        // whatever the UI language; the dropdown labels are localised.
        onChange({
            name: hit.key,
            country: country.name.en,
            countryCode,
            latitude: hit.latitude,
            longitude: hit.longitude,
            province,
        });
    };

    const baseId = inputId || "city-picker";
    return (
        <div className="city-picker">
            <div className="city-picker-field">
                <label className="field-label" htmlFor={`${baseId}-country`}>
                    {t(`${prefix}.country`)}
                </label>
                <select
                    id={`${baseId}-country`}
                    value={countryCode}
                    onChange={(e) => onCountryChange(e.target.value)}
                >
                    <option value="">{t(`${prefix}.selectCountry`)}</option>
                    {countries.map((c) => (
                        <option key={c.code} value={c.code}>{c.name}</option>
                    ))}
                </select>
            </div>
            <div className="city-picker-field">
                <label className="field-label" htmlFor={`${baseId}-province`}>
                    {t(`${prefix}.province`)}
                </label>
                <select
                    id={`${baseId}-province`}
                    value={province}
                    disabled={!countryCode}
                    onChange={(e) => onProvinceChange(e.target.value)}
                >
                    <option value="">{t(`${prefix}.selectProvince`)}</option>
                    {provinces.map((p) => (
                        <option key={p.key} value={p.key}>{p.label}</option>
                    ))}
                </select>
            </div>
            <div className="city-picker-field">
                <label className="field-label" htmlFor={`${baseId}-city`}>
                    {t(`${prefix}.city`)}
                </label>
                <select
                    id={`${baseId}-city`}
                    value={city}
                    disabled={!province}
                    onChange={(e) => onCityChange(e.target.value)}
                >
                    <option value="">{t(`${prefix}.selectCity`)}</option>
                    {cities.map((c) => (
                        <option key={c.key} value={c.key}>{c.label}</option>
                    ))}
                </select>
            </div>
        </div>
    );
}

export default CityPicker;
