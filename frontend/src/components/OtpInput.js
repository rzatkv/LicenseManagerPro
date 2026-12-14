"use client";
import React, {useRef, useEffect, useImperativeHandle, forwardRef} from "react";
import "../styles/Login.css";

// Telegram-style one-box-per-digit code entry for the phone-login step.
// Digits are normalized to Latin 0-9 before they reach state/the API,
// so Persian (۰-۹) and Arabic-Indic (٠-٩) digits work the same as Latin.
// The box count follows the `length` prop (the login-SMS code length
// setting, 5–8); CODE_LENGTH is only the default.
export const CODE_LENGTH = 6;

const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";

export function normalizeOtpDigits(value) {
    return String(value || "")
        .split("")
        .map((ch) => {
            const fa = FA_DIGITS.indexOf(ch);
            if (fa >= 0) return String(fa);
            const ar = AR_DIGITS.indexOf(ch);
            if (ar >= 0) return String(ar);
            return ch;
        })
        .join("")
        .replace(/[^0-9]/g, "");
}

function OtpInput({value, onChange, disabled, status, autoFocus, focusTick, length = CODE_LENGTH}, ref) {
    const inputsRef = useRef([]);
    // Clamp to the supported code lengths (5–8); anything else falls
    // back to the default so a bad prop can never render 0 boxes.
    const boxCount = Number.isInteger(length) && length >= 5 && length <= 8 ? length : CODE_LENGTH;

    const focusBox = (index) => {
        const clamped = Math.max(0, Math.min(boxCount - 1, index));
        const el = inputsRef.current[clamped];
        if (el) {
            el.focus();
            el.select();
        }
    };

    useImperativeHandle(ref, () => ({focusFirst: () => focusBox(0)}));

    useEffect(() => {
        if (autoFocus) focusBox(0);
        // Mount-only: focusing again on every render would steal focus.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (focusTick) focusBox(0);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [focusTick]);

    const digits = normalizeOtpDigits(value).slice(0, boxCount);

    const emit = (next) => {
        onChange(normalizeOtpDigits(next).slice(0, boxCount));
    };

    const handleChange = (index, raw) => {
        if (disabled) return;
        const cleaned = normalizeOtpDigits(raw);
        if (!cleaned) {
            // Clearing a box: drop just that digit.
            const next = digits.split("");
            next[index] = "";
            emit(next.join(""));
            return;
        }
        // Typing or pasting distributes digits across the boxes,
        // starting at the box that received the input.
        const next = digits.split("");
        for (let i = 0; i < boxCount; i++) next[i] = next[i] || "";
        cleaned.split("").forEach((d, k) => {
            if (index + k < boxCount) next[index + k] = d;
        });
        emit(next.join(""));
        const lastFilled = Math.min(index + cleaned.length - 1, boxCount - 1);
        const nextFocus = next.join("").length >= boxCount ? boxCount - 1 : lastFilled + 1;
        focusBox(nextFocus);
    };

    const handlePaste = (index, e) => {
        if (disabled) return;
        e.preventDefault();
        const pasted = normalizeOtpDigits((e.clipboardData || window.clipboardData || {}).getData ? (e.clipboardData || window.clipboardData).getData("text") : "");
        if (!pasted) return;
        const next = digits.split("");
        for (let i = 0; i < boxCount; i++) next[i] = next[i] || "";
        pasted.split("").forEach((d, k) => {
            if (index + k < boxCount) next[index + k] = d;
        });
        emit(next.join(""));
        focusBox(Math.min(index + pasted.length, boxCount - 1));
    };

    const handleKeyDown = (index, e) => {
        if (e.key === "Backspace") {
            if (!digits[index]) {
                // Empty box: move to the previous box and clear it.
                e.preventDefault();
                if (index > 0) {
                    const next = digits.split("");
                    next[index - 1] = "";
                    emit(next.join(""));
                    focusBox(index - 1);
                }
            }
            return;
        }
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            // In RTL the first box is on the right, so Left moves to the
            // next logical digit; in LTR it moves to the previous one.
            const isRtl = document.documentElement.dir === "rtl";
            const forward = e.key === "ArrowLeft" ? isRtl : !isRtl;
            focusBox(index + (forward ? 1 : -1));
        }
    };

    const statusClass = status === "success" ? " otp-input--success" : status === "error" ? " otp-input--error" : "";

    return (
        <div className={`otp-input${statusClass}`} dir="ltr">
            {Array.from({length: boxCount}, (_, i) => (
                <input
                    key={i}
                    ref={(el) => { inputsRef.current[i] = el; }}
                    className="otp-input__box"
                    type="text"
                    inputMode="numeric"
                    autoComplete={i === 0 ? "one-time-code" : "off"}
                    maxLength={i === 0 ? boxCount : 1}
                    pattern="[0-9]*"
                    value={digits[i] || ""}
                    disabled={disabled}
                    aria-label={`${i + 1} / ${boxCount}`}
                    onChange={(e) => handleChange(i, e.target.value)}
                    onPaste={(e) => handlePaste(i, e)}
                    onKeyDown={(e) => handleKeyDown(i, e)}
                    onFocus={(e) => e.target.select()}
                />
            ))}
        </div>
    );
}

export default forwardRef(OtpInput);
