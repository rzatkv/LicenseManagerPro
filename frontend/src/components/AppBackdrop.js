import React, {useEffect, useMemo} from "react";
import {useSeasonWeather} from "../utils/useSeasonWeather";
import "./AppBackdrop.css";
import "./SeasonAccent.css";

/**
 * Seasonal / weather scene backdrop (v3.0.26 fix round — REPLACES the
 * v3.0.17–v3.0.19 aurora blobs, which are gone).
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
 * v3.0.26 fix round (this file + AppBackdrop.css ONLY):
 *   (a) MOTION — diagnosed on the deployed demo: reduced-motion is
 *       false and every animation is running; the v3.0.25 values were
 *       simply below the visible threshold (sway ±0.6deg ≈ 1px at the
 *       canopy, clouds ~3px/s). Sway is now ±3.5deg + ±5px translate
 *       over 4s, clouds drift 140–220px over 26–36s (~12px/s), leaves
 *       fall in 6–9s instead of 10–16s.
 *   (b) MOON — the v3.0.25 rule (sunny && night) hid the moon whenever
 *       the live weather was anything but sunny. The moon now renders
 *       at night for every condition EXCEPT storm, dimmed to ~0.55
 *       while precipitation falls; stars render with it.
 *   (c) LEAVES/PETALS — suppressed while snow, rain or storm falls
 *       (falling leaves in snowfall was the contradiction); they stay
 *       on the ground/trees, they just don't fall.
 *   (e) REALISM — canopies rebuilt as irregular, asymmetric masses
 *       (varied sizes, off-centre lobes, no neat ellipse cluster),
 *       glossy radial highlights toned down, trunks flare at the base
 *       with branches forking up into the canopy, mountains are now
 *       THREE ranges (hazy rolling far range, varied mid range,
 *       sharper near range) instead of two flat tan zigzags.
 *       Round 2 (after a local strip-screenshot eye-check): a heavily
 *       blurred canopy "wash" under-mass merges each canopy into one
 *       soft silhouette so the blobs read as leaf texture, not
 *       balloons; branches are thinner/darker; the near range gets
 *       dramatically varied summit heights, rounded domes and soft
 *       slope patches; the far range is hazier still (0.45).
 *       Round 3: all canopy blobs share one base-tone gradient
 *       (per-blob tone steps read as separate coloured balls) with
 *       depth from the shade/hi/speckle layers; stronger turbulence
 *       displacement (24 / 14); mountain slopes are bowed curves,
 *       not straight triangle edges.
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

// Natural trees (v3.0.25 scene, reworked v3.0.26 for realism): NOT
// cartoon/lollipop trees. Each canopy is an IRREGULAR, ASYMMETRIC
// mass — overlapping foliage blobs of deliberately varied sizes and
// proportions (wide flat masses, tall narrow lobes, small off-centre
// tufts sticking out on one side only), never a neat symmetric
// cluster of similar ellipses. Colours are muted and natural — the
// v3.0.25 autumn orange was oversaturated and the radial highlight
// (shade 1.45) read as gloss; the gradient highlight is now 1.22 and
// the hi blobs are 0.45 opacity. Trunks flare at the base and fork
// into branches that reach up INTO the canopy, with fine twigs.
// Three silhouettes ("broad", "tall", "round"), mirrored/scaled
// differently per tree, so no two trees in the strip look alike.
// Seasonal treatment comes from the foliage palette + extras (snow
// caps in winter, fruit in summer, blossom dots in spring, multi-tone
// canopy in autumn).
const FOLIAGE = {
    winter: ["#27573F", "#2F6A4C", "#3F8261", "#5A9A76"],
    spring: ["#C97E9E", "#DDA0B8", "#EFB9CB", "#F6D2DF"],
    summer: ["#2E7A44", "#3C9953", "#55AC67", "#79C48A"],
    autumn: ["#9E5220", "#BC6A28", "#D08A3E", "#DFAF5E"],
};
// Canopy blobs: [cx, cy, rx, ry, tone]. Shade/hi are extra depth
// blobs (darker low inside / sunlit high). Snow/fruit/blossom are
// the seasonal extras, positioned on each shape's own canopy.
const TREE_SHAPES = {
    broad: {
        trunk: "M-8 210 Q-9 192 -7 148 Q-6 132 0 124 Q6 132 7 148 Q9 192 8 210 Q0 214 -8 210 Z",
        branches: ["M0 150 Q-16 128 -26 104", "M0 140 Q14 118 24 98", "M-1 128 Q-6 108 -4 88", "M0 162 Q-26 142 -36 118", "M0 160 Q22 140 32 116", "M-2 118 Q-14 100 -12 78"],
        twigs: ["M-26 104 Q-32 94 -34 84", "M24 98 Q30 88 32 78", "M-4 88 Q-6 78 -2 70", "M-14 118 Q-22 112 -28 104", "M-36 118 Q-42 108 -44 98", "M32 116 Q38 106 40 96", "M-12 78 Q-16 68 -14 58", "M12 96 Q18 86 16 74"],
        wash: [[-4, 102, 52, 37], [18, 82, 30, 23]],
        canopy: [[-6, 102, 50, 34, 1], [-42, 120, 36, 24, 0], [44, 114, 32, 24, 1], [-24, 76, 28, 22, 2], [26, 70, 26, 20, 2], [2, 54, 22, 16, 2], [-54, 140, 20, 13, 0], [52, 142, 22, 13, 0], [-60, 94, 15, 19, 1], [58, 86, 13, 17, 0], [-10, 38, 13, 11, 2], [34, 96, 15, 25, 1]],
        shade: [[-14, 128, 20, 12], [16, 130, 18, 11]],
        hi: [[-22, 82, 15, 9], [14, 66, 11, 7]],
        speckle: [[-30, 90, 7, 5, 0], [10, 80, 6, 5, 3], [30, 110, 7, 5, 0], [-10, 120, 6, 4, 3], [0, 60, 6, 5, 0], [-45, 130, 6, 4, 3], [45, 125, 7, 5, 0], [20, 145, 6, 4, 3]],
        snow: [[-18, 72, 24, 8], [14, 66, 20, 7], [0, 52, 18, 7], [-38, 112, 18, 6], [36, 110, 18, 6]],
        fruit: [[-18, 118, 5], [20, 126, 5], [4, 146, 5], [-38, 150, 4], [38, 152, 4], [-6, 96, 4]],
        blossom: [[-20, 112, 5], [22, 122, 5], [2, 140, 5], [-36, 146, 4], [36, 148, 4], [-4, 92, 4]],
    },
    tall: {
        trunk: "M-7 210 Q-8 192 -6 150 Q-5 130 0 122 Q5 130 6 150 Q8 192 7 210 Q0 213 -7 210 Z",
        branches: ["M0 152 Q-10 130 -16 106", "M0 144 Q10 122 16 102", "M-1 132 Q-4 112 -2 94", "M0 164 Q-14 146 -20 128", "M0 158 Q14 138 20 118", "M-2 108 Q-10 92 -8 74"],
        twigs: ["M-16 106 Q-22 96 -24 86", "M16 102 Q22 92 24 82", "M-2 94 Q-4 84 0 76", "M-10 122 Q-16 116 -20 108", "M-20 128 Q-26 118 -28 108", "M20 118 Q26 108 28 98", "M-8 74 Q-12 64 -10 54", "M8 88 Q12 78 10 68"],
        wash: [[-2, 98, 29, 56], [6, 70, 18, 27]],
        canopy: [[-2, 98, 28, 56, 1], [-20, 122, 18, 30, 0], [20, 116, 18, 30, 1], [0, 52, 20, 28, 2], [-12, 78, 15, 24, 2], [14, 76, 14, 22, 0], [-4, 142, 22, 18, 0], [-28, 96, 12, 18, 1], [26, 88, 11, 16, 2], [-8, 28, 11, 13, 2], [10, 140, 13, 10, 1]],
        shade: [[-8, 125, 14, 12], [10, 128, 12, 10]],
        hi: [[-8, 60, 10, 14], [8, 88, 9, 12]],
        speckle: [[-12, 70, 5, 4, 0], [10, 60, 5, 4, 3], [-8, 100, 5, 4, 3], [12, 120, 5, 4, 0], [0, 140, 6, 4, 3], [-16, 130, 5, 4, 0], [14, 90, 5, 4, 3], [0, 45, 5, 4, 0]],
        snow: [[-8, 48, 14, 6], [8, 72, 14, 6], [0, 30, 12, 6], [-16, 112, 12, 5], [16, 110, 12, 5]],
        fruit: [[-10, 110, 4], [12, 118, 4], [0, 140, 4], [-16, 130, 4], [16, 132, 4], [0, 80, 4]],
        blossom: [[-10, 105, 4], [12, 112, 4], [0, 135, 4], [-14, 125, 4], [14, 128, 4], [0, 75, 4]],
    },
    round: {
        trunk: "M-8 210 Q-9 192 -7 152 Q-6 136 0 128 Q6 136 7 152 Q9 192 8 210 Q0 214 -8 210 Z",
        branches: ["M0 155 Q-16 132 -24 108", "M0 148 Q14 126 22 104", "M-1 134 Q-5 112 -3 94", "M0 166 Q-24 146 -32 124", "M0 162 Q22 142 30 120", "M-2 120 Q-12 102 -10 82"],
        twigs: ["M-24 108 Q-30 98 -32 88", "M22 104 Q28 94 30 84", "M-3 94 Q-5 84 -1 76", "M-12 124 Q-18 118 -24 110", "M-32 124 Q-38 114 -40 104", "M30 120 Q36 110 38 100", "M-10 82 Q-14 72 -12 62", "M10 98 Q14 88 12 78"],
        wash: [[-2, 106, 42, 39], [14, 84, 25, 21]],
        canopy: [[-4, 108, 42, 38, 1], [-34, 124, 26, 22, 0], [32, 122, 26, 22, 1], [-18, 82, 26, 22, 2], [18, 76, 24, 20, 2], [0, 60, 20, 16, 2], [-46, 138, 18, 12, 0], [46, 140, 18, 12, 0], [-48, 100, 13, 16, 1], [12, 44, 12, 10, 2], [-24, 58, 14, 12, 0]],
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
                trunk edge is displaced so it is not a perfect stick,
                and the branches are thin and dark so they read as
                wood inside the canopy, not drawn lines. */}
            <path d={def.trunk} fill="url(#bark)" filter="url(#roughen-soft)" />
            {def.branches.map((d, i) => (
                <path key={i} d={d} fill="none" stroke="#4A3018" strokeWidth={i === 0 ? 3 : 2.5} strokeLinecap="round" />
            ))}
            {def.twigs.map((d, i) => (
                <path key={i} d={d} fill="none" stroke="#4A3018" strokeWidth="1.4" strokeLinecap="round" />
            ))}
            {/* Canopy wash (v3.0.26 realism round 2): two large,
                heavily blurred masses in the base tone UNDER the
                detail blobs, so the canopy silhouette reads as ONE
                soft foliage mass instead of a cluster of separate
                bubbles — the blobs on top then read as leaf texture
                inside the mass, not as balloons. */}
            {def.wash.map(([cx, cy, rx, ry], i) => (
                <ellipse key={i} cx={cx} cy={cy} rx={rx} ry={ry} fill={tones[1]} opacity="0.9" filter="url(#canopy-wash)" />
            ))}
            {/* Canopy: every blob uses the SAME base-tone gradient
                (v3.0.26 realism round 3 — per-blob tone steps made
                each blob read as a separate coloured ball); depth
                comes from the shade/hi/speckle layers below, so the
                canopy is one tonal mass with internal leaf texture.
                The whole canopy is displaced by the turbulence
                filter, so no blob keeps a perfect-ellipse edge. */}
            <g filter="url(#roughen)">
                {def.canopy.map(([cx, cy, rx, ry], i) => (
                    <ellipse key={i} cx={cx} cy={cy} rx={rx} ry={ry} fill="url(#canopy-1)" />
                ))}
                {def.shade.map(([cx, cy, rx, ry], i) => (
                    <ellipse key={i} cx={cx} cy={cy} rx={rx} ry={ry} fill={tones[0]} opacity="0.35" filter="url(#soft-blur)" />
                ))}
                {def.hi.map(([cx, cy, rx, ry], i) => (
                    <ellipse key={i} cx={cx} cy={cy} rx={rx} ry={ry} fill={tones[3]} opacity="0.45" filter="url(#soft-blur)" />
                ))}
                {/* Leaf speckle: small dark/light leaf masses scattered
                    over the canopy so no blob keeps a smooth, bare
                    sphere surface — the foliage reads as leaves. */}
                {def.speckle.map(([cx, cy, rx, ry, tone], i) => (
                    <ellipse key={i} cx={cx} cy={cy} rx={rx} ry={ry} fill={tones[tone]} opacity="0.4" />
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
// below have no missing dependencies). Leaves vary across gold,
// orange, amber, red and brown — five tones, so the shower reads as
// real autumn foliage, not one flat colour.
const LEAF_COLORS = ["#D08A3E", "#BC6A28", "#A85A24", "#DFAF5E", "#B83A26"];
const PETAL_COLORS = ["#F7A8C4", "#FDE7F1", "#FFFFFF", "#EE97B8"];

// REALISTIC falling leaves (v3.0.26, user: leaves must read as real
// leaves, not flat cartoon ovals). Each falling leaf is a small inline
// SVG: a pointed blade with a gently wavy, slightly asymmetric edge
// (three variants, so no two leaves share a silhouette), a midrib +
// side veins in a darker shade of the same colour, a short curved
// stem, and a radial gradient (sunlit centre, deeper edge) so the
// blade has depth instead of a flat fill. Petals are the same idea:
// a soft teardrop with a faint central crease and a pale-centre
// gradient. The <i> wrapper still carries the tumble animation; the
// svg just fills it. viewBox 24x32 (leaf) / 20x26 (petal), portrait,
// so the CSS sizes the <i> taller than wide.
const LEAF_BLADES = [
    "M12 1 C16 6 19 12 17.5 19 C16.5 24 14 27 12 28 C10 27 7.5 24 6.5 19 C5 12 8 6 12 1 Z",
    "M12 1 C17 5 20 11 19 18 C18 24 15 27 12 28.5 C9 27 6 24 5 18 C4 11 7 5 12 1 Z",
    "M12 1 C15 4 19 9 18 15 C19 20 16 25 12 28 C9 26 5 22 5.5 16 C6 10 8 5 12 1 Z",
];
const LEAF_VEINS = [
    "M12 3 L12 27",
    "M12 9 Q14.5 11 16 13 M12 9 Q9.5 11 8 13",
    "M12 15 Q15 17 17 19 M12 15 Q9 17 7 19",
    "M12 21 Q13.5 22.5 15 24 M12 21 Q10.5 22.5 9 24",
];
const PETAL_BLADES = [
    "M10 1 C14 4 17 9 16 15 C15 21 12.5 24 10 25 C7.5 24 5 21 4 15 C3 9 6 4 10 1 Z",
    "M10 1 C13 3 16 8 15.5 14 C15 20 12.5 24 10 25 C7 24 4.5 20 4.5 14 C4.5 8 7 3 10 1 Z",
];

function LeafSvg({color, variant, uid}) {
    const light = shade(color, 1.3);
    const dark = shade(color, 0.6);
    const vein = shade(color, 0.5);
    return (
        <svg viewBox="0 0 24 32" aria-hidden="true" focusable="false">
            <defs>
                <radialGradient id={uid} cx="42%" cy="34%" r="75%">
                    <stop offset="0%" stopColor={light} />
                    <stop offset="60%" stopColor={color} />
                    <stop offset="100%" stopColor={dark} />
                </radialGradient>
            </defs>
            <path d={LEAF_BLADES[variant % LEAF_BLADES.length]} fill={`url(#${uid})`} />
            {LEAF_VEINS.map((d, i) => (
                <path key={i} d={d} fill="none" stroke={vein} strokeWidth={i === 0 ? 1 : 0.7} strokeLinecap="round" opacity="0.8" />
            ))}
            <path d="M12 28 C12 30 12.5 31 13.5 32" fill="none" stroke={vein} strokeWidth="1.1" strokeLinecap="round" />
        </svg>
    );
}

function PetalSvg({color, variant, uid}) {
    const light = shade(color, 1.25);
    const edge = shade(color, 0.82);
    const crease = shade(color, 0.72);
    return (
        <svg viewBox="0 0 20 26" aria-hidden="true" focusable="false">
            <defs>
                <radialGradient id={uid} cx="50%" cy="38%" r="72%">
                    <stop offset="0%" stopColor={light} />
                    <stop offset="65%" stopColor={color} />
                    <stop offset="100%" stopColor={edge} />
                </radialGradient>
            </defs>
            <path d={PETAL_BLADES[variant % PETAL_BLADES.length]} fill={`url(#${uid})`} />
            <path d="M10 4 C10.5 10 10.5 16 10 23" fill="none" stroke={crease} strokeWidth="0.7" strokeLinecap="round" opacity="0.55" />
        </svg>
    );
}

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
    // Mountain ranges behind the trees, in every season — THREE
    // ranges for real depth (v3.0.26; the v3.0.25 two flat tan zigzags
    // read as cardboard). Far = hazy, pale, low-relief rolling ridge
    // at 0.6 opacity (atmospheric perspective); mid = varied peaks,
    // a mix of sharp summits and rounded shoulders; near = sharper,
    // deeper, more contrasted. The far range is deliberately the
    // palest and least saturated so the eye reads distance; the near
    // range carries the season's earth tone. Snow caps sit on the
    // mid + near summits in winter (positions match the peaks below).
    const mountains = {
        winter: {far: "#C6D0DD", mid: "#AEBCCB", near: "#93A3B6"},
        spring: {far: "#A9CBA0", mid: "#8FB985", near: "#74A86B"},
        summer: {far: "#B3B3A8", mid: "#97977F", near: "#7C7C6E"},
        autumn: {far: "#C79A68", mid: "#B3854F", near: "#96693A"},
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
                    — softly lit top, deep underside. v3.0.26: the
                    highlight is muted (1.22, was 1.45) so the canopy
                    reads as matte foliage, not glossed plastic. */}
                {tones.map((tone, i) => (
                    <radialGradient key={i} id={`canopy-${i}`} cx="35%" cy="28%" r="78%">
                        <stop offset="0%" stopColor={shade(tone, 1.22)} />
                        <stop offset="55%" stopColor={tone} />
                        <stop offset="100%" stopColor={shade(tone, 0.62)} />
                    </radialGradient>
                ))}
                <linearGradient id="bark" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#3E2716" />
                    <stop offset="45%" stopColor="#7A5233" />
                    <stop offset="100%" stopColor="#38220F" />
                </linearGradient>
                {/* Mountains: hazy light tops (atmospheric perspective)
                    deepening toward the base — never a flat slab. The
                    mid range gets its own gradient so the three ranges
                    step down in lightness toward the viewer. */}
                <linearGradient id="mtn-far" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={shade(mountains.far, 1.35)} />
                    <stop offset="100%" stopColor={shade(mountains.far, 0.9)} />
                </linearGradient>
                <linearGradient id="mtn-mid" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={shade(mountains.mid, 1.3)} />
                    <stop offset="100%" stopColor={shade(mountains.mid, 0.86)} />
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
                    <feDisplacementMap in="SourceGraphic" in2="n" scale="24" />
                </filter>
                <filter id="roughen-soft" x="-5%" y="-5%" width="110%" height="110%">
                    <feTurbulence type="fractalNoise" baseFrequency="0.008 0.014" numOctaves="2" seed="11" result="n" />
                    <feDisplacementMap in="SourceGraphic" in2="n" scale="14" />
                </filter>
                <filter id="soft-blur" x="-20%" y="-20%" width="140%" height="140%">
                    <feGaussianBlur stdDeviation="1.6" />
                </filter>
                {/* Canopy wash: a heavy blur that melts the under-mass
                    into one soft foliage silhouette (see Tree). */}
                <filter id="canopy-wash" x="-40%" y="-40%" width="180%" height="180%">
                    <feGaussianBlur stdDeviation="7" />
                </filter>
                <filter id="ground-shadow" x="-40%" y="-40%" width="180%" height="180%">
                    <feGaussianBlur stdDeviation="3" />
                </filter>
            </defs>
            {/* Depth order: far mountains -> mid mountains -> near
                mountains -> hills -> trees -> front ground -> snowmen.
                Weather particles (separate DOM layers) fall in front
                of all of it. */}
            <g filter="url(#roughen-soft)" opacity="0.45">
                <path d="M0 178 Q70 138 140 158 T280 150 Q350 122 420 148 T560 152 Q630 126 700 150 T840 146 Q910 120 980 148 T1120 150 Q1160 138 1200 152 L1200 260 L0 260 Z" fill="url(#mtn-far)" />
            </g>
            <g filter="url(#roughen-soft)">
                <path d="M0 195 Q35 172 70 150 Q110 128 145 152 Q180 127 215 102 Q240 130 265 158 Q305 138 335 162 Q380 137 425 112 Q455 96 485 128 Q515 150 545 172 Q585 145 625 118 Q655 140 685 162 Q725 142 765 168 Q810 142 855 115 Q885 138 915 162 Q955 144 995 125 Q1035 108 1065 138 Q1105 153 1145 168 Q1172 155 1200 142 L1200 260 L0 260 Z" fill="url(#mtn-mid)" />
                {season === "winter" && (
                    <g filter="url(#soft-blur)">
                        <path d="M195 123 L215 102 L235 123 L226 116 L215 126 L204 116 Z" fill="url(#snow-shade)" opacity="0.95" />
                        <path d="M605 138 L625 118 L645 138 L636 131 L625 141 L614 131 Z" fill="url(#snow-shade)" opacity="0.95" />
                        <path d="M835 135 L855 115 L875 135 L866 128 L855 138 L844 128 Z" fill="url(#snow-shade)" opacity="0.95" />
                    </g>
                )}
            </g>
            <g filter="url(#roughen-soft)">
                {/* Near range (v3.0.26 realism round 2): peaks vary
                    dramatically in height (one tall summit, low
                    saddles) and two shoulders are rounded domes, so
                    the skyline is not a regular sawtooth. Soft dark
                    + light patches on the slopes break the flat fill
                    (scree / shadowed gullies / sunlit faces). */}
                <path d="M0 205 Q55 172 110 140 Q140 162 170 185 Q218 142 265 98 Q302 136 340 175 Q385 185 430 195 Q478 162 525 128 Q560 162 600 185 Q652 162 705 138 Q748 164 790 190 Q838 148 885 105 Q922 142 960 180 Q1012 156 1065 132 Q1100 160 1130 175 Q1165 164 1200 152 L1200 260 L0 260 Z" fill="url(#mtn-near)" />
                <g filter="url(#soft-blur)">
                    <ellipse cx="310" cy="195" rx="42" ry="16" fill={shade(mountains.near, 0.7)} opacity="0.3" />
                    <ellipse cx="660" cy="205" rx="52" ry="18" fill={shade(mountains.near, 0.7)} opacity="0.3" />
                    <ellipse cx="960" cy="192" rx="44" ry="15" fill={shade(mountains.near, 0.7)} opacity="0.3" />
                    <ellipse cx="450" cy="178" rx="36" ry="12" fill={shade(mountains.near, 1.25)} opacity="0.25" />
                    <ellipse cx="800" cy="172" rx="30" ry="11" fill={shade(mountains.near, 1.25)} opacity="0.25" />
                </g>
                {season === "winter" && (
                    <g filter="url(#soft-blur)">
                        <path d="M247 117 L265 98 L283 117 L275 110 L265 120 L255 110 Z" fill="url(#snow-shade)" opacity="0.9" />
                        <path d="M867 124 L885 105 L903 124 L895 117 L885 127 L875 117 Z" fill="url(#snow-shade)" opacity="0.9" />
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
    // transform/opacity only, tumbling slowly as they fall. v3.0.26:
    // fall is 6–9s (was 10–16s) so the motion is visible within 5s,
    // and the tumble is quicker too. SUPPRESSED while precipitation
    // falls (see showLeaves/showPetals below) — falling leaves in
    // snowfall was the contradiction the live check caught.
    const fallingLeaves = useMemo(() => {
        const rnd = mulberry32(20251206);
        return Array.from({length: 14}, (_, i) => ({
            id: i,
            x: rnd() * 100,
            size: 10 + rnd() * 6,
            dur: 6 + rnd() * 3,
            delay: -rnd() * 9,
            sway: 14 + rnd() * 30,
            swayDur: 1.6 + rnd() * 1.2,
            color: LEAF_COLORS[i % LEAF_COLORS.length],
            variant: i % LEAF_BLADES.length,
            opacity: 0.8 + rnd() * 0.2,
        }));
    }, []);

    const fallingPetals = useMemo(() => {
        const rnd = mulberry32(20251207);
        return Array.from({length: 14}, (_, i) => ({
            id: i,
            x: rnd() * 100,
            size: 8 + rnd() * 5,
            dur: 6 + rnd() * 3,
            delay: -rnd() * 9,
            sway: 12 + rnd() * 26,
            swayDur: 1.6 + rnd() * 1.2,
            color: PETAL_COLORS[i % PETAL_COLORS.length],
            variant: i % PETAL_BLADES.length,
            opacity: 0.8 + rnd() * 0.2,
        }));
    }, []);

    const clouds = useMemo(() => {
        const rnd = mulberry32(20251204);
        return Array.from({length: 4}, (_, i) => ({
            id: i,
            top: 4 + rnd() * 22,
            scale: 0.6 + rnd() * 0.6,
            // v3.0.26: 26–36s over a 140–220px swing ≈ 12px/s — a cloud
            // is ~60px from where it was after 5s. The v3.0.25
            // 55–100s / 60–180px moved ~3px/s and was invisible in a
            // 5s comparison (diagnosed on the deployed demo).
            dur: 26 + rnd() * 10,
            delay: -rnd() * 30,
            drift: 140 + rnd() * 80,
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
    // Precipitation, for the moon-dim + leaf-suppression rules below.
    const precip = showSnow || showRain;
    // Night is local hour 19:00–06:00 (realism addition): at night the
    // sun is replaced by the moon — a sun at night would be the
    // unrealistic bit. v3.0.26: the moon renders at night for EVERY
    // condition EXCEPT storm (the v3.0.25 sunny-only rule hid it
    // whenever the live weather was snowy/cloudy/rainy). It is dimmed
    // to ~0.55 while precipitation falls (moonlight through cloud).
    // Stars render with the moon. Condition null (season-only, no
    // weather data) is a clear-ish sky, so the moon shows there too.
    const hour = new Date().getHours();
    const isNight = hour >= 19 || hour < 6;
    const showSun = condition === "sunny" && !isNight;
    const showMoon = isNight && condition !== "storm";
    const storm = condition === "storm";
    // Falling leaves (autumn) / petals (spring) are suppressed while
    // precipitation falls — leaves may stay on the ground/trees, they
    // just don't fall through snow or rain.
    const showLeaves = season === "autumn" && !precip;
    const showPetals = season === "spring" && !precip;

    // The season drives the GLOBAL ambient accents (SeasonAccent.css):
    // it lives on <html> so the ::before rules can see it from anywhere
    // in the tree, and it follows the hook — astronomical boundaries,
    // so Dec 2 renders autumn, not winter.
    useEffect(() => {
        document.documentElement.dataset.season = season;
        return () => { delete document.documentElement.dataset.season; };
    }, [season]);

    // Random accent scatter (v3.0.26, user: the seasonal marks must
    // be RANDOMLY SCATTERED per element — not all on the top corner).
    // Each accented host gets a random data-accent-slot 0–5 ONCE
    // (stable — never re-randomized, so marks never jump around).
    // A MutationObserver catches hosts added later (navigation,
    // modals, dynamic content). The slot only chooses WHICH edge /
    // corner (SeasonAccent.css); the mark still sits half-hanging off
    // that edge, so it cannot cover text. Selector must match the
    // host list in SeasonAccent.css (including the ::after hosts
    // .social-panel / .profile-password-trigger).
    useEffect(() => {
        const HOSTS = ".glass-card:not(.social-panel):not(.summary-box), .dashboard-block, .login-form, .modal-card, button:not(.slider-dot):not(.profile-password-trigger):not(.notif-bell-btn):not(.layout-sidebar-close):not(.modal-close), .action-btn, .layout-nav-link, .layout-bottomnav-link, .summary-icon, .chart-title-icon, .layout-nav-icon, .social-panel, .profile-password-trigger";
        const assignSlots = (root) => {
            if (!root || root.nodeType !== 1) return;
            const hosts = [];
            if (root.matches && root.matches(HOSTS)) hosts.push(root);
            hosts.push(...root.querySelectorAll(HOSTS));
            for (const el of hosts) {
                if (!el.hasAttribute("data-accent-slot")) {
                    el.setAttribute("data-accent-slot", String(Math.floor(Math.random() * 6)));
                }
            }
        };
        assignSlots(document.body);
        const obs = new MutationObserver((mutations) => {
            for (const m of mutations) {
                for (const node of m.addedNodes) assignSlots(node);
            }
        });
        obs.observe(document.body, {childList: true, subtree: true});
        return () => obs.disconnect();
    }, []);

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
                    <div className={`backdrop-moon${precip ? " backdrop-moon-dim" : ""}`}>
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
            {showLeaves && (
                <div className="backdrop-leaves">
                    {fallingLeaves.map((f) => (
                        <span
                            key={f.id}
                            className="falling-leaf"
                            style={{"--fall-x": `${f.x}%`, "--fall-size": `${f.size}px`, "--fall-dur": `${f.dur}s`, "--fall-delay": `${f.delay}s`, "--fall-sway": `${f.sway}px`, "--fall-sway-dur": `${f.swayDur}s`, "--fall-opacity": f.opacity, "--fall-color": f.color}}
                        >
                            <i><LeafSvg color={f.color} variant={f.variant} uid={`leaf-grad-${f.id}`} /></i>
                        </span>
                    ))}
                </div>
            )}
            {showPetals && (
                <div className="backdrop-petals">
                    {fallingPetals.map((f) => (
                        <span
                            key={f.id}
                            className="falling-petal"
                            style={{"--fall-x": `${f.x}%`, "--fall-size": `${f.size}px`, "--fall-dur": `${f.dur}s`, "--fall-delay": `${f.delay}s`, "--fall-sway": `${f.sway}px`, "--fall-sway-dur": `${f.swayDur}s`, "--fall-opacity": f.opacity, "--fall-color": f.color}}
                        >
                            <i><PetalSvg color={f.color} variant={f.variant} uid={`petal-grad-${f.id}`} /></i>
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
