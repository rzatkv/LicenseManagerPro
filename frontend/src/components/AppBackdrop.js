import React, {useEffect, useMemo} from "react";
import {useSeasonWeather} from "../utils/useSeasonWeather";
import "./AppBackdrop.css";
import "./SeasonAccent.css";

/**
 * Seasonal / weather scene backdrop (v3.0.25 — REPLACES the v3.0.17–
 * v3.0.19 aurora blobs, which are gone).
 *
 * Why the rebuild: the audit (agent cc7893ef) showed the blobs PAINTED
 * OVER buttons/cards/text — a positioned z-index:0 element paints above
 * all non-positioned content, and .layout/cards/buttons were all
 * non-positioned, so button colours drifted continuously as the blobs
 * moved (dark theme worst). The fix is two halves: this component now
 * renders a genuine background scene, and Layout.css makes .layout
 * position:relative + z-index:1 with a transparent background (body
 * already carries the same opaque --bg, so the page colour is
 * preserved) — the backdrop now sits truly BEHIND all content. The
 * login page keeps its own opaque gradient + orbs exactly as before
 * (correct layering there); this backdrop is covered there.
 *
 * The scene: an inline-SVG landscape strip pinned to the bottom of the
 * viewport (trees + ground, like a view out of a low window) that
 * switches with `season` from useSeasonWeather — a mountain range
 * behind the trees in every season (snow-capped in winter, fresh
 * green in spring, bare/rocky in summer, autumnal in autumn), and
 * NATURALLY drawn trees (layered irregular foliage, varied
 * silhouettes, real trunks + branches — never cartoon/lollipop):
 * winter: snow-covered trees + snowmen; spring: blossoming trees;
 * summer: fruit-bearing trees; autumn: yellow/red-leafed trees. Weather particles (CSS
 * animation, transform/opacity ONLY) layer over it: snow, rain, clouds,
 * sun glow + rays, storm (heavy rain + dark clouds); wind above ~20
 * km/h drifts particles sideways with windDirectionDeg, above ~40
 * km/h adds visible wind streaks. Seasonal falling motion too: leaves
 * drift down in autumn, petals in spring. Counts are strong enough to
 * be FELT, not a faint dusting (snow 48 flakes, rain 36 streaks, 14
 * leaves/petals), but still modest so a phone stays smooth. Everything
 * here is pointer-events:none and aria-hidden — it can never block a click.
 * Fully static under prefers-reduced-motion (see the CSS).
 *
 * REALISM (v3.0.25 addition, per the user: the scene must look like a
 * real landscape, not an illustration): no flat fills anywhere — the
 * canopies are shaded with radial gradients (sunlit top, deep
 * underside) and their perfect-ellipse edges are broken up by a
 * turbulence displacement filter; trunks are bark gradients with fine
 * twigs; mountains are hazy gradient ridgelines with the same organic
 * displacement and soft-blurred snow caps; hills/ground are shaded
 * gradients with grass tufts, stones and fallen leaves; snowmen are
 * shaded (radial-gradient snow) with twig arms and soft shadows. The
 * sun is a hot core + halo + two counter-rotating ray layers, clouds
 * are volumetric (bright tops, shaded undersides). At night a clear
 * sky shows a realistic moon (maria blotches + glow + faint stars)
 * instead of the sun — a sun at night would be the unrealistic bit.
 * The moon rule is local hour 19:00–06:00; it only replaces the sun,
 * never the clouds/rain/snow.
 */

function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// Shade a #rrggbb colour for the realism gradients: f > 1 lightens
// toward white, f < 1 darkens toward black. Used so every canopy /
// mountain / ground gradient is derived from the season palette,
// never a second hard-coded palette that can drift.
function shade(hex, f) {
    const n = parseInt(hex.slice(1), 16);
    let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    if (f >= 1) {
        r += (255 - r) * (f - 1); g += (255 - g) * (f - 1); b += (255 - b) * (f - 1);
    } else {
        r *= f; g *= f; b *= f;
    }
    return `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`;
}

// Northern-hemisphere fallback season from the calendar date — used
// only while the hook is still loading / has no season yet. Boundaries
// are ASTRONOMICAL (Mar 21, Jun 22, Sep 23, Dec 22), matching
// utils/weather.js getSeason — Dec 2 (Azar 11) is AUTUMN, not winter.
function fallbackSeason() {
    const d = new Date();
    const m = d.getMonth(); // 0 = Jan
    const day = d.getDate();
    if ((m === 2 && day >= 21) || m === 3 || m === 4 || (m === 5 && day <= 21)) return "spring";
    if ((m === 5 && day >= 22) || m === 6 || m === 7 || (m === 8 && day <= 22)) return "summer";
    if ((m === 8 && day >= 23) || m === 9 || m === 10 || (m === 11 && day <= 21)) return "autumn";
    return "winter";
}

// Natural trees (v3.0.25 scene addition): NOT cartoon/lollipop trees.
// Each tree is drawn from layered, irregular foliage — a cluster of
// overlapping ellipses in 3–4 tones (deep / base / light / sunlit),
// with an asymmetric, lumpy silhouette — plus a tapered trunk with
// real branches reaching up into the canopy. Three silhouettes
// ("broad", "tall", "round"), mirrored/scaled differently per tree,
// so no two trees in the strip look alike. Seasonal treatment comes
// from the foliage palette + extras (snow caps in winter, fruit in
// summer, blossom dots in spring, multi-tone canopy in autumn).
const FOLIAGE = {
    winter: ["#265C42", "#2E6B4F", "#3A7D5E", "#4C9070"],
    spring: ["#D98AA9", "#E79AB8", "#F2B7CB", "#F8CDDC"],
    summer: ["#2F7D46", "#3E9E57", "#57B368", "#74C684"],
    autumn: ["#B4551F", "#D9552C", "#E8A13A", "#F2C14E"],
};
// Canopy blobs: [cx, cy, rx, ry, tone]. Shade/hi are extra depth
// blobs (darker low inside / sunlit high). Snow/fruit/blossom are
// the seasonal extras, positioned on each shape's own canopy.
const TREE_SHAPES = {
    broad: {
        trunk: "M-5 210 L-7 148 Q-6 132 0 124 Q6 132 7 148 L5 210 Z",
        branches: ["M0 150 Q-16 128 -26 104", "M0 140 Q14 118 24 98", "M-1 128 Q-6 108 -4 88"],
        twigs: ["M-26 104 Q-32 94 -34 84", "M24 98 Q30 88 32 78", "M-4 88 Q-6 78 -2 70", "M-14 118 Q-22 112 -28 104"],
        canopy: [[0, 100, 52, 36, 1], [-36, 120, 36, 26, 0], [38, 118, 38, 28, 1], [-18, 78, 32, 26, 2], [20, 74, 30, 24, 2], [0, 58, 26, 20, 2], [-48, 138, 22, 16, 0], [48, 140, 24, 16, 0]],
        shade: [[-12, 128, 20, 12], [16, 130, 18, 11]],
        hi: [[-20, 82, 16, 10], [14, 66, 12, 8]],
        speckle: [[-30, 90, 7, 5, 0], [10, 80, 6, 5, 3], [30, 110, 7, 5, 0], [-10, 120, 6, 4, 3], [0, 60, 6, 5, 0], [-45, 130, 6, 4, 3], [45, 125, 7, 5, 0], [20, 145, 6, 4, 3]],
        snow: [[-18, 72, 24, 8], [14, 66, 20, 7], [0, 52, 18, 7], [-38, 112, 18, 6], [36, 110, 18, 6]],
        fruit: [[-18, 118, 5], [20, 126, 5], [4, 146, 5], [-38, 150, 4], [38, 152, 4], [-6, 96, 4]],
        blossom: [[-20, 112, 5], [22, 122, 5], [2, 140, 5], [-36, 146, 4], [36, 148, 4], [-4, 92, 4]],
    },
    tall: {
        trunk: "M-4 210 L-6 150 Q-5 130 0 122 Q5 130 6 150 L4 210 Z",
        branches: ["M0 152 Q-10 130 -16 106", "M0 144 Q10 122 16 102", "M-1 132 Q-4 112 -2 94"],
        twigs: ["M-16 106 Q-22 96 -24 86", "M16 102 Q22 92 24 82", "M-2 94 Q-4 84 0 76", "M-10 122 Q-16 116 -20 108"],
        canopy: [[0, 95, 30, 58, 1], [-18, 120, 20, 32, 0], [18, 118, 20, 32, 1], [0, 55, 22, 30, 2], [-10, 80, 16, 26, 2], [12, 78, 15, 24, 0], [0, 140, 24, 20, 0]],
        shade: [[-8, 125, 14, 12], [10, 128, 12, 10]],
        hi: [[-8, 60, 10, 14], [8, 88, 9, 12]],
        speckle: [[-12, 70, 5, 4, 0], [10, 60, 5, 4, 3], [-8, 100, 5, 4, 3], [12, 120, 5, 4, 0], [0, 140, 6, 4, 3], [-16, 130, 5, 4, 0], [14, 90, 5, 4, 3], [0, 45, 5, 4, 0]],
        snow: [[-8, 48, 14, 6], [8, 72, 14, 6], [0, 30, 12, 6], [-16, 112, 12, 5], [16, 110, 12, 5]],
        fruit: [[-10, 110, 4], [12, 118, 4], [0, 140, 4], [-16, 130, 4], [16, 132, 4], [0, 80, 4]],
        blossom: [[-10, 105, 4], [12, 112, 4], [0, 135, 4], [-14, 125, 4], [14, 128, 4], [0, 75, 4]],
    },
    round: {
        trunk: "M-5 210 L-7 152 Q-6 136 0 128 Q6 136 7 152 L5 210 Z",
        branches: ["M0 155 Q-16 132 -24 108", "M0 148 Q14 126 22 104", "M-1 134 Q-5 112 -3 94"],
        twigs: ["M-24 108 Q-30 98 -32 88", "M22 104 Q28 94 30 84", "M-3 94 Q-5 84 -1 76", "M-12 124 Q-18 118 -24 110"],
        canopy: [[0, 105, 44, 40, 1], [-30, 122, 28, 24, 0], [30, 122, 28, 24, 1], [-14, 80, 28, 24, 2], [16, 78, 26, 22, 2], [0, 62, 22, 18, 2]],
        shade: [[-10, 130, 18, 11], [14, 132, 16, 10]],
        hi: [[-16, 84, 14, 9], [12, 68, 11, 8]],
        speckle: [[-25, 90, 6, 5, 0], [15, 75, 6, 5, 3], [-5, 115, 6, 4, 3], [25, 120, 6, 5, 0], [-35, 125, 6, 4, 3], [35, 105, 6, 4, 0], [0, 65, 6, 5, 3], [10, 140, 6, 4, 0]],
        snow: [[-14, 74, 20, 7], [12, 70, 18, 7], [0, 56, 16, 6], [-28, 116, 15, 6], [28, 116, 15, 6]],
        fruit: [[-16, 120, 5], [18, 124, 5], [0, 142, 5], [-28, 132, 4], [28, 134, 4], [-4, 96, 4]],
        blossom: [[-16, 114, 5], [18, 118, 5], [0, 136, 5], [-26, 128, 4], [26, 130, 4], [-4, 90, 4]],
    },
};

function Tree({x, s, shape, flip, variant, swayDelay}) {
    const def = TREE_SHAPES[shape];
    const tones = FOLIAGE[variant];
    const snow = variant === "winter";
    const fruit = variant === "summer";
    const blossom = variant === "spring";
    return (
        <g transform={`translate(${x} 0) scale(${flip ? -s : s} ${s})`}>
        <g className="scene-tree" style={{animationDelay: `${swayDelay}s`}}>
            {/* Bark: cylindrical gradient, not a flat brown slab; the
                twigs are the fine outer branches a real tree shows. */}
            <path d={def.trunk} fill="url(#bark)" />
            {def.branches.map((d, i) => (
                <path key={i} d={d} fill="none" stroke="#5A3D24" strokeWidth={i === 0 ? 4.5 : 3.5} strokeLinecap="round" />
            ))}
            {def.twigs.map((d, i) => (
                <path key={i} d={d} fill="none" stroke="#5A3D24" strokeWidth="1.8" strokeLinecap="round" />
            ))}
            {/* Canopy: each blob is shaded by its own radial gradient
                (sunlit top-left, deep underside) and the whole canopy
                is displaced by the turbulence filter, so no blob keeps
                a perfect-ellipse edge — the silhouette reads as
                foliage, not a cartoon cluster. Shade/hi blobs are
                blurred so they melt into the canopy. */}
            <g filter="url(#roughen)">
                {def.canopy.map(([cx, cy, rx, ry, tone], i) => (
                    <ellipse key={i} cx={cx} cy={cy} rx={rx} ry={ry} fill={`url(#canopy-${tone})`} />
                ))}
                {def.shade.map(([cx, cy, rx, ry], i) => (
                    <ellipse key={i} cx={cx} cy={cy} rx={rx} ry={ry} fill={tones[0]} opacity="0.45" filter="url(#soft-blur)" />
                ))}
                {def.hi.map(([cx, cy, rx, ry], i) => (
                    <ellipse key={i} cx={cx} cy={cy} rx={rx} ry={ry} fill={tones[3]} opacity="0.7" filter="url(#soft-blur)" />
                ))}
                {/* Leaf speckle: small dark/light leaf masses scattered
                    over the canopy so no blob keeps a smooth, bare
                    sphere surface — the foliage reads as leaves. */}
                {def.speckle.map(([cx, cy, rx, ry, tone], i) => (
                    <ellipse key={i} cx={cx} cy={cy} rx={rx} ry={ry} fill={tones[tone]} opacity="0.55" />
                ))}
                {snow && def.snow.map(([cx, cy, rx, ry], i) => (
                    <ellipse key={i} cx={cx} cy={cy} rx={rx} ry={ry} fill="url(#snow-shade)" opacity="0.95" filter="url(#soft-blur)" />
                ))}
                {fruit && def.fruit.map(([cx, cy, r], i) => (
                    <circle key={i} cx={cx} cy={cy} r={r} fill={i % 2 ? "#F76B15" : "#E5484D"} />
                ))}
                {blossom && def.blossom.map(([cx, cy, r], i) => (
                    <circle key={i} cx={cx} cy={cy} r={r} fill={i % 2 ? "#FDE7F1" : "#FFFFFF"} />
                ))}
            </g>
        </g>
        </g>
    );
}

function Snowman({x, s}) {
    return (
        <g transform={`translate(${x} 0) scale(${s})`}>
            {/* Soft ground shadow (blurred) + shaded snow: the three
                balls are radial-gradient snow (lit upper-left, cool
                shadow lower-right) and slightly squashed, not perfect
                flat-white circles. Twig arms with branchlets. */}
            <ellipse cx="0" cy="206" rx="30" ry="6" fill="#5B6B80" opacity="0.16" filter="url(#ground-shadow)" />
            <ellipse cx="0" cy="188" rx="22" ry="21" fill="url(#snow-shade)" />
            <ellipse cx="0" cy="156" rx="16" ry="15.5" fill="url(#snow-shade)" />
            <ellipse cx="0" cy="132" rx="11" ry="10.5" fill="url(#snow-shade)" />
            <path d="M-15 158 Q-28 148 -36 134 M-30 144 L-36 140 M-31 141 L-37 138" fill="none" stroke="#5A3D24" strokeWidth="2" strokeLinecap="round" />
            <path d="M15 158 Q28 148 36 134 M30 144 L36 140 M31 141 L37 138" fill="none" stroke="#5A3D24" strokeWidth="2" strokeLinecap="round" />
            <circle cx="-4" cy="130" r="1.6" fill="#1F2937" />
            <circle cx="4" cy="130" r="1.6" fill="#1F2937" />
            <path d="M0 133 L14 136 L0 138 Z" fill="#F76B15" />
            <rect x="-11" y="142" width="22" height="4" rx="2" fill="#1F2937" />
            <rect x="-7" y="128" width="14" height="9" rx="2" fill="#1F2937" />
            <rect x="-16" y="146" width="32" height="6" rx="3" fill="#E5484D" />
            <circle cx="0" cy="156" r="1.8" fill="#1F2937" />
            <circle cx="0" cy="168" r="1.8" fill="#1F2937" />
            <circle cx="0" cy="188" r="1.8" fill="#1F2937" />
        </g>
    );
}

// Falling-leaf / petal palettes (module scope so the useMemo calls
// below have no missing dependencies).
const LEAF_COLORS = ["#E8A13A", "#D9552C", "#C93B2E", "#F2C14E"];
const PETAL_COLORS = ["#F7A8C4", "#FDE7F1", "#FFFFFF", "#EE97B8"];

function SeasonScene({season}) {
    const tones = FOLIAGE[season];
    const ground = {
        winter: "#E9EEF4",
        spring: "#8FCE7E",
        summer: "#6DBE6A",
        autumn: "#A8A15C",
    }[season];
    const hill = {
        winter: "#DDE5EE",
        spring: "#7CC46E",
        summer: "#5CAD5C",
        autumn: "#96904E",
    }[season];
    // Mountain range behind the trees, in every season: snow-capped
    // peaks in winter, fresh green in spring, bare/rocky in summer,
    // autumnal tones in autumn. Two ranges for depth (far = lighter).
    const mountains = {
        winter: {far: "#B9C6D6", near: "#9FB0C4"},
        spring: {far: "#8FBE8A", near: "#79AC74"},
        summer: {far: "#9A9A8E", near: "#7E7E72"},
        autumn: {far: "#B98A5A", near: "#A1763F"},
    }[season];
    // Ground texture: grass tufts + stones in every season, fallen
    // leaves on the ground in autumn. Winter tufts are dry straw
    // poking through the snow, not green grass.
    const tuftColor = season === "winter" ? "#A8986A" : tones[0];
    const tufts = [[80, 244, 1], [190, 238, 0.8], [360, 248, 1.1], [560, 240, 0.9], [720, 246, 1], [900, 240, 0.85], [1080, 247, 1.05], [1150, 238, 0.8]];
    const stones = [[150, 250, 5, 3], [430, 252, 6, 3.5], [770, 250, 4, 2.5], [1010, 253, 5, 3]];
    const fallen = [[120, 246], [300, 250], [520, 247], [700, 251], [880, 248], [1060, 250]];
    return (
        <svg className={`app-backdrop-scene scene-${season}`} viewBox="0 0 1200 260" preserveAspectRatio="xMidYMax slice" aria-hidden="true" focusable="false">
            <defs>
                {/* Canopy shading: one radial gradient per foliage tone
                    — sunlit top-left, deep underside — so every blob is
                    lit like real foliage instead of a flat fill. */}
                {tones.map((tone, i) => (
                    <radialGradient key={i} id={`canopy-${i}`} cx="35%" cy="28%" r="78%">
                        <stop offset="0%" stopColor={shade(tone, 1.45)} />
                        <stop offset="55%" stopColor={tone} />
                        <stop offset="100%" stopColor={shade(tone, 0.55)} />
                    </radialGradient>
                ))}
                <linearGradient id="bark" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#3E2716" />
                    <stop offset="45%" stopColor="#7A5233" />
                    <stop offset="100%" stopColor="#38220F" />
                </linearGradient>
                {/* Mountains: hazy light tops (atmospheric perspective)
                    deepening toward the base — never a flat slab. */}
                <linearGradient id="mtn-far" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={shade(mountains.far, 1.35)} />
                    <stop offset="100%" stopColor={shade(mountains.far, 0.9)} />
                </linearGradient>
                <linearGradient id="mtn-near" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={shade(mountains.near, 1.25)} />
                    <stop offset="100%" stopColor={shade(mountains.near, 0.82)} />
                </linearGradient>
                <linearGradient id="hill-grad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={shade(hill, 1.2)} />
                    <stop offset="100%" stopColor={shade(hill, 0.92)} />
                </linearGradient>
                <linearGradient id="ground-grad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={shade(ground, 1.18)} />
                    <stop offset="100%" stopColor={shade(ground, 0.88)} />
                </linearGradient>
                <radialGradient id="snow-shade" cx="35%" cy="30%" r="80%">
                    <stop offset="0%" stopColor="#FFFFFF" />
                    <stop offset="70%" stopColor="#F2F6FB" />
                    <stop offset="100%" stopColor="#D5DEEA" />
                </radialGradient>
                {/* Organic edges: turbulence displacement breaks the
                    perfect zigzag / ellipse outlines into natural,
                    uneven ones (seeded, so the scene is stable across
                    renders). Soft blurs melt shade caps and shadows. */}
                <filter id="roughen" x="-5%" y="-5%" width="110%" height="110%">
                    <feTurbulence type="fractalNoise" baseFrequency="0.012 0.02" numOctaves="2" seed="7" result="n" />
                    <feDisplacementMap in="SourceGraphic" in2="n" scale="14" />
                </filter>
                <filter id="roughen-soft" x="-5%" y="-5%" width="110%" height="110%">
                    <feTurbulence type="fractalNoise" baseFrequency="0.008 0.014" numOctaves="2" seed="11" result="n" />
                    <feDisplacementMap in="SourceGraphic" in2="n" scale="8" />
                </filter>
                <filter id="soft-blur" x="-20%" y="-20%" width="140%" height="140%">
                    <feGaussianBlur stdDeviation="1.6" />
                </filter>
                <filter id="ground-shadow" x="-40%" y="-40%" width="180%" height="180%">
                    <feGaussianBlur stdDeviation="3" />
                </filter>
            </defs>
            {/* Depth order: far mountains -> near mountains -> hills ->
                trees -> front ground -> snowmen. Weather particles
                (separate DOM layers) fall in front of all of it. */}
            <g filter="url(#roughen-soft)">
                <path d="M0 165 L90 95 L150 140 L230 55 L310 135 L400 75 L480 140 L570 60 L660 135 L750 85 L830 140 L920 70 L1010 135 L1100 90 L1200 145 L1200 260 L0 260 Z" fill="url(#mtn-far)" />
                {season === "winter" && (
                    <g filter="url(#soft-blur)">
                        <path d="M205 82 L230 55 L255 82 L242 74 L230 86 L218 74 Z" fill="url(#snow-shade)" opacity="0.95" />
                        <path d="M545 87 L570 60 L595 87 L582 79 L570 91 L558 79 Z" fill="url(#snow-shade)" opacity="0.95" />
                        <path d="M895 97 L920 70 L945 97 L932 89 L920 101 L908 89 Z" fill="url(#snow-shade)" opacity="0.95" />
                    </g>
                )}
            </g>
            <g filter="url(#roughen-soft)">
                <path d="M0 190 L130 120 L240 180 L360 110 L480 185 L610 125 L740 182 L870 118 L1000 180 L1130 128 L1200 170 L1200 260 L0 260 Z" fill="url(#mtn-near)" />
                {season === "winter" && (
                    <g filter="url(#soft-blur)">
                        <path d="M340 132 L360 110 L380 132 L370 125 L360 135 L350 125 Z" fill="url(#snow-shade)" opacity="0.9" />
                        <path d="M850 140 L870 118 L890 140 L880 133 L870 143 L860 133 Z" fill="url(#snow-shade)" opacity="0.9" />
                    </g>
                )}
            </g>
            <path d="M0 210 Q 300 170 600 200 T 1200 190 L 1200 260 L 0 260 Z" fill="url(#hill-grad)" />
            <Tree x={110} s={0.85} shape="broad" flip={false} variant={season} swayDelay={0} />
            <Tree x={300} s={1.1} shape="tall" flip={false} variant={season} swayDelay={1.2} />
            <Tree x={470} s={0.75} shape="round" flip={true} variant={season} swayDelay={2.1} />
            <Tree x={640} s={1.0} shape="broad" flip={true} variant={season} swayDelay={0.6} />
            <Tree x={830} s={0.9} shape="tall" flip={true} variant={season} swayDelay={1.7} />
            <Tree x={1000} s={1.05} shape="round" flip={false} variant={season} swayDelay={2.6} />
            <Tree x={1140} s={0.65} shape="broad" flip={false} variant={season} swayDelay={3.1} />
            <path d="M0 228 Q 400 200 800 224 T 1200 220 L 1200 260 L 0 260 Z" fill="url(#ground-grad)" />
            {tufts.map(([x, y, s], i) => (
                <g key={i} transform={`translate(${x} ${y}) scale(${s})`} stroke={tuftColor} strokeWidth="1.6" strokeLinecap="round" fill="none" opacity="0.75">
                    <path d="M0 0 Q-2 -8 -5 -12" />
                    <path d="M0 0 Q0 -9 1 -14" />
                    <path d="M0 0 Q3 -7 6 -11" />
                </g>
            ))}
            {stones.map(([x, y, rx, ry], i) => (
                <ellipse key={i} cx={x} cy={y} rx={rx} ry={ry} fill="#8A8378" opacity="0.5" />
            ))}
            {season === "autumn" && fallen.map(([x, y], i) => (
                <ellipse key={i} cx={x} cy={y} rx="4" ry="2.4" fill={LEAF_COLORS[i % LEAF_COLORS.length]} opacity="0.85" transform={`rotate(${i * 37 % 60 - 30} ${x} ${y})`} />
            ))}
            {season === "winter" && (<>
                <Snowman x={210} s={0.9} />
                <Snowman x={920} s={0.7} />
            </>)}
        </svg>
    );
}

function AppBackdrop() {
    const weather = useSeasonWeather() || {};
    const season = weather.season || fallbackSeason();
    const condition = weather.condition || null;
    const windSpeed = Number(weather.windSpeedKmh) || 0;
    const windDir = Number(weather.windDirectionDeg) || 0;
    const windy = windSpeed > 20;
    const veryWindy = windSpeed > 40;
    // Horizontal drift for falling particles: wind direction in degrees
    // (meteorological "from" convention) projected onto the screen x
    // axis, scaled by speed and clamped so flakes never fly off-screen.
    const windDrift = windy
        ? Math.max(-120, Math.min(120, Math.sin((windDir * Math.PI) / 180) * windSpeed * 1.6))
        : 0;
    // Rain slants with the wind (same sign as the drift); calm rain
    // falls nearly straight down.
    const rainSlant = windy
        ? Math.max(-24, Math.min(24, (windDrift / 120) * 24))
        : 5;

    // Visibility is a requirement, not a garnish (the sibling AutoDS
    // build's live check measured its snow at 9/16480 sky pixels
    // changing in 5s — a faint dusting). Snow is 48 flakes, 5–12px,
    // opacity 0.7–1.0; rain is 36 streaks, 16–30px, opacity 0.5–0.9:
    // clearly felt in both themes, still transform/opacity only.
    const snowflakes = useMemo(() => {
        const rnd = mulberry32(20251202);
        return Array.from({length: 48}, (_, i) => ({
            id: i,
            x: rnd() * 100,
            size: 5 + rnd() * 7,
            dur: 9 + rnd() * 7,
            delay: -rnd() * 16,
            sway: 10 + rnd() * 26,
            swayDur: 2.4 + rnd() * 2.4,
            opacity: 0.7 + rnd() * 0.3,
        }));
    }, []);

    const raindrops = useMemo(() => {
        const rnd = mulberry32(20251203);
        return Array.from({length: 36}, (_, i) => ({
            id: i,
            x: rnd() * 100,
            dur: 0.7 + rnd() * 0.5,
            delay: -rnd() * 1.2,
            len: 16 + rnd() * 14,
            opacity: 0.5 + rnd() * 0.4,
        }));
    }, []);

    // Seasonal falling motion (in addition to the weather particles):
    // leaves drift down in autumn, petals in spring — gentle, decorative,
    // transform/opacity only, tumbling slowly as they fall.
    const fallingLeaves = useMemo(() => {
        const rnd = mulberry32(20251206);
        return Array.from({length: 14}, (_, i) => ({
            id: i,
            x: rnd() * 100,
            size: 10 + rnd() * 6,
            dur: 10 + rnd() * 6,
            delay: -rnd() * 16,
            sway: 14 + rnd() * 30,
            swayDur: 2.6 + rnd() * 2.2,
            color: LEAF_COLORS[i % LEAF_COLORS.length],
            opacity: 0.8 + rnd() * 0.2,
        }));
    }, []);

    const fallingPetals = useMemo(() => {
        const rnd = mulberry32(20251207);
        return Array.from({length: 14}, (_, i) => ({
            id: i,
            x: rnd() * 100,
            size: 8 + rnd() * 5,
            dur: 10 + rnd() * 5,
            delay: -rnd() * 15,
            sway: 12 + rnd() * 26,
            swayDur: 2.4 + rnd() * 2,
            color: PETAL_COLORS[i % PETAL_COLORS.length],
            opacity: 0.8 + rnd() * 0.2,
        }));
    }, []);

    const clouds = useMemo(() => {
        const rnd = mulberry32(20251204);
        return Array.from({length: 4}, (_, i) => ({
            id: i,
            top: 4 + rnd() * 22,
            scale: 0.6 + rnd() * 0.6,
            dur: 55 + rnd() * 45,
            delay: -rnd() * 60,
            drift: 60 + rnd() * 120,
        }));
    }, []);

    const windStreaks = useMemo(() => {
        const rnd = mulberry32(20251205);
        return Array.from({length: 6}, (_, i) => ({
            id: i,
            top: 8 + rnd() * 55,
            dur: 1.1 + rnd() * 0.9,
            delay: -rnd() * 2,
            len: 60 + rnd() * 90,
            opacity: 0.18 + rnd() * 0.2,
        }));
    }, []);

    const showSnow = condition === "snow";
    const showRain = condition === "rain" || condition === "storm";
    const showClouds = condition === "cloudy" || condition === "storm";
    // Night is local hour 19:00–06:00 (realism addition): a clear sky
    // at night shows the moon, not the sun — the provider still
    // reports code 0 ("sunny") after dark. Only the sun is replaced;
    // clouds/rain/snow are unchanged.
    const hour = new Date().getHours();
    const isNight = hour >= 19 || hour < 6;
    const showSun = condition === "sunny" && !isNight;
    const showMoon = condition === "sunny" && isNight;
    const storm = condition === "storm";

    // The season drives the GLOBAL ambient accents (SeasonAccent.css):
    // it lives on <html> so the ::before rules can see it from anywhere
    // in the tree, and it follows the hook — astronomical boundaries,
    // so Dec 2 renders autumn, not winter.
    useEffect(() => {
        document.documentElement.dataset.season = season;
        return () => { delete document.documentElement.dataset.season; };
    }, [season]);

    return (
        <div
            className={`app-backdrop scene-${season}${condition ? ` weather-${condition}` : " weather-none"}${windy ? " is-windy" : ""}${veryWindy ? " is-very-windy" : ""}`}
            style={{"--wind-drift": `${windDrift}px`, "--rain-slant": `${rainSlant}deg`}}
            aria-hidden="true"
        >
            {showSun && (
                <div className="backdrop-sun">
                    <span className="backdrop-sun-rays" />
                    <span className="backdrop-sun-core" />
                </div>
            )}
            {showMoon && (
                <>
                    <div className="backdrop-stars" />
                    <div className="backdrop-moon">
                        <span className="backdrop-moon-core" />
                    </div>
                </>
            )}
            {showClouds && (
                <div className={`backdrop-clouds${storm ? " backdrop-clouds-storm" : ""}`}>
                    {clouds.map((c) => (
                        <span
                            key={c.id}
                            className="backdrop-cloud"
                            style={{"--cloud-top": `${c.top}%`, "--cloud-scale": c.scale, "--cloud-dur": `${c.dur}s`, "--cloud-delay": `${c.delay}s`, "--cloud-drift": `${c.drift}px`}}
                        />
                    ))}
                </div>
            )}
            <SeasonScene season={season} />
            {season === "autumn" && (
                <div className="backdrop-leaves">
                    {fallingLeaves.map((f) => (
                        <span
                            key={f.id}
                            className="falling-leaf"
                            style={{"--fall-x": `${f.x}%`, "--fall-size": `${f.size}px`, "--fall-dur": `${f.dur}s`, "--fall-delay": `${f.delay}s`, "--fall-sway": `${f.sway}px`, "--fall-sway-dur": `${f.swayDur}s`, "--fall-opacity": f.opacity, "--fall-color": f.color}}
                        >
                            <i />
                        </span>
                    ))}
                </div>
            )}
            {season === "spring" && (
                <div className="backdrop-petals">
                    {fallingPetals.map((f) => (
                        <span
                            key={f.id}
                            className="falling-petal"
                            style={{"--fall-x": `${f.x}%`, "--fall-size": `${f.size}px`, "--fall-dur": `${f.dur}s`, "--fall-delay": `${f.delay}s`, "--fall-sway": `${f.sway}px`, "--fall-sway-dur": `${f.swayDur}s`, "--fall-opacity": f.opacity, "--fall-color": f.color}}
                        >
                            <i />
                        </span>
                    ))}
                </div>
            )}
            {showSnow && (
                <div className="backdrop-snow">
                    {snowflakes.map((f) => (
                        <span
                            key={f.id}
                            className="snowflake"
                            style={{"--flake-x": `${f.x}%`, "--flake-size": `${f.size}px`, "--flake-dur": `${f.dur}s`, "--flake-delay": `${f.delay}s`, "--flake-sway": `${f.sway}px`, "--flake-sway-dur": `${f.swayDur}s`, "--flake-opacity": f.opacity}}
                        >
                            <i />
                        </span>
                    ))}
                </div>
            )}
            {showRain && (
                <div className={`backdrop-rain${storm ? " backdrop-rain-storm" : ""}`}>
                    {raindrops.map((d) => (
                        <span
                            key={d.id}
                            className="raindrop"
                            style={{"--drop-x": `${d.x}%`, "--drop-dur": `${d.dur}s`, "--drop-delay": `${d.delay}s`, "--drop-len": `${d.len}px`, "--drop-opacity": d.opacity}}
                        />
                    ))}
                </div>
            )}
            {veryWindy && (
                <div className="backdrop-wind">
                    {windStreaks.map((w) => (
                        <span
                            key={w.id}
                            className="wind-streak"
                            style={{"--streak-top": `${w.top}%`, "--streak-dur": `${w.dur}s`, "--streak-delay": `${w.delay}s`, "--streak-len": `${w.len}px`, "--streak-opacity": w.opacity}}
                        />
                    ))}
                </div>
            )}
        </div>
    );
}

export default AppBackdrop;
