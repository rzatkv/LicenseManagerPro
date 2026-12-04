import React, {useEffect, useMemo, useState} from "react";
import {useSeasonWeather} from "../utils/useSeasonWeather";
import {useAnimationSettings} from "../animationSettings";
import {getDayPart, parseTodOverride, parseWindOverride, TEHRAN_DEFAULT} from "../utils/weather";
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
 * v3.0.27 (this file + AppBackdrop.css + SeasonAccent.css +
 * CalendarPopover.js + Layout.js):
 *   (a) LEAVES like the 🍂 emoji — the v3.0.26 pointed blades are
 *       now 5-lobed maple-like leaves with palmate veins (see
 *       LEAF_BLADES / LEAF_VEINS); the autumn accent mark is the
 *       same lobed leaf.
 *   (b) DAY/NIGHT CYCLE — the scene follows the real sunrise/sunset
 *       for the location's latitude (utils/weather.js getDayPart):
 *       night = moon + stars + dark navy sky in BOTH themes, day =
 *       sun + blue sky, dawn/dusk = LOW sun + warm sky. The moon/sun
 *       sit in the TOP BAND (DOM, just below the topbar; near the
 *       top on the login page) — the first attempt put them in the
 *       scene SVG strip, but on the dashboard those spots sit behind
 *       the widgets and on the login page behind the form (probe
 *       2026-12-02: the "moon pixel" was the widget). The top band
 *       is the one sky region no widget covers. The low sun sits
 *       at the SAME top as the moon (v3.0.28 — the old +46px put it
 *       behind the dashboard summary row) at dawn/dusk.
 *   (c) SWAY VISIBLE — the v3.0.26 sway ran (getAnimations proves
 *       it) but the dashboard widgets cover all but slivers of the
 *       strip, so ±5px read as nothing in an enlarged crop. Sway is
 *       now a single rotation about the trunk base (v3.0.32, user
 *       2026-12-03 16:36: the old three-animation bend detached the
 *       canopy and slid the base ±16px — see AppBackdrop.css).
 *   (d) REALISM — foreground branches fork OUT of the canopy into
 *       the sky (the v3.0.26 branches hid inside the blobs), bark
 *       seams on the trunks, flatter canopy highlight, stronger
 *       edge displacement, more mountain slope texture.
 *       Realism round 2 (user 2026-12-03 «همه چی رو طوری بساز که
 *       واقعی باشه» + «شکل درخت ها حتی ماه و خورشید» + «ابر ها هم
 *       همینطور»): canopy lobes are now irregular blobPath
 *       silhouettes (seeded jitter, clipped texture) instead of
 *       ellipse stacks; sway is ONE rotation of the whole tree
 *       about its base (v3.0.32 — the v3.0.27 bend with separate
 *       trunk/canopy periods detached the canopy); mountains are taller
 *       with a haze veil and rock gullies; clouds are four-puff
 *       cumulus; the moon has four real craters (.moon-crater).
 *   (e) LIVING BUTTON ACCENTS — the settled marks on buttons are
 *       alive now (user 2026-12-03): every ~6–10s a random button's
 *       mark slides off (accent-leaving) and a new one lands on a
 *       fresh random slot (accent-landing); see SeasonAccent.css.
 *   (f) The header calendar popover's add/edit event form is now a
 *       centred Modal (CalendarPopover.js) — it was inline inside
 *       the popover panel (live check).
 *   (g) The sidebar brand logo falls back to the default logo if
 *       the theme's logo fails to decode (Layout.js).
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
 *
 * v3.0.29 (user 2026-12-03 + live check 09:02, all 4 phases × both
 * themes, live rain): the v3.0.28 scene failed on realism vs his
 * reference image (autumn maple scene, ~/workspace/seasonal-scene-
 * reference/ — StockCake CC0): blob canopies on straight trunks,
 * flat tan mountains, NO clouds in any phase, NO puddle, day sun
 * missing in rain, low sun high at the top centre, button-leaf cycle
 * static, NO falling leaves at all in rain, and the colourful aurora
 * animation GONE (removed v3.0.25). This round: leaf-cluster
 * canopies (a mosaic of individual lobed maple leaves in
 * red/orange/yellow, like the reference — canopyLeaves()), more
 * forking fore branches, rock-facet mountains, clouds in EVERY
 * condition, a reflective puddle with floating leaves + glints, day
 * sun shown DIMMED in rain, the low sun rendered ABOVE the content
 * genuinely LOW on the horizon (.backdrop-sun-low-ontop), leaves /
 * petals falling alongside precipitation (the !precip gate was the
 * reason NO leaves fell in rain), the cycle covering the
 * quick-access <a className="action-btn"> links, and the aurora
 * blobs RESTORED inside the backdrop (behind .layout, so the
 * v3.0.25 paint-over bug cannot recur).
 *
 * v3.0.30 (user 2026-12-03 + live check 10:43, all 4 phases × both
 * themes, live rain): the parent's own check of the deployed v3.0.29
 * demo contradicted the fix agent on 6 items. Fixes here + in
 * AppBackdrop.css, SeasonAccent.css, Login.css (hero, child agent):
 *   (a) SWAY — the diagnosis agent proved the 7s ease-in-out sway
 *       runs at full amplitude on the deployed demo (~90px between
 *       forced extremes) but the parent's crops 8s/25s apart were
 *       pixel-identical: the cloud browser advances LITTLE animation
 *       time between captures, and ease-in-out DWELLS at the
 *       extremes, so a 1–2s burst moves the tree <2px. Now LINEAR,
 *       constant-speed, incommensurate (5.7s whole-tree, 4.3s trunk,
 *       5.1s canopy; 0%/50%/100% keyframes) — ~11px per second of
 *       animation time at EVERY phase. Viewed 3x crops at 0s/8s/25s
 *       show unmistakably different poses.
 *   (b) BUTTON LEAF — the v3.0.29 veins (1.5/1.1 units) were ~0.9px
 *       at 20px render, sub-pixel. Redrew the autumn accent leaf
 *       (deep sinuses, midrib 2.0 / side veins 1.5 / stem 2.6 in
 *       dark brown #5C2E0E, blade outline #7A4A21) and thickened the
 *       LeafSvg veins (1.7/1.3); tier-2 marks 22px. Viewed at 5x:
 *       lobed orange blade, dark veins + stem all visible.
 *   (c) AURORA — the 44vw blurred blobs had no internal structure,
 *       so translating them was invisible. Rewrote as 4 long diagonal
 *       RIBBONS (120vw, gradient spine, wavy edge, blur 22px, 36vw
 *       swing over 18–30s). Viewed full shots 6s apart: ribbons in
 *       clearly different positions.
 *   (d) REALISM — trees: tapered S-curved trunks, 5 fore branches
 *       with 2-level forks, 13 leaf clusters per lobe (0.3–0.58).
 *       Mountains: irregular silhouettes (far 25 points, mid
 *       multi-peak, near asymmetric), bigger facets, wider filter
 *       regions, plus a dark foreground ridge. Still stylised, not
 *       the reference photo — reported honestly.
 *   (e) EXTRA SUNS — .backdrop-cloud::before/::after used
 *       `background: inherit`, re-rendering the warm dawn/dusk
 *       gradient inside 58px/40px discs. Pseudo-elements removed;
 *       2 top puffs baked into the main cloud background instead.
 *   (f) HERO OVERLAP (Login.css, child agent): simultaneous
 *       crossfade showed two slides at once ~0.6s per rotation.
 *       Sequential fade now (out 0–0.3s, in 0.3–0.6s).
 *
 * v3.0.32 (user 2026-12-03 + live check, all 4 phases × both
 * themes, desktop + portrait): the parent's v3.0.31 check left
 * aurora + realism PARTIAL. Fixes here + in AppBackdrop.css and
 * Login.css:
 *   (a) AURORA — ribbons replaced by CURTAINS: tall vertical drapes
 *       with a wavy hem (animated clip-path polygon), vertical fold
 *       striations whose background-position flows sideways, and a
 *       slow drift + skew + opacity breath — position, internal
 *       structure and silhouette all change between screenshots.
 *   (b) TRUNKS — tapered (34 -> 5) with a real S-curve and a root
 *       flare, five bark seams + cracks + a knot, thicker branches
 *       and a low limb per shape.
 *   (c) CANOPIES — the wash/shade/hi blur layers weakened so the
 *       leaf mosaic dominates; 20 bigger leaves per lobe; lobed
 *       EDGE leaves poke past the silhouette (edgeLeaves), so the
 *       canopy edge itself is leafy.
 *   (d) MOUNTAINS — facets harder (light 1.8 / shadow 0.3, 0.9
 *       opacity), two extra facet pairs, dark ridge-crest strokes
 *       on the mid + near ranges, far range hazier (0.35), a second
 *       haze veil between mid and near.
 *   (e) CLOUDS — border-radius: 999px GONE (it clipped the puffs
 *       into a flat pill); taller (78px) with a high central dome
 *       and eight puffs; gentle vertical bob in the drift.
 *   (f) LOW SUN — pulled in/up (right 110px, bottom 130px; phones
 *       right 56px, bottom 180px) so the whole disc clears the
 *       viewport edge with margin.
 *   (g) HERO (Login.css) — night + light theme: the dark-navy hero
 *       text gets a soft white halo (html[data-daypart="night"],
 *       set here next to data-season), so it lifts off the dark
 *       night sky without changing the text.
 *   (h) USERS — the view-user card formats created_at with
 *       formatDateTime (UserManagement.js), like every other date.
 *
 * v3.0.33 (user 2026-12-03 + live check, desktop + portrait): the
 * parent's v3.0.32 check FAILED the aurora (four viewed pairs: the
 * bands sat in identical positions at 12s AND 30s) and the clouds
 * (still flat pills). Fixes here + in AppBackdrop.css:
 *   (a) AURORA — DIAGNOSIS first: the v3.0.32 curtains DID animate
 *       (currentTime advanced in real time, bounding boxes moved
 *       40–115px, pixel scans confirm edges moved) but the motion
 *       was invisible to the eye — the texture was vertically
 *       uniform, the translate a symmetric ±6–8vw triangle wave
 *       (12s samples landed at near-mirror phases), and the bands
 *       overlap into one wash. The "44–71% of pixels differ" claim
 *       measured pinstripe phase + clouds + leaves, not band
 *       movement. Rewrite for the EYE: ±18vw sweep (41/53/67/79s,
 *       incommensurate with 12s and 30s) + a second billow animation
 *       (hem rises/falls ~25% of the height, opacity breathes
 *       0.22<->0.85, DIAGONAL rays flow 260px, hue drifts
 *       green<->blue) + classic aurora green/teal/blue/violet in
 *       every season. NIGHT ONLY now (isNight gate) — day, sunrise
 *       and sunset show no aurora. (v3.0.34 CORRECTION: the parent's
 *       v3.0.33 live check showed the desktop 12s pair still static
 *       — 10–21vw of translation is invisible when 18–28vw bands
 *       tile the sky with no dark gaps. v3.0.34: periods 19/25/31/
 *       37s, amplitude ±24vw (±22vw blob 4), bands narrowed to
 *       16/14/18/13vw with real dark gaps. Billow/colours/gate
 *       untouched; see AppBackdrop.css.)
 *   (b) CLOUDS — tiered cumulus, not a flat row: 230×132 box, a
 *       dome (72×42 at 36%) whose peak sits INSIDE the box, high
 *       satellites and mid puffs that all fade to transparent
 *       BEFORE the box edges, and a shaded grey-blue underside
 *       whose fade starts at 45% of its radius so the bottom edge
 *       is soft. The first v3.0.33 attempt still read as a frosted
 *       rectangle in the local probe because it painted a full-box
 *       linear-gradient slab over everything, clipped the dome flat
 *       at the top edge (76×64 at 16%) and kept the underside solid
 *       to the bottom edge — all three are gone now. Same geometry
 *       in storm/rain/dawn/dusk/dark variants.
 *   (c) TRUNKS — the S-curve is DOUBLED (~11 units ≈ 18px at login
 *       scale); the v3.0.32 S was ~5px at render, which is why the
 *       desktop check still read straight cylinders. Bark seams
 *       re-fit to the new curve.
 *   (d) MOUNTAINS — far-range peak heights now vary a lot (y98–156)
 *       instead of every peak sitting at y112–152.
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

// Irregular blob outline (v3.0.27 realism, user 2026-12-03: shapes
// must be REAL — a tree canopy is NOT a stack of perfect ellipses).
// N points around an ellipse, radius jittered ±30% and angles
// jittered, joined with smooth quadratic curves through the
// midpoints — a natural leaf-mass silhouette with bays and lobes,
// never a balloon outline. Seeded (mulberry32), so every tree keeps
// its own silhouette across renders. The roughen turbulence filter
// adds a second, finer level of edge breakup on top.
function blobPath(cx, cy, rx, ry, seed, points = 20) {
    const rand = mulberry32(seed);
    const pts = [];
    for (let i = 0; i < points; i++) {
        const ang = (i / points) * Math.PI * 2 + (rand() - 0.5) * 0.24;
        const jr = 1 + (rand() - 0.5) * 0.6;
        pts.push([cx + Math.cos(ang) * rx * jr, cy + Math.sin(ang) * ry * jr]);
    }
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const m0 = mid(pts[points - 1], pts[0]);
    let d = `M${m0[0].toFixed(1)} ${m0[1].toFixed(1)}`;
    for (let i = 0; i < points; i++) {
        const m = mid(pts[i], pts[(i + 1) % points]);
        d += ` Q${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)} ${m[0].toFixed(1)} ${m[1].toFixed(1)}`;
    }
    return d + " Z";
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

// Natural trees (v3.0.25 scene, reworked v3.0.26 for realism,
// reworked AGAIN v3.0.27 for SHAPE — user 2026-12-03 «شکل درخت ها
// حتی ماه و خورشید»: a canopy is NOT a stack of ellipses, however
// irregular their sizes. Each canopy is now 3–4 IRREGULAR LOBES —
// blobPath silhouettes (seeded radius/angle jitter, smooth curves),
// overlapping into ONE asymmetric mass with bays between the lobes,
// and the texture (shade/hi/speckle/snow/fruit/blossom) is CLIPPED
// to the lobes' union so nothing pokes past the outline. Colours
// are muted and natural — the v3.0.25 autumn orange was
// oversaturated and the radial highlight (shade 1.45) read as gloss;
// the gradient highlight is now 1.10 and the hi blobs are 0.45
// opacity. Trunks flare at the base and fork into branches that
// reach up INTO the canopy, with fine twigs. Three silhouettes
// ("broad", "tall", "round"), mirrored/scaled differently per tree,
// so no two trees in the strip look alike. Seasonal treatment comes
// from the foliage palette + extras (snow caps in winter, fruit in
// summer, blossom dots in spring, multi-tone canopy in autumn).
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
        // v3.0.32: the trunk is TAPERED (34 wide at the base, ~5 at
        // the tip) with a real S-curve (centreline 0 -> +5 -> -2 ->
        // -7.5) and a root flare at the base — the v3.0.31 trunk was
        // still a near-rectangle with a 2-unit wobble, which is why
        // the live check still read it as a pole. v3.0.33: the S is
        // DOUBLED (centreline swings ~11 units ≈ 18px at login
        // scale) — the v3.0.32 S was ~7 units, ~5px at render, so
        // the desktop live check still read the trunk as a straight
        // cylinder; a bend has to be ~15px+ to read at this scale.
        trunk: "M-17 210 Q-14 195 -3 178 Q-8 162 -14 148 Q-13 134 -9 122 Q-6 118 -2 121 Q4 136 10 150 Q15 166 18 180 Q19 195 18 210 Q9 217 0 216 Q-9 217 -17 210 Z",
        branches: ["M0 150 Q-16 128 -26 104", "M0 140 Q14 118 24 98", "M-1 128 Q-6 108 -4 88", "M0 162 Q-26 142 -36 118", "M0 160 Q22 140 32 116", "M-2 118 Q-14 100 -12 78", "M-2 178 Q-20 166 -30 148"],
        twigs: ["M-26 104 Q-32 94 -34 84", "M24 98 Q30 88 32 78", "M-4 88 Q-6 78 -2 70", "M-14 118 Q-22 112 -28 104", "M-36 118 Q-42 108 -44 98", "M32 116 Q38 106 40 96", "M-12 78 Q-16 68 -14 58", "M12 96 Q18 86 16 74", "M-30 148 Q-36 138 -38 128"],
        wash: [[-4, 102, 52, 37], [18, 82, 30, 23]],
        // Canopy lobes (v3.0.27 realism): [cx, cy, rx, ry, seed] —
        // each lobe is an irregular blobPath silhouette; the lobes
        // overlap into ONE asymmetric canopy with bays between them,
        // never a neat ellipse cluster. All lobes share the base-tone
        // gradient; depth comes from shade/hi/speckle, clipped to
        // the lobes' union (see Tree).
        canopyBlobs: [[0, 100, 52, 46, 11], [-38, 122, 30, 24, 12], [40, 116, 28, 24, 13], [6, 58, 22, 18, 14]],
        shade: [[-14, 128, 20, 12], [16, 130, 18, 11]],
        hi: [[-22, 82, 15, 9], [14, 66, 11, 7]],
        speckle: [[-30, 90, 7, 5, 0], [10, 80, 6, 5, 3], [30, 110, 7, 5, 0], [-10, 120, 6, 4, 3], [0, 60, 6, 5, 0], [-45, 130, 6, 4, 3], [45, 125, 7, 5, 0], [20, 145, 6, 4, 3]],
        snow: [[-18, 72, 24, 8], [14, 66, 20, 7], [0, 52, 18, 7], [-38, 112, 18, 6], [36, 110, 18, 6]],
        fruit: [[-18, 118, 5], [20, 126, 5], [4, 146, 5], [-38, 150, 4], [38, 152, 4], [-6, 96, 4]],
        blossom: [[-20, 112, 5], [22, 122, 5], [2, 140, 5], [-36, 146, 4], [36, 148, 4], [-4, 92, 4]],
        // Foreground branches (v3.0.27, shortened + forked v3.0.28):
        // the inner branches are hidden INSIDE the canopy blobs, so
        // the tree read as a balloon on a stick. These are drawn AFTER
        // the canopy: they start inside the foliage and fork out past
        // the silhouette into the sky, with twigs — the branches the
        // eye expects on a real tree. v3.0.28: the v3.0.27 fore
        // branches were LONG thin sticks poking far out at odd angles
        // (they read as antennas, not branches) — now they are short
        // stubs that fork at the tip, so they read as a branch tip.
        fore: ["M-12 100 Q-24 86 -32 76", "M10 92 Q20 80 28 70", "M-2 118 Q-10 100 -6 82", "M-20 118 Q-32 104 -40 88", "M16 112 Q28 98 34 82"],
        foreTwigs: ["M-32 76 Q-38 70 -42 64", "M-32 76 Q-34 68 -32 60", "M28 70 Q34 64 38 58", "M28 70 Q30 62 28 54", "M-6 82 Q-12 74 -14 66", "M-6 82 Q-2 74 0 66", "M-40 88 Q-46 80 -48 72", "M-40 88 Q-42 80 -40 72", "M34 82 Q40 74 42 66", "M34 82 Q36 74 34 66"],
    },
    tall: {
        trunk: "M-11 210 Q-9 195 -1 178 Q-5 162 -9 148 Q-8 134 -6 122 Q-4 117 -1 120 Q3 136 6 150 Q9 166 11 180 Q12 195 11 210 Q6 216 0 215 Q-6 216 -11 210 Z",
        branches: ["M0 152 Q-10 130 -16 106", "M0 144 Q10 122 16 102", "M-1 132 Q-4 112 -2 94", "M0 164 Q-14 146 -20 128", "M0 158 Q14 138 20 118", "M-2 108 Q-10 92 -8 74", "M-2 180 Q-16 168 -24 152"],
        twigs: ["M-16 106 Q-22 96 -24 86", "M16 102 Q22 92 24 82", "M-2 94 Q-4 84 0 76", "M-10 122 Q-16 116 -20 108", "M-20 128 Q-26 118 -28 108", "M20 118 Q26 108 28 98", "M-8 74 Q-12 64 -10 54", "M8 88 Q12 78 10 68", "M-24 152 Q-30 142 -32 132"],
        wash: [[-2, 98, 29, 56], [6, 70, 18, 27]],
        canopyBlobs: [[0, 95, 26, 56, 21], [-16, 120, 16, 26, 22], [16, 112, 16, 26, 23], [0, 48, 16, 20, 24]],
        shade: [[-8, 125, 14, 12], [10, 128, 12, 10]],
        hi: [[-8, 60, 10, 14], [8, 88, 9, 12]],
        speckle: [[-12, 70, 5, 4, 0], [10, 60, 5, 4, 3], [-8, 100, 5, 4, 3], [12, 120, 5, 4, 0], [0, 140, 6, 4, 3], [-16, 130, 5, 4, 0], [14, 90, 5, 4, 3], [0, 45, 5, 4, 0]],
        snow: [[-8, 48, 14, 6], [8, 72, 14, 6], [0, 30, 12, 6], [-16, 112, 12, 5], [16, 110, 12, 5]],
        fruit: [[-10, 110, 4], [12, 118, 4], [0, 140, 4], [-16, 130, 4], [16, 132, 4], [0, 80, 4]],
        blossom: [[-10, 105, 4], [12, 112, 4], [0, 135, 4], [-14, 125, 4], [14, 128, 4], [0, 75, 4]],
        fore: ["M-8 96 Q-16 82 -20 72", "M8 88 Q16 76 20 66", "M0 110 Q-6 94 -4 78", "M-14 112 Q-24 98 -28 84", "M12 104 Q22 90 26 76"],
        foreTwigs: ["M-20 72 Q-25 66 -28 60", "M-20 72 Q-22 64 -20 56", "M20 66 Q25 60 28 54", "M20 66 Q22 58 20 50", "M-4 78 Q-9 70 -11 62", "M-4 78 Q0 70 2 62", "M-28 84 Q-33 77 -35 70", "M-28 84 Q-30 76 -28 68", "M26 76 Q31 69 33 62", "M26 76 Q28 68 26 60"],
    },
    round: {
        trunk: "M-13 210 Q-11 196 -2 180 Q-6 164 -11 150 Q-10 134 -7 126 Q-5 121 -2 124 Q4 142 8 158 Q11 176 12 190 Q13 202 13 210 Q7 216 0 215 Q-7 216 -13 210 Z",
        branches: ["M0 155 Q-16 132 -24 108", "M0 148 Q14 126 22 104", "M-1 134 Q-5 112 -3 94", "M0 166 Q-24 146 -32 124", "M0 162 Q22 142 30 120", "M-2 120 Q-12 102 -10 82", "M-2 178 Q-18 166 -28 150"],
        twigs: ["M-24 108 Q-30 98 -32 88", "M22 104 Q28 94 30 84", "M-3 94 Q-5 84 -1 76", "M-12 124 Q-18 118 -24 110", "M-32 124 Q-38 114 -40 104", "M30 120 Q36 110 38 100", "M-10 82 Q-14 72 -12 62", "M10 98 Q14 88 12 78", "M-28 150 Q-34 140 -36 130"],
        wash: [[-2, 106, 42, 39], [14, 84, 25, 21]],
        canopyBlobs: [[0, 105, 44, 42, 31], [-30, 122, 24, 20, 32], [30, 120, 24, 20, 33], [0, 66, 20, 18, 34]],
        shade: [[-10, 130, 18, 11], [14, 132, 16, 10]],
        hi: [[-16, 84, 14, 9], [12, 68, 11, 8]],
        speckle: [[-25, 90, 6, 5, 0], [15, 75, 6, 5, 3], [-5, 115, 6, 4, 3], [25, 120, 6, 5, 0], [-35, 125, 6, 4, 3], [35, 105, 6, 4, 0], [0, 65, 6, 5, 3], [10, 140, 6, 4, 0]],
        snow: [[-14, 74, 20, 7], [12, 70, 18, 7], [0, 56, 16, 6], [-28, 116, 15, 6], [28, 116, 15, 6]],
        fruit: [[-16, 120, 5], [18, 124, 5], [0, 142, 5], [-28, 132, 4], [28, 134, 4], [-4, 96, 4]],
        blossom: [[-16, 114, 5], [18, 118, 5], [0, 136, 5], [-26, 128, 4], [26, 130, 4], [-4, 90, 4]],
        fore: ["M-10 104 Q-20 90 -26 80", "M12 96 Q22 84 28 74", "M2 116 Q-4 100 0 84", "M-18 116 Q-30 102 -36 86", "M18 110 Q28 96 32 80"],
        foreTwigs: ["M-26 80 Q-31 74 -34 68", "M-26 80 Q-28 72 -26 64", "M28 74 Q33 68 36 62", "M28 74 Q30 66 28 58", "M0 84 Q-5 76 -7 68", "M0 84 Q4 76 6 68", "M-36 86 Q-41 79 -43 72", "M-36 86 Q-38 78 -36 70", "M32 80 Q37 73 39 66", "M32 80 Q34 72 32 64"],
    },
};

// Leaf-cluster canopy (v3.0.29, user reference image): in the
// reference the canopy is NOT a smooth wash — it is a mosaic of
// individual lobed maple leaves in red/orange/yellow, with sky gaps
// between leaf clusters. canopyLeaves() samples seeded points
// inside each canopy blob's ellipse and returns [x, y, rotation,
// scale, toneIndex] for tiny lobed-leaf paths (LEAF_BLADES[0]) in
// the season's leaf tones. The leaves are rendered inside the
// Tree's clipped group, so none poke past the silhouette. Seeded
// (mulberry32), so every tree keeps the same leaves across renders.
const CANOPY_LEAF_TONES = {
    winter: ["#27573F", "#2F6A4C", "#3F8261"],
    spring: ["#C97E9E", "#DDA0B8", "#EFB9CB"],
    summer: ["#2E7A44", "#3C9953", "#55AC67"],
    autumn: ["#8E1F16", "#B83A26", "#C0392B", "#D08A3E", "#BC6A28", "#DFAF5E", "#E8912D", "#F2B705"],
};
function canopyLeaves(shape, season) {
    const def = TREE_SHAPES[shape];
    const tones = CANOPY_LEAF_TONES[season];
    const rnd = mulberry32(shape.length * 977 + season.length * 131 + def.canopyBlobs.length * 17 + 20290329);
    const leaves = [];
    for (const [cx, cy, rx, ry] of def.canopyBlobs) {
        // ~20 leaves per lobe (v3.0.32, was 16), BIGGER (0.65–1.1,
        // was 0.45–0.8) — the v3.0.31 mosaic still left a smooth tan
        // wash behind the leaves in the parent's live check, because
        // the wash + shade/hi ellipses (now weakened, see Tree)
        // covered more canopy than the leaves did. Individual lobed
        // leaves must be visible as LEAVES, with veins, at screen
        // scale. Each leaf also carries its blade variant (all three
        // LEAF_BLADES, not just [0]) so no two leaves share a
        // silhouette.
        for (let k = 0; k < 20; k++) {
            const a = rnd() * Math.PI * 2;
            const r = Math.sqrt(rnd()) * 0.86;
            leaves.push([
                cx + Math.cos(a) * rx * r,
                cy + Math.sin(a) * ry * r,
                Math.floor(rnd() * 360),
                0.65 + rnd() * 0.45,
                Math.floor(rnd() * tones.length),
                Math.floor(rnd() * 3),
            ]);
        }
    }
    return leaves;
}

// Edge leaves (v3.0.32): lobed leaves ON the canopy silhouette —
// seeded points just outside each lobe's edge, so the leafy outline
// itself becomes the canopy's edge instead of the smooth blobPath
// curve. They are rendered OUTSIDE the Tree's clip group (see
// below), so they poke past the outline. Veinless: at the edge the
// lobed outline is what reads, and skipping the vein paths keeps
// the extra node count low (6 per lobe, one path each).
function edgeLeaves(shape, season) {
    const def = TREE_SHAPES[shape];
    const tones = CANOPY_LEAF_TONES[season];
    const rnd = mulberry32(shape.length * 541 + season.length * 97 + 20290332);
    const leaves = [];
    for (const [cx, cy, rx, ry] of def.canopyBlobs) {
        for (let k = 0; k < 6; k++) {
            const a = (k / 6) * Math.PI * 2 + rnd() * 0.9;
            const r = 0.96 + rnd() * 0.1;
            leaves.push([
                cx + Math.cos(a) * rx * r,
                cy + Math.sin(a) * ry * r,
                Math.floor(rnd() * 360),
                0.8 + rnd() * 0.35,
                Math.floor(rnd() * tones.length),
                Math.floor(rnd() * 3),
            ]);
        }
    }
    return leaves;
}

function Tree({x, s, shape, flip, variant, swayDelay}) {
    const def = TREE_SHAPES[shape];
    const tones = FOLIAGE[variant];
    const snow = variant === "winter";
    const fruit = variant === "summer";
    const blossom = variant === "spring";
    const clipId = `tree-clip-${shape}-${x}`;
    return (
        // v3.0.28: the whole tree is drawn at 0.76× and shifted down
        // 58 units — the v3.0.27 trees were drawn full-size from y=0,
        // so the canopy tops and the fore branches were sliced off by
        // the strip's top edge (the visible SVG band is y≈72–260 at
        // 1.6× scale); the live check saw only the bottom of the
        // canopy and the trunk, never the tree's shape. Now every
        // canopy top and fore branch sits inside the visible band
        // while the trunk base still lands on the ground.
        <g transform={`translate(${x} 58) scale(${flip ? -s * 0.76 : s * 0.76} ${s * 0.76})`}>
        {/* Clip: the canopy texture (shade/hi/speckle/snow/fruit/
            blossom) is clipped to the lobes' union, so no texture
            blob pokes past the silhouette — the outline stays the
            blob paths' irregular edge, never a stray ellipse. */}
        <clipPath id={clipId}>
            {def.canopyBlobs.map(([cx, cy, rx, ry, seed], i) => (
                <path key={i} d={blobPath(cx, cy, rx, ry, seed)} />
            ))}
        </clipPath>
        {/* SWAY (v3.0.32, user 2026-12-03 16:36): ONE animation on
            .scene-tree only — the whole tree rotates ±--sway-deg
            about its base. The v3.0.27–v3.0.31 bend (separate
            trunk/canopy groups on different periods) is GONE: it
            sheared the canopy off the trunk top and slid the base
            ±16px, which is exactly what the user reported. The trunk
            and canopy groups below are plain structure now; they
            share the tree's single transform and cannot detach. */}
        <g className="scene-tree" style={{animationDelay: `${swayDelay}s`}}>
            <g>
            {/* Bark: cylindrical gradient, not a flat brown slab; the
                trunk edge is displaced so it is not a perfect stick,
                and the branches are thin and dark so they read as
                wood inside the canopy, not drawn lines. */}
            <path d={def.trunk} fill="url(#bark)" filter="url(#roughen-soft)" />
            {/* Bark texture (v3.0.27): two thin darker seams running
                up the trunk so it reads as wood, not a flat brown
                stick. v3.0.32: FIVE seams following the S-curve, three
                short horizontal bark cracks and a knot — the v3.0.31
                trunk was still a smooth gradient column, which is
                half of why it read as a pole. */}
            <path d="M-6 206 Q-8 184 -10 158" fill="none" stroke="#2E1B0C" strokeWidth="1.1" strokeLinecap="round" opacity="0.45" />
            <path d="M3.5 206 Q4.5 184 2.5 160" fill="none" stroke="#2E1B0C" strokeWidth="1" strokeLinecap="round" opacity="0.4" />
            <path d="M-8 204 Q-7 184 -6 162" fill="none" stroke="#2E1B0C" strokeWidth="1" strokeLinecap="round" opacity="0.4" />
            <path d="M8 204 Q9 186 7 164" fill="none" stroke="#2E1B0C" strokeWidth="1" strokeLinecap="round" opacity="0.4" />
            <path d="M-6 184 Q-2 186 3 184" fill="none" stroke="#2E1B0C" strokeWidth="0.9" strokeLinecap="round" opacity="0.35" />
            <path d="M-4 196 Q1 198 7 196" fill="none" stroke="#2E1B0C" strokeWidth="0.9" strokeLinecap="round" opacity="0.35" />
            <path d="M-6 170 Q-1 172 4 170" fill="none" stroke="#2E1B0C" strokeWidth="0.9" strokeLinecap="round" opacity="0.3" />
            <ellipse cx="-1" cy="176" rx="2.4" ry="3" fill="#241408" opacity="0.55" />
            {/* v3.0.28: a third seam + a sunlit edge stripe on the
                trunk's left side, so the trunk reads as a round
                wooden column, not a flat brown stick. */}
            <path d="M0 208 Q-1 186 0 162" fill="none" stroke="#2E1B0C" strokeWidth="1" strokeLinecap="round" opacity="0.35" />
            <path d="M-6.5 206 Q-7 186 -5.5 158" fill="none" stroke="#B98A5E" strokeWidth="2.2" strokeLinecap="round" opacity="0.55" />
            {/* Branches (v3.0.28): thicker and warmer brown — the
                v3.0.27 twigs were 1.4px near-black and read as thin
                black sticks at odd angles; real branches are brown
                and taper, not black hairs. */}
            {def.branches.map((d, i) => (
                <path key={i} d={d} fill="none" stroke="#4A2E18" strokeWidth={i === 0 ? 4 : 3.5} strokeLinecap="round" />
            ))}
            {def.twigs.map((d, i) => (
                <path key={i} d={d} fill="none" stroke="#4A2E18" strokeWidth="2.2" strokeLinecap="round" />
            ))}
            </g>
            <g>
            {/* Canopy wash (v3.0.26 realism round 2): two large,
                heavily blurred masses in the base tone UNDER the
                detail blobs, so the canopy silhouette reads as ONE
                soft foliage mass instead of a cluster of separate
                bubbles — the blobs on top then read as leaf texture
                inside the mass, not as balloons. v3.0.31: opacity
                0.8 -> 0.5 — the heavy wash drowned the leaf mosaic
                and the canopy read as one smooth blob in the live
                check; the leaves must show through. */}
            {def.wash.map(([cx, cy, rx, ry], i) => (
                <ellipse key={i} cx={cx} cy={cy} rx={rx} ry={ry} fill={tones[1]} opacity="0.28" filter="url(#canopy-wash)" />
            ))}
            {/* Canopy: irregular blob-path lobes (v3.0.27 realism —
                see blobPath). v3.0.28: the lobes now ALTERNATE between
                two mid tones instead of all sharing one gradient —
                the v3.0.27 canopy read as one smooth brown blob
                because every lobe was the same flat colour; the
                shade/hi/speckle layers below are bigger and stronger
                now too, so the canopy has internal leaf texture and
                a genuinely irregular silhouette. The lobes are
                displaced by the turbulence filter, so no edge keeps
                a perfect-curve outline. */}
            <g clipPath={`url(#${clipId})`}>
                <g filter="url(#roughen)">
                    {def.canopyBlobs.map(([cx, cy, rx, ry, seed], i) => (
                        <path key={i} d={blobPath(cx, cy, rx, ry, seed)} fill={`url(#canopy-${1 + (i % 2)})`} />
                    ))}
                </g>
                {def.shade.map(([cx, cy, rx, ry], i) => (
                    <ellipse key={i} cx={cx} cy={cy} rx={rx * 1.4} ry={ry * 1.4} fill={tones[0]} opacity="0.3" filter="url(#soft-blur)" />
                ))}
                {def.hi.map(([cx, cy, rx, ry], i) => (
                    <ellipse key={i} cx={cx} cy={cy} rx={rx * 1.3} ry={ry * 1.3} fill={tones[3]} opacity="0.35" filter="url(#soft-blur)" />
                ))}
                {/* Leaf speckle: small dark/light leaf masses scattered
                    over the canopy so no area keeps a smooth, bare
                    surface — the foliage reads as leaves. */}
                {def.speckle.map(([cx, cy, rx, ry, tone], i) => (
                    <ellipse key={i} cx={cx} cy={cy} rx={rx * 1.5} ry={ry * 1.5} fill={tones[tone]} opacity="0.55" />
                ))}
                {/* Leaf-cluster canopy (v3.0.29, user reference image):
                    the canopy is a mosaic of individual lobed maple
                    leaves in red/orange/yellow (autumn), not a smooth
                    wash — tiny lobed-leaf paths scattered across the
                    lobes, clipped to the silhouette. v3.0.31: each
                    leaf now carries its blade variant AND palmate
                    veins (midrib + side veins in a darker shade of
                    its own tone) — the v3.0.30 leaves were veinless
                    7px blobs that melted into the wash, so the canopy
                    still read as a round blob in the live check. */}
                {canopyLeaves(shape, variant).map(([lx, ly, rot, sc, tone, blade], i) => (
                    <g key={`leaf-${i}`} transform={`translate(${lx} ${ly}) rotate(${rot}) scale(${sc})`}>
                        <path d={LEAF_BLADES[blade]} transform="translate(-12 -16)" fill={CANOPY_LEAF_TONES[variant][tone]} opacity="0.95" />
                        <g transform="translate(-12 -16)" fill="none" stroke={shade(CANOPY_LEAF_TONES[variant][tone], 0.5)} strokeLinecap="round" opacity="0.8">
                            {LEAF_VEINS[blade].map((d, j) => (
                                <path key={j} d={d} strokeWidth={j === 0 ? 1.6 : 1.2} />
                            ))}
                        </g>
                    </g>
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
            {/* Edge leaves (v3.0.32, see edgeLeaves): lobed leaves ON
                the canopy silhouette, drawn OUTSIDE the clip so they
                poke past the outline — the edge itself becomes leafy
                instead of a smooth blob curve. They sit inside the
                tree's single sway group (so they move with the whole
                tree) but outside the clip, under the fore branches. */}
            {edgeLeaves(shape, variant).map(([lx, ly, rot, sc, tone, blade], i) => (
                <g key={`edge-${i}`} transform={`translate(${lx} ${ly}) rotate(${rot}) scale(${sc})`}>
                    <path d={LEAF_BLADES[blade]} transform="translate(-12 -16)" fill={CANOPY_LEAF_TONES[variant][tone]} opacity="0.95" />
                </g>
            ))}
            {/* Foreground branches (v3.0.27, see TREE_SHAPES.fore):
                drawn OVER the canopy so real branches fork out of the
                foliage into the sky — the v3.0.26 tree hid every
                branch inside the blobs and read as a balloon. v3.0.28:
                thicker (3px / 1.8px) and warm brown, not thin black
                sticks. v3.0.29: darker still (#3A2412 — in the
                reference the branches are near-black against the
                leaves) and a third forking branch per shape.
                v3.0.31: back to warm brown (#4A2E18) — the near-black
                fore branches read as thick black Y-forks in the
                parent's live check, the single most cartoonish
                element; real limbs are dark BROWN wood, and the
                reference's near-black look comes from backlighting,
                not from black paint. */}
            {def.fore.map((d, i) => (
                <path key={i} d={d} fill="none" stroke="#4A2E18" strokeWidth="2.6" strokeLinecap="round" />
            ))}
            {def.foreTwigs.map((d, i) => (
                <path key={i} d={d} fill="none" stroke="#4A2E18" strokeWidth="1.4" strokeLinecap="round" />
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

// LOBED falling leaves (v3.0.27, user: leaves must look like the
// 🍂 emoji — a FALLEN AUTUMN LEAF, not a pointed oval). Each blade
// is a 5-lobed maple-like leaf: a top lobe, two upper-side lobes and
// two lower lobes with deep notches (sinuses) between them, a
// slightly wavy outline and a short curved stem — recognisably the
// 🍂 shape at a glance. Three variants (different lobe widths and
// notch depths) so no two leaves share a silhouette. Veins are
// PALMATE, one set per variant, radiating from the midrib out to
// each lobe tip, like a real maple leaf. The blade has a radial
// gradient (sunlit centre, deeper edge) so it has depth instead of
// a flat fill. Petals are unchanged (soft teardrop + crease).
// viewBox 24x32 (leaf) / 20x26 (petal), portrait.
const LEAF_BLADES = [
    "M12 1 L15 6.5 L20.5 8 L17 12 L19 21 L15.5 21.5 L13.5 25 L12 26.5 L10.5 25 L8.5 21.5 L5 21 L7 12 L3.5 8 L9 6.5 Z",
    "M12 0.5 L14.5 6 L19.5 7.5 L16.5 11.5 L18 20 L15 21 L13 24.5 L12 26.5 L11 24.5 L9 21 L6 20 L7.5 11.5 L4.5 7.5 L9.5 6 Z",
    "M12 2 L15.5 7 L21.5 9 L18 12.5 L20 21.5 L16 22 L13.5 25 L12 26.5 L10.5 25 L8 22 L4 21.5 L6 12.5 L2.5 9 L8.5 7 Z",
];
const LEAF_VEINS = [
    ["M12 4 L12 26", "M12 8 L20 8 M12 8 L4 8", "M12 14 L18.5 20.5 M12 14 L5.5 20.5"],
    ["M12 3.5 L12 26", "M12 7.5 L19 7.5 M12 7.5 L5 7.5", "M12 13.5 L17.5 19.5 M12 13.5 L6.5 19.5"],
    ["M12 5 L12 26", "M12 9 L21 9 M12 9 L3 9", "M12 15 L19.5 21 M12 15 L4.5 21"],
];
const PETAL_BLADES = [
    "M10 1 C14 4 17 9 16 15 C15 21 12.5 24 10 25 C7.5 24 5 21 4 15 C3 9 6 4 10 1 Z",
    "M10 1 C13 3 16 8 15.5 14 C15 20 12.5 24 10 25 C7 24 4.5 20 4.5 14 C4.5 8 7 3 10 1 Z",
];

function LeafSvg({color, variant, uid}) {
    const light = shade(color, 1.3);
    const dark = shade(color, 0.6);
    const vein = shade(color, 0.5);
    const veins = LEAF_VEINS[variant % LEAF_VEINS.length];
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
            {veins.map((d, i) => (
                <path key={i} d={d} fill="none" stroke={vein} strokeWidth={i === 0 ? 1.7 : 1.3} strokeLinecap="round" opacity="0.85" />
            ))}
            <path d="M12 26.5 C12 28.5 12.5 30.5 13.5 32" fill="none" stroke={vein} strokeWidth="1.7" strokeLinecap="round" />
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

function SeasonScene({season, isNight}) {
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
        // v3.0.31: autumn ranges pulled APART — the old far/mid/near
        // were all the same warm tan, so the three ranges merged into
        // one flat tan triangle row in the live check. Far is now
        // pale + hazy (atmospheric perspective), near is dark + cool.
        autumn: {far: "#D8B98C", mid: "#A67C46", near: "#7C5A30"},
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
                    — softly lit top, deep underside. v3.0.27: the
                    highlight is muted further (1.10, was 1.22) so the
                    canopy reads as matte foliage — the v3.0.26 gloss
                    still read as balloons in the live check. */}
                {tones.map((tone, i) => (
                    <radialGradient key={i} id={`canopy-${i}`} cx="35%" cy="28%" r="78%">
                        <stop offset="0%" stopColor={shade(tone, 1.1)} />
                        <stop offset="55%" stopColor={tone} />
                        <stop offset="100%" stopColor={shade(tone, 0.62)} />
                    </radialGradient>
                ))}
                <linearGradient id="bark" x1="0" y1="0" x2="1" y2="0">
                    {/* v3.0.31: warmer + lighter mid-tone — the old
                        near-black edges made every trunk read as a
                        dark pole in the live check; real bark is warm
                        brown with a sunlit side. */}
                    <stop offset="0%" stopColor="#4A2E1B" />
                    <stop offset="45%" stopColor="#8A5F38" />
                    <stop offset="100%" stopColor="#3E2716" />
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
                {/* Puddle (v3.0.29, user reference image): a still
                    foreground pool at the very bottom of the scene
                    mirroring the sky — pale sky reflection by day,
                    dark navy at night — deepening toward the bottom
                    edge. */}
                <linearGradient id="puddle-grad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={isNight ? "#2A3550" : "#C9DCE9"} />
                    <stop offset="100%" stopColor={isNight ? "#0A1024" : "#8A7A5C"} />
                </linearGradient>
                <radialGradient id="snow-shade" cx="35%" cy="30%" r="80%">
                    <stop offset="0%" stopColor="#FFFFFF" />
                    <stop offset="70%" stopColor="#F2F6FB" />
                    <stop offset="100%" stopColor="#D5DEEA" />
                </radialGradient>
                {/* Organic edges: turbulence displacement breaks the
                    perfect zigzag / ellipse outlines into natural,
                    uneven ones (seeded, so the scene is stable across
                    renders). Soft blurs melt shade caps and shadows.
                    v3.0.27: displacement raised (30 / 20, was 24 /
                    14) — the v3.0.26 mountains still read as flat
                    solid triangles in the live check. */}
                <filter id="roughen" x="-20%" y="-20%" width="140%" height="140%">
                    <feTurbulence type="fractalNoise" baseFrequency="0.012 0.02" numOctaves="2" seed="7" result="n" />
                    <feDisplacementMap in="SourceGraphic" in2="n" scale="30" />
                </filter>
                <filter id="roughen-soft" x="-20%" y="-20%" width="140%" height="140%">
                    <feTurbulence type="fractalNoise" baseFrequency="0.008 0.014" numOctaves="2" seed="11" result="n" />
                    <feDisplacementMap in="SourceGraphic" in2="n" scale="20" />
                </filter>
                {/* Mountain displacement (v3.0.27 realism round 2):
                    broader, stronger turbulence than roughen-soft, so
                    the near range's straight ridge edges wobble into
                    uneven rock — the v3.0.27 login screenshot still
                    read the near peaks as clean brown triangles. */}
                <filter id="roughen-mtn" x="-20%" y="-20%" width="140%" height="140%">
                    <feTurbulence type="fractalNoise" baseFrequency="0.006 0.01" numOctaves="3" seed="23" result="n" />
                    <feDisplacementMap in="SourceGraphic" in2="n" scale="36" />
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
            <g filter="url(#roughen-soft)" opacity="0.35">
                {/* Far range (v3.0.28): genuinely JAGGED — straight
                    segments between sharp asymmetric peaks and
                    notches, not smooth Q-curves. The v3.0.27 ridges
                    were smooth curves + a displacement filter, and
                    at screen scale they still read as flat layered
                    triangles; a jagged base path is what reads as
                    rock. Peaks up to y~84 so the mountains read as
                    MOUNTAINS behind the trees. v3.0.33: peak heights
                    now VARY a lot (y98–156) — the v3.0.32 far range
                    kept every peak at y112–152, so it still read as
                    a row of similar triangles; tall summits and deep
                    saddles break the triangle rhythm. */}
                <path d="M0 170 L45 128 L80 156 L120 108 L160 148 L200 102 L240 142 L280 118 L320 150 L360 100 L400 138 L440 122 L480 152 L520 98 L560 140 L600 124 L640 154 L680 106 L720 144 L760 120 L800 152 L840 104 L880 142 L920 126 L960 150 L1000 110 L1040 144 L1080 120 L1120 148 L1160 112 L1200 138 L1200 260 L0 260 Z" fill={mountains.far} />
            </g>
            {/* Haze veil (v3.0.27): a soft pale band between the far
                and mid ranges — atmospheric perspective, so the far
                range melts into the sky instead of ending in a hard
                edge. */}
            <rect x="0" y="118" width="1200" height="42" fill="#FFFFFF" opacity="0.13" filter="url(#soft-blur)" />
            <g filter="url(#roughen-soft)">
                {/* Mid range (v3.0.28): jagged straight segments like
                    the far range — sharp summits at (225,84),
                    (410,82) and (905,96), deep notches between them,
                    so the skyline is a broken rock ridge, never a
                    smooth wave. Winter snow caps sit on those three
                    summits. */}
                <path d="M0 195 L35 172 L70 146 L105 122 L130 142 L165 108 L195 128 L225 84 L255 118 L280 146 L315 124 L350 100 L375 122 L410 82 L440 112 L465 140 L500 162 L530 136 L565 108 L600 128 L630 150 L665 124 L700 102 L730 128 L760 152 L795 126 L830 100 L860 130 L890 152 L905 96 L935 122 L965 148 L1000 122 L1030 98 L1060 124 L1090 146 L1120 128 L1150 148 L1180 134 L1200 146 L1200 260 L0 260 Z" fill={mountains.mid} />
                {/* Mid-range facets (v3.0.30): flat sunlit/shadow faces
                    on the three summits — the mid range was one flat
                    gradient fill with no faces at all. v3.0.31:
                    stronger (0.7–0.75 opacity, harder light/shadow
                    steps) — the v3.0.30 faces washed out in the day
                    screenshot and the range still read as flat tan. */}
                <g>
                    <polygon points="225,84 260,128 295,152 250,150 235,120" fill={shade(mountains.mid, 1.7)} opacity="0.85" />
                    <polygon points="225,84 190,104 150,148 200,150 215,118" fill={shade(mountains.mid, 0.32)} opacity="0.85" />
                    <polygon points="410,82 445,118 480,146 430,148 420,116" fill={shade(mountains.mid, 1.7)} opacity="0.85" />
                    <polygon points="905,96 940,128 980,150 930,150 915,124" fill={shade(mountains.mid, 1.7)} opacity="0.85" />
                </g>
                {/* Ridge crest (v3.0.32): a dark jagged line along the
                    mid range's top edge — a rocky crest, not a smooth
                    triangle edge. Follows the same peaks as the range
                    path above. */}
                <polyline points="0,195 35,172 70,146 105,122 130,142 165,108 195,128 225,84 255,118 280,146 315,124 350,100 375,122 410,82 440,112 465,140 500,162 530,136 565,108 600,128 630,150 665,124 700,102 730,128 760,152 795,126 830,100 860,130 890,152 905,96 935,122 965,148 1000,122 1030,98 1060,124 1090,146 1120,128 1150,148 1180,134 1200,146" fill="none" stroke={shade(mountains.mid, 0.5)} strokeWidth="1.8" strokeLinejoin="round" opacity="0.4" />
                {season === "winter" && (
                    <g filter="url(#soft-blur)">
                        <path d="M207 104 L225 84 L243 104 L235 97 L225 107 L215 97 Z" fill="url(#snow-shade)" opacity="0.95" />
                        <path d="M392 102 L410 82 L428 102 L420 95 L410 105 L400 95 Z" fill="url(#snow-shade)" opacity="0.95" />
                        <path d="M887 116 L905 96 L923 116 L915 109 L905 119 L895 109 Z" fill="url(#snow-shade)" opacity="0.95" />
                    </g>
                )}
            </g>
            {/* Second haze veil (v3.0.32): a soft pale band between
                the mid and near ranges, like the far/mid veil above —
                the three ranges need a veil between EACH pair or the
                mid and near merge into one flat triangle row. */}
            <rect x="0" y="150" width="1200" height="30" fill="#FFFFFF" opacity="0.1" filter="url(#soft-blur)" />
            <g filter="url(#roughen-mtn)">
                {/* Near range (v3.0.28): jagged straight segments —
                    one tall sharp summit at (258,96), a second at
                    (884,106), low saddles and notches between them,
                    never a symmetric triangle or a smooth wave. The
                    slope patches are BIGGER and the gullies THICKER
                    now (v3.0.27's thin streaks and small patches were
                    invisible at screen scale, so the range read as
                    one flat tan fill); the patches and gullies are
                    what give the rock its faces and depth. */}
                <path d="M0 205 L40 178 L80 150 L110 168 L140 142 L170 160 L200 132 L230 108 L258 96 L275 116 L295 140 L315 162 L335 178 L370 190 L405 198 L440 176 L470 152 L500 132 L512 130 L535 154 L560 178 L590 186 L620 168 L655 146 L682 140 L710 160 L740 180 L770 190 L800 192 L825 168 L850 142 L862 120 L884 106 L900 124 L920 146 L940 166 L960 180 L990 168 L1020 146 L1050 132 L1062 134 L1090 156 L1120 172 L1150 180 L1180 170 L1200 154 L1200 260 L0 260 Z" fill={mountains.near} />
                <g filter="url(#soft-blur)">
                    <ellipse cx="310" cy="195" rx="62" ry="22" fill={shade(mountains.near, 0.7)} opacity="0.4" />
                    <ellipse cx="660" cy="205" rx="76" ry="24" fill={shade(mountains.near, 0.7)} opacity="0.4" />
                    <ellipse cx="960" cy="192" rx="64" ry="20" fill={shade(mountains.near, 0.7)} opacity="0.4" />
                    <ellipse cx="450" cy="178" rx="52" ry="16" fill={shade(mountains.near, 1.25)} opacity="0.3" />
                    <ellipse cx="800" cy="172" rx="44" ry="15" fill={shade(mountains.near, 1.25)} opacity="0.3" />
                    {/* v3.0.27: more slope texture — a shadowed gully,
                        a sunlit face and a dark shoulder — so the near
                        range is not one flat fill. */}
                    <ellipse cx="180" cy="200" rx="44" ry="16" fill={shade(mountains.near, 0.68)} opacity="0.4" />
                    <ellipse cx="560" cy="160" rx="38" ry="14" fill={shade(mountains.near, 1.3)} opacity="0.3" />
                    <ellipse cx="1090" cy="185" rx="50" ry="18" fill={shade(mountains.near, 0.72)} opacity="0.4" />
                    <ellipse cx="120" cy="190" rx="40" ry="14" fill={shade(mountains.near, 0.68)} opacity="0.38" />
                    <ellipse cx="1000" cy="170" rx="46" ry="15" fill={shade(mountains.near, 1.3)} opacity="0.28" />
                </g>
                {/* Rock facets (v3.0.30, user reference): LARGE flat
                    polygons — sunlit faces on one side of each
                    summit, shadowed faces on the other — so the near
                    range reads as faceted rock, not a flat tan fill.
                    v3.0.29's faces were blurred at 0.28–0.4 opacity
                    and washed out in the day screenshot; these are
                    bigger, sharper (no extra blur) and stronger
                    (0.6–0.7 opacity, harder light/shadow steps), so
                    the faces read at screen scale. v3.0.31: stronger
                    still (0.8 opacity, light 1.55 / shadow 0.45) —
                    the v3.0.30 faces still washed out and the range
                    read as flat tan triangles in the live check. */}
                <g>
                    <polygon points="258,96 292,132 312,160 330,176 272,180 250,128" fill={shade(mountains.near, 1.8)} opacity="0.9" />
                    <polygon points="258,96 238,112 200,156 210,180 252,176 252,128" fill={shade(mountains.near, 0.3)} opacity="0.9" />
                    <polygon points="884,106 928,148 946,168 972,182 906,186 883,136" fill={shade(mountains.near, 1.8)} opacity="0.9" />
                    <polygon points="884,106 862,120 838,148 830,178 872,172 883,136" fill={shade(mountains.near, 0.3)} opacity="0.9" />
                    <polygon points="512,130 540,158 582,184 600,196 540,196 512,160" fill={shade(mountains.near, 1.8)} opacity="0.9" />
                    <polygon points="512,130 466,166 420,196 480,196 512,160" fill={shade(mountains.near, 0.3)} opacity="0.9" />
                    <polygon points="682,140 720,162 758,188 720,192 682,168" fill={shade(mountains.near, 1.7)} opacity="0.85" />
                    <polygon points="140,142 168,168 190,186 150,188 138,164" fill={shade(mountains.near, 1.8)} opacity="0.85" />
                    <polygon points="140,142 118,160 96,182 132,186 140,164" fill={shade(mountains.near, 0.3)} opacity="0.85" />
                    <polygon points="1020,146 1048,170 1070,186 1032,188 1018,166" fill={shade(mountains.near, 1.8)} opacity="0.85" />
                    <polygon points="1020,146 998,164 976,182 1010,186 1018,166" fill={shade(mountains.near, 0.3)} opacity="0.85" />
                </g>
                {/* Ridge crest (v3.0.32): a dark jagged line along the
                    near range's top edge — a rocky crest, not a smooth
                    triangle edge. Follows the same peaks as the range
                    path above. */}
                <polyline points="0,205 40,178 80,150 110,168 140,142 170,160 200,132 230,108 258,96 275,116 295,140 315,162 335,178 370,190 405,198 440,176 470,152 500,132 512,130 535,154 560,178 590,186 620,168 655,146 682,140 710,160 740,180 770,190 800,192 825,168 850,142 862,120 884,106 900,124 920,146 940,166 960,180 990,168 1020,146 1050,132 1062,134 1090,156 1120,172 1150,180 1180,170 1200,154" fill="none" stroke={shade(mountains.near, 0.5)} strokeWidth="2" strokeLinejoin="round" opacity="0.45" />
                {/* Gullies (v3.0.28 realism): THICK dark streaks
                    running down from the summits — rock gullies and
                    shadowed crevices — so the slopes read as rock,
                    not a flat painted triangle. v3.0.27's 2–3px
                    streaks were invisible at screen scale. v3.0.29:
                    wider still and stronger (0.5–0.55 opacity,
                    5.5–7px), and blurred only lightly, so they read
                    as soft shadowed crevices, not drawn lines. */}
                <g fill="none" stroke={shade(mountains.near, 0.62)} strokeLinecap="round" filter="url(#soft-blur)">
                    <path d="M258 96 L252 128 L256 158 L250 186 L254 205" strokeWidth="7" opacity="0.65" />
                    <path d="M512 130 L508 156 L512 182 L508 200" strokeWidth="6" opacity="0.6" />
                    <path d="M884 106 L879 136 L883 164 L878 186" strokeWidth="7" opacity="0.65" />
                    <path d="M682 140 L678 162 L682 180" strokeWidth="5.5" opacity="0.6" />
                    <path d="M96 142 L92 166 L96 186" strokeWidth="5.5" opacity="0.6" />
                </g>
                {/* Foreground ridge (v3.0.30): a darker, lower, jagged
                    ridge overlapping the near range's foot — a second
                    receding layer, so the mountains read as layered
                    ridges instead of one flat triangle row. */}
                <path d="M0 196 L60 172 L120 186 L180 168 L240 182 L300 166 L360 180 L420 168 L480 182 L540 168 L600 180 L660 166 L720 180 L780 168 L840 182 L900 168 L960 180 L1020 166 L1080 180 L1140 170 L1200 182 L1200 260 L0 260 Z" fill={shade(mountains.near, 0.58)} opacity="0.85" />
                {season === "winter" && (
                    <g filter="url(#soft-blur)">
                        <path d="M240 116 L258 96 L276 116 L268 109 L258 119 L248 109 Z" fill="url(#snow-shade)" opacity="0.9" />
                        <path d="M866 126 L884 106 L902 126 L894 119 L884 129 L874 119 Z" fill="url(#snow-shade)" opacity="0.9" />
                    </g>
                )}
            </g>
            {/* Stars in the strip's sky band (v3.0.27): the DOM
                full-viewport stars cover the top band; these put
                stars in the scene strip too (visible on the login
                page sides and on short pages). The moon/sun/low-sun
                are NOT in the strip: the first attempt put them at
                SVG (555, 34) and (540/720, 128), but on the dashboard
                those spots sit behind the widgets and on the login
                page behind the form — invisible in both themes
                (probe 2026-12-02). They live in the top band instead
                (DOM .backdrop-moon/.backdrop-sun/.backdrop-sun-low
                below), the one sky region no widget covers. */}
            {isNight && (
                <g className="scene-stars">
                    {[[120, 20, 1.6, 0.9], [220, 52, 1.3, 0.6], [330, 18, 1.8, 0.85], [430, 70, 1.4, 0.6], [660, 22, 1.5, 0.9], [760, 60, 1.3, 0.55], [860, 26, 1.7, 0.8], [960, 55, 1.4, 0.6], [1060, 20, 1.6, 0.85], [150, 82, 1.2, 0.5], [980, 86, 1.3, 0.55], [60, 44, 1.5, 0.7]].map(([cx, cy, r, o], i) => (
                        <circle key={i} cx={cx} cy={cy} r={r} fill="#FFFFFF" opacity={o} />
                    ))}
                </g>
            )}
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
            {/* Puddle (v3.0.29, user reference image): a still
                foreground pool at the very bottom of the scene
                mirroring the sky and the tree silhouettes, with
                floating leaves in autumn, petals in spring, and
                bright sun glints on the water — the reference's
                puddle mirrors the whole maple scene. It sits on the
                front ground (after it in paint order) at the strip's
                bottom edge, where the dashboard's widget gaps show
                it. */}
            <g className="scene-puddle">
                <ellipse cx="600" cy="256" rx="620" ry="12" fill="url(#puddle-grad)" opacity="0.9" />
                {/* Mirrored tree silhouettes: dark blurred vertical
                    streaks under the biggest trees, flipped like a
                    reflection, with soft warm canopy-colour blobs. */}
                <g filter="url(#soft-blur)" opacity="0.5">
                    <rect x="296" y="244" width="8" height="12" fill="#2E1B0C" />
                    <rect x="636" y="244" width="9" height="12" fill="#2E1B0C" />
                    <rect x="996" y="244" width="8" height="12" fill="#2E1B0C" />
                    <ellipse cx="300" cy="254" rx="16" ry="5" fill="#2E1B0C" />
                    <ellipse cx="640" cy="254" rx="18" ry="5" fill="#2E1B0C" />
                    <ellipse cx="1000" cy="254" rx="16" ry="5" fill="#2E1B0C" />
                </g>
                <g filter="url(#soft-blur)" opacity="0.45">
                    <ellipse cx="300" cy="255" rx="34" ry="4.5" fill={tones[1]} />
                    <ellipse cx="640" cy="255" rx="40" ry="4.5" fill={tones[2]} />
                    <ellipse cx="1000" cy="255" rx="34" ry="4.5" fill={tones[1]} />
                </g>
                {/* Floating leaves (autumn) / petals (spring) on the water. */}
                {season === "autumn" && [[180, 253, 24, 0], [420, 255, -18, 1], [760, 253, 40, 2], [1080, 254, -30, 0]].map(([x, y, rot, tone], i) => (
                    <g key={i} transform={`translate(${x} ${y}) rotate(${rot})`}>
                        <path d={LEAF_BLADES[0]} transform="translate(-12 -16) scale(0.3)" fill={LEAF_COLORS[tone % LEAF_COLORS.length]} opacity="0.9" />
                    </g>
                ))}
                {season === "spring" && [[200, 253], [500, 255], [820, 253], [1060, 254]].map(([x, y], i) => (
                    <ellipse key={i} cx={x} cy={y} rx="4" ry="2.4" fill={PETAL_COLORS[i % PETAL_COLORS.length]} opacity="0.9" />
                ))}
                {/* Sun glints on the water. */}
                <circle cx="520" cy="254" r="2.4" fill="#FFFFFF" opacity="0.85" />
                <circle cx="880" cy="255" r="1.8" fill="#FFFFFF" opacity="0.7" />
                <circle cx="140" cy="255" r="1.6" fill="#FFFFFF" opacity="0.6" />
            </g>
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
    const location = weather.location || TEHRAN_DEFAULT;
    // The scene follows the clock (v3.0.27): re-render once a minute
    // so the day-part flips when the hour turns, without restarting
    // any CSS animation (React reconciles the same DOM nodes).
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const t = setInterval(() => setNow(new Date()), 60000);
        return () => clearInterval(t);
    }, []);
    // Top-band offset for the moon/sun (v3.0.27): they sit just below
    // the sticky topbar on inner pages (its height + 10px), and near
    // the top of the viewport on the login page, which has no topbar
    // (10px). Re-measured on navigation (hashchange) and resize, so
    // the bodies follow the page instead of floating over a title.
    // DEFERRED measurement (v3.0.27 realism round 2): measuring
    // synchronously in the hashchange handler reads the OLD page —
    // React has not yet committed the new route's Layout, so on the
    // login → dashboard navigation the topbar is not in the DOM yet
    // and celestialTop sticks at 10, putting the moon/sun BEHIND
    // the 64px topbar (probe 2026-12-03: moonRect y=10, topbarH=64;
    // moon centre pixel was the dark topbar, [35,40,66]). The
    // double-rAF lets React commit first; the MutationObserver is
    // belt and braces for the topbar appearing when Layout mounts.
    const [celestialTop, setCelestialTop] = useState(76);
    useEffect(() => {
        const measure = () => {
            const bar = document.querySelector(".layout-topbar");
            setCelestialTop((bar ? Math.round(bar.getBoundingClientRect().height) : 0) + 10);
        };
        const measureSoon = () => requestAnimationFrame(() => requestAnimationFrame(measure));
        measure();
        window.addEventListener("hashchange", measureSoon);
        window.addEventListener("resize", measure);
        const obs = new MutationObserver(measureSoon);
        obs.observe(document.body, {childList: true, subtree: true});
        return () => {
            window.removeEventListener("hashchange", measureSoon);
            window.removeEventListener("resize", measure);
            obs.disconnect();
        };
    }, []);
    // Day-part from the real sunrise/sunset for the location's
    // latitude (utils/weather.js getDayPart — NOAA solar math, with
    // hour-range fallback and polar day/night). Night shows the moon,
    // day shows the sun, and the sun sits LOW with a warm sky for
    // ~30–45 min around sunrise/sunset. Applies in every season.
    // Hidden live-check override (?tod=night|day|sunrise|sunset in
    // the query BEFORE the hash — AutoDS placement): forces the
    // day-part so all four phases can be checked at any hour.
    // Absent or invalid → the real clock rules, exactly as before.
    const todOverride = useMemo(() => parseTodOverride(window.location.search), []);
    const dayPart = todOverride || getDayPart(location.latitude, location.longitude, now);
    const isNight = dayPart === "night";
    const isDawn = dayPart === "sunrise";
    const isDusk = dayPart === "sunset";
    // Wind (v3.0.32, user 2026-12-03 16:36): the sway amplitude
    // follows the LIVE wind speed (Open-Meteo wind_speed_10m via
    // useSeasonWeather). ?wind=<km/h> is the hidden live-check
    // override, like ?tod= — absent or invalid → the live wind.
    // Nullish coalescing (not ||) so an explicit ?wind=0 stays 0.
    const windOverride = useMemo(() => parseWindOverride(window.location.search), []);
    const windSpeed = windOverride ?? (Number(weather.windSpeedKmh) || 0);
    // Sway amplitude from wind: 0.8deg calm (canopy top ~±3px,
    // barely perceptible) + 0.03deg per km/h, capped at 2.6deg
    // (60 km/h, canopy top ~±9px — a real bend, never thrashing).
    // Rain alone adds NOTHING — only wind moves the trees, so a
    // windless rainy day stays gentle. Passed to the trees as the
    // --sway-deg custom property on the root div (inherited into
    // the SVG); data-wind-kmh exposes the live value for probes.
    const swayDeg = (0.8 + Math.min(Math.max(windSpeed, 0), 60) * 0.03).toFixed(2);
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

    // Phone lightening (v3.0.36, JS half — the CSS agent owns the
    // other half): particle counts are capped on phones (matchMedia
    // at memo time, before the particle memos below). The CSS hides
    // every 2nd snow/rain/leaf/petal node, the 3rd/4th cloud and
    // all wind streaks, so the JS caps are set so the VISIBLE counts
    // match the brief: 12 snow / 12 rain / 8 leaves / 6 petals /
    // 2 clouds / 0 wind streaks. Desktop counts are unchanged.
    // prefers-reduced-motion is untouched (the CSS kill-switch
    // still applies).
    const isPhone = useMemo(() => typeof window !== "undefined" && window.matchMedia && window.matchMedia("(max-width: 768px)").matches, []);

    // Visibility is a requirement, not a garnish (the sibling AutoDS
    // build's live check measured its snow at 9/16480 sky pixels
    // changing in 5s — a faint dusting). Snow is 48 flakes, 5–12px,
    // opacity 0.7–1.0; rain is 36 streaks, 16–30px, opacity 0.5–0.9:
    // clearly felt in both themes, still transform/opacity only.
    const snowflakes = useMemo(() => {
        const rnd = mulberry32(20251202);
        return Array.from({length: isPhone ? 24 : 48}, (_, i) => ({
            id: i,
            x: rnd() * 100,
            size: 5 + rnd() * 7,
            dur: 9 + rnd() * 7,
            delay: -rnd() * 16,
            sway: 10 + rnd() * 26,
            swayDur: 2.4 + rnd() * 2.4,
            opacity: 0.7 + rnd() * 0.3,
        }));
    }, [isPhone]);

    const raindrops = useMemo(() => {
        const rnd = mulberry32(20251203);
        return Array.from({length: isPhone ? 24 : 36}, (_, i) => ({
            id: i,
            x: rnd() * 100,
            dur: 0.7 + rnd() * 0.5,
            delay: -rnd() * 1.2,
            len: 16 + rnd() * 14,
            opacity: 0.5 + rnd() * 0.4,
        }));
    }, [isPhone]);

    // Seasonal falling motion (in addition to the weather particles):
    // leaves drift down in autumn, petals in spring — gentle, decorative,
    // transform/opacity only, tumbling slowly as they fall. v3.0.26:
    // fall is 6–9s (was 10–16s) so the motion is visible within 5s,
    // and the tumble is quicker too. v3.0.29: 20 leaves (was 14),
    // 12–18px (was 10–16px) — the user reported NO leaves fall at
    // all in LMP while AutoDS's leaves DO fall, and the live check
    // could not see them either; more + bigger leaves make the
    // shower unmistakable.
    const fallingLeaves = useMemo(() => {
        const rnd = mulberry32(20251206);
        return Array.from({length: isPhone ? 16 : 20}, (_, i) => ({
            id: i,
            x: rnd() * 100,
            size: 12 + rnd() * 6,
            dur: 6 + rnd() * 3,
            delay: -rnd() * 9,
            sway: 14 + rnd() * 30,
            swayDur: 1.6 + rnd() * 1.2,
            color: LEAF_COLORS[i % LEAF_COLORS.length],
            variant: i % LEAF_BLADES.length,
            opacity: 0.8 + rnd() * 0.2,
        }));
    }, [isPhone]);

    const fallingPetals = useMemo(() => {
        const rnd = mulberry32(20251207);
        return Array.from({length: isPhone ? 12 : 16}, (_, i) => ({
            id: i,
            x: rnd() * 100,
            size: 10 + rnd() * 5,
            dur: 6 + rnd() * 3,
            delay: -rnd() * 9,
            sway: 12 + rnd() * 26,
            swayDur: 1.6 + rnd() * 1.2,
            color: PETAL_COLORS[i % PETAL_COLORS.length],
            variant: i % PETAL_BLADES.length,
            opacity: 0.8 + rnd() * 0.2,
        }));
    }, [isPhone]);

    const clouds = useMemo(() => {
        const rnd = mulberry32(20251204);
        return Array.from({length: isPhone ? 2 : 4}, (_, i) => ({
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
    }, [isPhone]);

    const windStreaks = useMemo(() => {
        const rnd = mulberry32(20251205);
        return Array.from({length: isPhone ? 0 : 6}, (_, i) => ({
            id: i,
            top: 8 + rnd() * 55,
            dur: 1.1 + rnd() * 0.9,
            delay: -rnd() * 2,
            len: 60 + rnd() * 90,
            opacity: 0.18 + rnd() * 0.2,
        }));
    }, [isPhone]);

    // Animation parts (v3.0.36, animation-settings round): one
    // boolean per part from the AnimationSettingsProvider (server
    // preference wins, then localStorage `lmp.animation.parts`,
    // then all on). Every show* gate below is ANDed with its flag;
    // outside the provider the hook degrades to the stored value.
    const {animationParts: parts} = useAnimationSettings();

    const showSnow = condition === "snow";
    const showRain = condition === "rain" || condition === "storm";
    // Clouds in EVERY condition (v3.0.29): the v3.0.28 live check
    // found NO clouds visible in any phase — a flat gradient sky.
    // A real sky has clouds even on a sunny day; rain without clouds
    // reads as a flat gradient. Sunny = bright puffs, rain =
    // grey-blue (.backdrop-clouds-rain), storm = dark slate.
    const showClouds = true;
    // Precipitation, for the moon-dim + sun-dim rules below — ANDed
    // with the parts, so a part turned off stops dimming too (no
    // dimming for precipitation nobody can see).
    const precip = (showSnow && parts.snow) || (showRain && parts.rain);
    // Sun and moon (v3.0.27 — the v3.0.26 fixed 19:00–06:00 night is
    // replaced by the computed day-part): the sun shines at DAY and
    // sits LOW at dawn/dusk for EVERY condition except storm — the
    // v3.0.28 gate (sunny && day) hid the day sun entirely whenever
    // it rained, so the live check saw a pale blue day sky and NO
    // sun at all. His spec is unconditional: day = sun. The sun is
    // now DIMMED while precipitation falls (sunDayDim / sunLowDim),
    // like the moon — sunlight through rain, never fully hidden
    // (storm is the only exception, and it only dims the low sun's
    // gate, never the moon's). The moon renders at night for EVERY
    // condition EXCEPT storm, dimmed to ~0.55 while precipitation
    // falls (moonlight through cloud). Stars render with the moon.
    // Condition null (season-only, no weather data) is a clear-ish
    // sky, so the sun/moon show there too. WHERE they render: the
    // moon and the DAY sun are DOM elements in the top band, just
    // below the topbar — the first v3.0.27 attempt put them in the
    // scene SVG strip, but on the dashboard those spots sit behind
    // the widgets and on the login page behind the form (probe
    // 2026-12-02: moon pixel was the widget, not the moon). The top
    // band is the one sky region no widget covers, on every page,
    // in both themes, on phones too. The LOW sun (dawn/dusk) is
    // different: it must sit genuinely LOW on the horizon, so it
    // renders ABOVE the content as a fixed sibling of the backdrop
    // (.backdrop-sun-low-ontop, see below) — the top band is the
    // WRONG place for it (the v3.0.28 live check: disc high at
    // top centre, same spot as the moon, not low on the horizon).
    const showSun =
        (dayPart === "day" || isDawn || isDusk) && condition !== "storm";
    const sunDayDim = dayPart === "day" && precip;
    const sunLowDim = (isDawn || isDusk) && precip;
    const showMoon = isNight && condition !== "storm";
    const sunLow = isDawn ? "rise" : isDusk ? "set" : null;
    const storm = condition === "storm";
    // Falling leaves (autumn) / petals (spring) fall ALONGSIDE
    // precipitation (v3.0.29): the old !precip gate was the reason
    // the user saw NO leaves at all in LMP while AutoDS's leaves DO
    // fall in rain — it is raining live in Tehran, so the layer was
    // mounted but empty. Leaves falling through rain is what he
    // asked for, like AutoDS.
    const showLeaves = season === "autumn";
    const showPetals = season === "spring";

    // The season drives the GLOBAL ambient accents (SeasonAccent.css):
    // it lives on <html> so the ::before rules can see it from anywhere
    // in the tree, and it follows the hook — astronomical boundaries,
    // so Dec 2 renders autumn, not winter.
    useEffect(() => {
        document.documentElement.dataset.season = season;
        return () => { delete document.documentElement.dataset.season; };
    }, [season]);

    // The day-part drives the GLOBAL night halo (Login.css): it lives
    // on <html> next to data-season (v3.0.32) so the login hero can
    // tell night from day without any prop drilling.
    useEffect(() => {
        document.documentElement.dataset.daypart = dayPart;
        return () => { delete document.documentElement.dataset.daypart; };
    }, [dayPart]);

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
    // v3.0.36: gated on parts.accents IN JS (the slot-assignment
    // effect itself — the cleaner host, since the CSS only renders
    // a mark where a slot exists). With accents off, every slot
    // already assigned is stripped, so no settled mark survives
    // the toggle; with them back on, slots are assigned fresh.
    useEffect(() => {
        if (!parts.accents) {
            document.querySelectorAll("[data-accent-slot]").forEach((el) => el.removeAttribute("data-accent-slot"));
            return undefined;
        }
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
    }, [parts.accents]);

    // Living button accents (v3.0.27, user 2026-12-03: the leaves on
    // buttons still don't look random/alive enough — «هنوز روی دکمه
    // ریختن برگ و... تصادفی و واقعی تر نشده»). Every ~3–5s two or
    // three random hosts are picked: the settled mark SLIDES OFF
    // (accent-leaving — slides down + rotates + fades out, see
    // SeasonAccent.css), then a NEW mark lands on a fresh random slot
    // (accent-landing — drops in from above + fades in). The cycle
    // repeats at random intervals across different buttons, so the
    // buttons always look alive — leaves landing, sliding off, new
    // ones landing. v3.0.28: the v3.0.27 cycle ran at 5–10s with 1–2
    // buttons and never touched the sidebar nav (NavLinks are <a>,
    // not <button>) — across a page of many buttons a single mark
    // moving every ~8s is easy to miss entirely in a 15s look, and
    // the sidebar never changed at all. So the cycle now runs every
    // 3–5s, moves 2–3 marks per round, PREFERS hosts actually in
    // the viewport (an off-screen button cycling is motion nobody
    // sees), and covers the sidebar/bottom nav links too. v3.0.29:
    // it also covers the quick-access <a className="action-btn">
    // links — the v3.0.28 selector missed them entirely. Only
    // buttons + nav links + action-btn links cycle (cards/widgets
    // stay put, so the dashboard doesn't churn); the same mechanism
    // covers the other seasons' marks (snow cap, blossom, fruit)
    // since they all ride the same ::before. Reduced-motion users
    // get no cycle.
    // v3.0.36: the whole cycle effect is skipped when
    // parts.accentCycle is off (static marks, if on, stay put).
    useEffect(() => {
        if (!parts.accentCycle) return undefined;
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
        let stopped = false;
        const timers = [];
        const later = (fn, ms) => { const t = setTimeout(fn, ms); timers.push(t); return t; };
        const cycle = () => {
            if (stopped) return;
            // Buttons AND nav links AND quick-access links (sidebar/
            // bottom nav are <a> NavLinks — the v3.0.27 selector only
            // saw <button>, so the sidebar marks never moved at all;
            // v3.0.29: the dashboard's quick-access buttons are <a
            // className="action-btn"> links, NOT <button> — the
            // v3.0.28 selector never covered them, so the quick-access
            // row never cycled at all and the 09:02 live check's
            // 15s/30s pixel comparison found 0 changed pixels).
            const all = Array.from(document.querySelectorAll("button[data-accent-slot]:not(.accent-leaving):not(.accent-landing), a.layout-nav-link[data-accent-slot]:not(.accent-leaving):not(.accent-landing), a.layout-bottomnav-link[data-accent-slot]:not(.accent-leaving):not(.accent-landing), a.action-btn[data-accent-slot]:not(.accent-leaving):not(.accent-landing)"));
            // Prefer hosts actually on screen — the checker's eye,
            // and the user's, is on the visible page.
            const inView = all.filter((el) => {
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && r.bottom > -20 && r.top < window.innerHeight + 20 && r.right > -20 && r.left < window.innerWidth + 20;
            });
            const pool = inView.length ? inView : all;
            if (pool.length) {
                const n = 2 + (Math.random() < 0.4 ? 1 : 0);
                for (let k = 0; k < n; k++) {
                    const el = pool[Math.floor(Math.random() * pool.length)];
                    if (!el || el.classList.contains("accent-leaving")) continue;
                    el.classList.add("accent-leaving");
                    later(() => {
                        el.setAttribute("data-accent-slot", String(Math.floor(Math.random() * 6)));
                        el.classList.remove("accent-leaving");
                        el.classList.add("accent-landing");
                        later(() => el.classList.remove("accent-landing"), 900);
                    }, 1250);
                }
            }
            later(cycle, 3000 + Math.random() * 2000);
        };
        later(cycle, 2500 + Math.random() * 2500);
        return () => { stopped = true; timers.forEach(clearTimeout); };
    }, [parts.accentCycle]);

    return (
        <>
        {/* v3.0.36: sway off renders the trees static — the
            scene-sway keyframes rotate ±var(--sway-deg), so a
            0deg amplitude is a static tree with the animation
            still running at zero amplitude. The transform-origin
            (50% 100%, trunk base) is untouched, and no translate
            is reintroduced — the sway rule stands. */}
        <div
            className={`app-backdrop scene-${season}${condition ? ` weather-${condition}` : " weather-none"}${windy ? " is-windy" : ""}${veryWindy ? " is-very-windy" : ""} daypart-${dayPart}${isNight ? " is-night" : ""}${isDawn ? " is-dawn" : ""}${isDusk ? " is-dusk" : ""}`}
            style={{"--wind-drift": `${windDrift}px`, "--rain-slant": `${rainSlant}deg`, "--sway-deg": parts.sway ? `${swayDeg}deg` : "0deg"}}
            data-tod-override={todOverride || undefined}
            data-wind-kmh={windSpeed}
            aria-hidden="true"
        >
            {/* Sky (v3.0.27): the sky colour follows the TIME OF DAY,
                not the theme — at night it is a dark navy sky in BOTH
                themes, so the moon is clearly visible in light theme
                too (the v3.0.26 light-theme login showed a pale
                daytime sky at 23:00 and the moon vanished in it).
                Dawn is pink-orange, dusk purple-orange, day blue. */}
            <div className={`backdrop-sky sky-${dayPart}`} aria-hidden="true" />
            {/* Aurora curtains (v3.0.33 — NIGHT ONLY: the container
                renders only when isNight. The v3.0.32 build showed
                the orange/red curtains in day, sunrise and sunset
                too, where no aurora belongs — the parent's live
                check called that out. Four tall green/teal/blue
                drapes, sweeping ±18vw with a billowing hem, opacity
                breath and hue drift — see AppBackdrop.css for the
                v3.0.32 diagnosis (the old curtains animated but the
                motion was invisible to the eye) and the v3.0.33
                rewrite. They live INSIDE .app-backdrop (fixed,
                z-index 0) and ABOVE the opaque .backdrop-sky div, so
                they tint the sky — and they can NEVER paint over
                content the way the v3.0.17 blobs did, because
                .layout is now position:relative + z-index:1
                (Layout.css): the whole backdrop sits behind all
                content. */}
            {isNight && parts.aurora && (
            <div className="backdrop-aurora" aria-hidden="true">
                <span className="aurora-blob aurora-blob-1" />
                <span className="aurora-blob aurora-blob-2" />
                <span className="aurora-blob aurora-blob-3" />
                <span className="aurora-blob aurora-blob-4" />
            </div>
            )}
            {showMoon && parts.sunMoon && (
                <div className="backdrop-stars" />
            )}
            {/* Celestial bodies in the top band (v3.0.27 — see the
                showSun/showMoon comment): the moon and the DAY sun
                are DOM elements centred just below the topbar (or
                near the top on the login page, which has no topbar).
                The LOW sun does NOT live here any more (v3.0.29):
                it renders ABOVE the content, genuinely low on the
                horizon, as a fixed sibling of this div (see below).
                One body at a time: moon xor day sun xor low sun. */}
            {showMoon && parts.sunMoon && (
                <div className={`backdrop-moon${precip ? " backdrop-moon-dim" : ""}`} style={{top: celestialTop}} aria-hidden="true">
                    <span className="backdrop-moon-core">
                        {/* Real craters (v3.0.27 realism, user 2026-12-03):
                            separate pits with a lit upper rim and a dark
                            floor — the v3.0.26 moon was only maria
                            blotches in the background gradient and read
                            as a flat disc. Four craters of varied size,
                            placed off-centre like the real Moon. */}
                        <span className="moon-crater" style={{left: "16%", top: "20%", width: 9, height: 9}} />
                        <span className="moon-crater" style={{left: "56%", top: "46%", width: 7, height: 7}} />
                        <span className="moon-crater" style={{left: "36%", top: "62%", width: 6, height: 6}} />
                        <span className="moon-crater" style={{left: "64%", top: "18%", width: 5, height: 5}} />
                    </span>
                </div>
            )}
            {showSun && dayPart === "day" && parts.sunMoon && (
                <div className={`backdrop-sun${sunDayDim ? " backdrop-sun-dim" : ""}`} style={{top: celestialTop}} aria-hidden="true">
                    <span className="backdrop-sun-rays" />
                    <span className="backdrop-sun-core" />
                </div>
            )}
            {showClouds && parts.clouds && (
                <div className={`backdrop-clouds${storm ? " backdrop-clouds-storm" : ""}${showRain && !storm ? " backdrop-clouds-rain" : ""}`}>
                    {clouds.map((c) => (
                        <span
                            key={c.id}
                            className="backdrop-cloud"
                            style={{"--cloud-top": `${c.top}%`, "--cloud-scale": c.scale, "--cloud-dur": `${c.dur}s`, "--cloud-delay": `${c.delay}s`, "--cloud-drift": `${c.drift}px`}}
                        />
                    ))}
                </div>
            )}
            {/* v3.0.36: the whole scene strip (incl. its SVG stars)
                goes with parts.scene; the DOM stars above are gated
                separately by parts.sunMoon. */}
            {parts.scene && <SeasonScene season={season} isNight={isNight} />}
            {showLeaves && parts.leaves && (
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
            {showPetals && parts.petals && (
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
            {showSnow && parts.snow && (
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
            {showRain && parts.rain && (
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
            {veryWindy && parts.wind && (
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
        {/* Low sun ABOVE the content (v3.0.29): dawn/dusk means the
            sun sits LOW on the horizon, and the top band is the
            wrong place for it — the v3.0.28 live check found the
            disc HIGH at top centre, same spot as the moon. This
            element is a FIXED sibling of the backdrop (z-index 2,
            above .layout z-index 1 — the same layer the moon/sun
            use inside the backdrop), in the BOTTOM-RIGHT corner:
            the first v3.0.29 position (left 78%, just below the
            scene strip's top) was low and visible on the login page
            but covered two words of the dashboard's news text at
            scroll-top, so it moved to the corner, which is empty on
            both pages (see AppBackdrop.css). It stays dimmed while
            precipitation falls (sunLowDim) and hidden in storm
            (showSun gate). Modals/toasts (z-900) still paint above
            it. On phones it sits above the bottom nav. */}
        {showSun && sunLow && parts.sunMoon && (
            <div className={`backdrop-sun-low-ontop${sunLowDim ? " backdrop-sun-low-dim" : ""}`} aria-hidden="true">
                <span className="backdrop-sun-low-core" />
            </div>
        )}
        </>
    );
}

export default AppBackdrop;
