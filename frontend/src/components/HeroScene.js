"use client";
// Real-time WebGL hero (three.js): four physically-shaded scenes
// themed to the work — WHMCS modules assembling on a panel, client
// template windows, server racks + network, website devices — with
// identity-shield / SMS / Telegram objects. Replaces the crude
// pre-rendered box videos (Reza, 2026-12-16: «واقعی نیست و زیبا هم
// نیست»). Quality bar = Reza's own 3DLanding (rzatkv.github.io/
// 3DLanding, React Three Fiber + drei): studio Lightformer-style
// environment reflections, fully metallic accents, contact shadow,
// continuous rotation and strong pointer reaction. Here in plain
// three.js: custom emissive-softbox PMREM environment, chrome
// orbit rings, PCF-soft shadows, camera + light mouse parallax.
// Pauses offscreen / reduced-motion; static frame
// still renders. WebGL failure leaves the CSS gradient backdrop.
import React, {useEffect, useRef} from "react";
import * as THREE from "three";
import {RoundedBoxGeometry} from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

const PALETTE = {
    red: 0xdc2626, magenta: 0xec008c, violet: 0x7c3aed, teal: 0x0d9488,
    sky: 0x0284c7, amber: 0xd97706, navy: 0x12294d, ink: 0x0b1f3a,
    white: 0xf8fafc, silver: 0xcbd5e1, darkMetal: 0x1e293b,
};

function mat(color, opts = {}) {
    return new THREE.MeshPhysicalMaterial({
        color, roughness: opts.roughness ?? 0.24, metalness: opts.metalness ?? 0.18,
        clearcoat: opts.clearcoat ?? 0.85, clearcoatRoughness: 0.16,
        envMapIntensity: opts.envMapIntensity ?? 1.15,
        transparent: !!opts.transparent, opacity: opts.opacity ?? 1,
        emissive: opts.emissive ?? 0x000000, emissiveIntensity: opts.emissiveIntensity ?? 1,
        map: opts.map || null,
    });
}
function rbox(w, h, d, r, material) {
    const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 5, Math.min(r, Math.min(w, h, d) / 2.01)), material);
    m.castShadow = true; m.receiveShadow = true;
    return m;
}
function box(w, h, d, material) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    m.castShadow = true; m.receiveShadow = true;
    return m;
}
function ball(r, material) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, 48, 32), material);
    m.castShadow = true;
    return m;
}
function place(obj, x, y, z, rx = 0, ry = 0, rz = 0) {
    obj.position.set(x, y, z); obj.rotation.set(rx, ry, rz);
    return obj;
}

// ---- canvas UI textures: real-looking panel / website screens ----
function uiTexture(variant) {
    const c = document.createElement("canvas");
    c.width = 1024; c.height = 640;
    const x = c.getContext("2d");
    const accents = ["#dc2626", "#ec008c", "#0d9488", "#0284c7"];
    const accent = accents[variant % accents.length];
    x.fillStyle = "#f4f6fb"; x.fillRect(0, 0, 1024, 640);
    // sidebar (right, RTL panel)
    x.fillStyle = "#0b1f3a"; x.fillRect(824, 0, 200, 640);
    x.fillStyle = accent; x.beginPath(); x.arc(924, 62, 26, 0, 7); x.fill();
    x.fillStyle = "#fff"; x.font = "bold 30px sans-serif"; x.textAlign = "center";
    x.fillText("LMP", 924, 73);
    for (let i = 0; i < 7; i++) {
        x.fillStyle = i === variant % 7 ? accent : "rgba(255,255,255,.22)";
        x.beginPath(); x.roundRect(848, 128 + i * 62, 152, 38, 10); x.fill();
    }
    // topbar
    x.fillStyle = "#fff"; x.fillRect(0, 0, 824, 72);
    x.fillStyle = "#e2e8f0"; x.beginPath(); x.roundRect(36, 18, 330, 36, 18); x.fill();
    x.fillStyle = accent; x.beginPath(); x.arc(760, 36, 17, 0, 7); x.fill();
    x.fillStyle = "#cbd5e1"; x.beginPath(); x.arc(706, 36, 13, 0, 7); x.fill();
    // stat cards
    const cols = ["#dc2626", "#ec008c", "#0d9488", "#d97706"];
    for (let i = 0; i < 4; i++) {
        const cx = 36 + i * 192;
        x.fillStyle = "#fff"; x.beginPath(); x.roundRect(cx, 100, 176, 118, 16); x.fill();
        x.fillStyle = cols[i]; x.beginPath(); x.roundRect(cx + 118, 118, 42, 42, 12); x.fill();
        x.fillStyle = "#0b1f3a"; x.font = "bold 34px sans-serif"; x.textAlign = "right";
        x.fillText(String(128 + i * 47 + variant * 13), cx + 152, 196);
        x.fillStyle = "#94a3b8"; x.beginPath(); x.roundRect(cx + 72, 118, 34, 12, 6); x.fill();
    }
    // chart card
    x.fillStyle = "#fff"; x.beginPath(); x.roundRect(36, 244, 500, 252, 16); x.fill();
    x.strokeStyle = "#e2e8f0"; x.lineWidth = 2;
    for (let i = 0; i < 4; i++) { x.beginPath(); x.moveTo(64, 300 + i * 48); x.lineTo(508, 300 + i * 48); x.stroke(); }
    const grad = x.createLinearGradient(0, 280, 0, 470);
    grad.addColorStop(0, accent + "55"); grad.addColorStop(1, accent + "05");
    x.beginPath(); x.moveTo(64, 440);
    const pts = [440, 392, 414, 348, 366, 306, 326, 272];
    pts.forEach((py, i) => x.lineTo(64 + i * 63, py + (variant * 7) % 23));
    x.lineTo(505, 470); x.lineTo(64, 470); x.closePath(); x.fillStyle = grad; x.fill();
    x.beginPath(); pts.forEach((py, i) => i ? x.lineTo(64 + i * 63, py + (variant * 7) % 23) : x.moveTo(64, py));
    x.strokeStyle = accent; x.lineWidth = 6; x.lineJoin = "round"; x.stroke();
    // list card
    x.fillStyle = "#fff"; x.beginPath(); x.roundRect(560, 244, 228, 252, 16); x.fill();
    for (let i = 0; i < 5; i++) {
        x.fillStyle = cols[(i + variant) % 4];
        x.beginPath(); x.arc(748, 282 + i * 44, 13, 0, 7); x.fill();
        x.fillStyle = "#cbd5e1"; x.beginPath(); x.roundRect(596, 274 + i * 44, 118, 14, 7); x.fill();
    }
    // bottom strip
    x.fillStyle = "#0b1f3a"; x.beginPath(); x.roundRect(36, 522, 752, 82, 16); x.fill();
    x.fillStyle = accent; x.beginPath(); x.roundRect(620, 542, 140, 42, 12); x.fill();
    x.fillStyle = "rgba(255,255,255,.75)";
    x.beginPath(); x.roundRect(70, 544, 300, 16, 8); x.fill();
    x.beginPath(); x.roundRect(70, 572, 210, 13, 6); x.fill();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    return tex;
}

function glyphTexture(draw, bg) {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const x = c.getContext("2d");
    x.fillStyle = bg; x.fillRect(0, 0, 256, 256);
    x.strokeStyle = "#fff"; x.fillStyle = "#fff";
    x.lineWidth = 17; x.lineCap = "round"; x.lineJoin = "round";
    draw(x);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}
const GLYPHS = [
    (x) => { x.beginPath(); x.arc(96, 128, 42, 0, 7); x.stroke(); x.beginPath(); x.moveTo(128, 128); x.lineTo(205, 128); x.moveTo(178, 128); x.lineTo(178, 168); x.moveTo(205, 128); x.lineTo(205, 158); x.stroke(); }, // key
    (x) => { x.beginPath(); x.roundRect(48, 62, 160, 116, 26); x.stroke(); x.beginPath(); x.moveTo(92, 178); x.lineTo(84, 220); x.lineTo(138, 178); x.stroke(); [92, 128, 164].forEach((cx) => { x.beginPath(); x.arc(cx, 120, 10, 0, 7); x.fill(); }); }, // sms
    (x) => { x.beginPath(); x.moveTo(52, 200); x.lineTo(52, 56); x.moveTo(52, 200); x.lineTo(212, 200); x.stroke(); [86, 128, 170].forEach((cx, i) => x.fillRect(cx - 13, 200 - [62, 102, 142][i], 26, [62, 102, 142][i])); }, // chart
    (x) => { x.beginPath(); x.moveTo(128, 42); x.lineTo(198, 70); x.lineTo(198, 132); x.quadraticCurveTo(198, 190, 128, 218); x.quadraticCurveTo(58, 190, 58, 132); x.lineTo(58, 70); x.closePath(); x.stroke(); x.beginPath(); x.moveTo(96, 130); x.lineTo(120, 156); x.lineTo(166, 104); x.stroke(); }, // shield
    (x) => { x.beginPath(); x.moveTo(42, 62); x.lineTo(74, 62); x.lineTo(96, 168); x.lineTo(196, 168); x.lineTo(212, 92); x.lineTo(82, 92); x.stroke(); [104, 184].forEach((cx) => { x.beginPath(); x.arc(cx, 204, 14, 0, 7); x.fill(); }); }, // cart
    (x) => { x.beginPath(); x.arc(128, 128, 40, 0, 7); x.stroke(); for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; x.beginPath(); x.moveTo(128 + Math.cos(a) * 56, 128 + Math.sin(a) * 56); x.lineTo(128 + Math.cos(a) * 84, 128 + Math.sin(a) * 84); x.stroke(); } }, // gear
];

// ---- themed object builders ----
function shield(scale = 1) {
    const s = new THREE.Shape();
    s.moveTo(0, 0.62); s.lineTo(0.5, 0.42); s.lineTo(0.5, -0.05);
    s.quadraticCurveTo(0.5, -0.48, 0, -0.68);
    s.quadraticCurveTo(-0.5, -0.48, -0.5, -0.05);
    s.lineTo(-0.5, 0.42); s.closePath();
    const geo = new THREE.ExtrudeGeometry(s, {depth: 0.22, bevelEnabled: true, bevelThickness: 0.07, bevelSize: 0.06, bevelSegments: 4, curveSegments: 24});
    const g = new THREE.Group();
    const body = new THREE.Mesh(geo, mat(PALETTE.teal, {roughness: 0.22}));
    body.castShadow = true;
    g.add(body);
    const checkMat = mat(PALETTE.white, {roughness: 0.25});
    const a = place(rbox(0.34, 0.11, 0.08, 0.04, checkMat), -0.13, -0.1, 0.34, 0, 0, -0.72);
    const b = place(rbox(0.58, 0.11, 0.08, 0.04, checkMat), 0.13, 0.02, 0.34, 0, 0, 0.62);
    g.add(a, b);
    g.scale.setScalar(scale);
    return g;
}
function telegramPlane(scale = 1) {
    const g = new THREE.Group();
    const blue = mat(0x229ed9, {roughness: 0.2});
    const light = mat(0x7dd3fc, {roughness: 0.25});
    const body = new THREE.Mesh(new THREE.ConeGeometry(0.34, 1.25, 4), blue);
    body.castShadow = true;
    place(body, 0, 0, 0, 0, Math.PI / 4, -Math.PI / 2.25);
    body.scale.set(1, 1, 0.42);
    const wing = place(rbox(0.85, 0.07, 0.5, 0.03, light), -0.28, -0.16, 0, 0.5, 0.25, 0.5);
    const wing2 = place(rbox(0.7, 0.07, 0.42, 0.03, blue), -0.3, 0.05, -0.12, -0.45, -0.2, 0.42);
    g.add(body, wing, wing2);
    g.scale.setScalar(scale);
    return g;
}
function smsBubble(scale = 1) {
    const g = new THREE.Group();
    g.add(rbox(1.05, 0.78, 0.24, 0.2, mat(PALETTE.amber, {roughness: 0.24})));
    const tail = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.42, 24), mat(PALETTE.amber, {roughness: 0.24}));
    tail.castShadow = true;
    g.add(place(tail, -0.3, -0.52, 0, 0, 0, Math.PI));
    [-0.28, 0, 0.28].forEach((dx) => g.add(place(ball(0.085, mat(PALETTE.white)), dx, 0, 0.14)));
    g.scale.setScalar(scale);
    return g;
}
function browserWindow(w, h, variant, frameColor = PALETTE.white) {
    const g = new THREE.Group();
    g.add(rbox(w, h, 0.16, 0.09, mat(frameColor, {roughness: 0.28, metalness: 0.15})));
    const screen = new THREE.Mesh(
        new THREE.PlaneGeometry(w - 0.18, h - 0.52),
        new THREE.MeshPhysicalMaterial({map: uiTexture(variant), roughness: 0.35, clearcoat: 0.7}));
    screen.position.set(0, -0.17, 0.09);
    g.add(screen);
    [PALETTE.red, PALETTE.amber, PALETTE.teal].forEach((col, i) => {
        const dot = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.04, 24), mat(col, {roughness: 0.3}));
        g.add(place(dot, -w / 2 + 0.28 + i * 0.19, h / 2 - 0.19, 0.09, Math.PI / 2));
    });
    const url = rbox(w * 0.52, 0.15, 0.04, 0.07, mat(0xe2e8f0, {roughness: 0.4}));
    g.add(place(url, 0.25, h / 2 - 0.19, 0.09));
    return g;
}
function phone(variant) {
    const g = new THREE.Group();
    g.add(rbox(1.05, 2.15, 0.14, 0.16, mat(PALETTE.darkMetal, {roughness: 0.22, metalness: 0.55})));
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.92, 1.98),
        new THREE.MeshPhysicalMaterial({map: uiTexture(variant), roughness: 0.3, clearcoat: 0.8}));
    screen.position.z = 0.08;
    g.add(screen);
    g.add(place(rbox(0.34, 0.07, 0.03, 0.03, mat(0x020617)), 0, 0.97, 0.09));
    return g;
}
function serverRack(height = 3.4) {
    const g = new THREE.Group();
    const frame = mat(PALETTE.darkMetal, {roughness: 0.38, metalness: 0.72});
    g.add(rbox(1.35, height, 1.15, 0.06, frame));
    const leds = [];
    const units = Math.floor(height / 0.42);
    for (let i = 0; i < units; i++) {
        const y = height / 2 - 0.32 - i * 0.42;
        const unit = rbox(1.16, 0.34, 0.08, 0.03,
            mat(i % 3 === 0 ? 0x334155 : 0x1f2c40, {roughness: 0.3, metalness: 0.65}));
        g.add(place(unit, 0, y, 0.6));
        for (let v = 0; v < 5; v++) {
            g.add(place(box(0.09, 0.2, 0.03, mat(0x0f172a, {roughness: 0.6})), -0.42 + v * 0.15, y, 0.65));
        }
        const led = ball(0.035, mat(0x22c55e, {emissive: 0x22c55e, emissiveIntensity: 2.4, roughness: 0.2}));
        g.add(place(led, 0.46, y + 0.07, 0.66));
        leds.push(led);
        const led2 = ball(0.028, mat(i % 2 ? 0x38bdf8 : 0xf59e0b,
            {emissive: i % 2 ? 0x38bdf8 : 0xf59e0b, emissiveIntensity: 2, roughness: 0.2}));
        g.add(place(led2, 0.46, y - 0.08, 0.66));
        leds.push(led2);
    }
    g.userData.leds = leds;
    return g;
}
function cable(points, color) {
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
    const m = new THREE.Mesh(new THREE.TubeGeometry(curve, 48, 0.045, 12),
        mat(color, {roughness: 0.42}));
    m.castShadow = true;
    return m;
}
function idCard() {
    const g = new THREE.Group();
    g.add(rbox(1.5, 0.95, 0.07, 0.09, mat(PALETTE.white, {roughness: 0.3})));
    g.add(place(rbox(1.5, 0.24, 0.03, 0.02, mat(PALETTE.red)), 0, 0.36, 0.05));
    const photo = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.21, 0.04, 32),
        mat(0xbae6fd, {roughness: 0.35}));
    g.add(place(photo, -0.48, -0.08, 0.06, Math.PI / 2));
    g.add(place(ball(0.11, mat(0xf2c49b, {roughness: 0.5})), -0.48, -0.02, 0.09));
    [0.12, -0.1, -0.3].forEach((y, i) =>
        g.add(place(rbox(0.62 - i * 0.13, 0.09, 0.03, 0.04, mat(0xcbd5e1)), 0.3, y, 0.06)));
    return g;
}

function orbitRings(accent = PALETTE.red) {
    // Thin metallic orbit rings + chrome sphere, as in the 3DLanding
    // sculpture: continuous rotation sells the 3D depth.
    const g = new THREE.Group();
    const chrome = mat(0xe8e8e2, {roughness: 0.14, metalness: 1, clearcoat: 0.2, envMapIntensity: 1.6});
    const ink = mat(0x12130f, {roughness: 0.42, metalness: 0.55});
    const acc = mat(accent, {roughness: 0.3, metalness: 0.35});
    const r1 = new THREE.Mesh(new THREE.TorusGeometry(3.55, 0.028, 16, 240), chrome);
    const r2 = new THREE.Mesh(new THREE.TorusGeometry(3.15, 0.02, 16, 240), ink);
    const r3 = new THREE.Mesh(new THREE.TorusGeometry(2.8, 0.018, 16, 240), acc);
    r1.rotation.set(1.25, 0.25, 0.3);
    r2.rotation.set(0.45, 1.15, -0.45);
    r3.rotation.set(1.7, -0.4, 0.9);
    const orb = ball(0.17, acc);
    orb.position.set(3.3, -1.9, 0.9);
    const chromeOrb = ball(0.12, chrome);
    chromeOrb.position.set(-3.45, 1.95, 0.6);
    g.add(r1, r2, r3, orb, chromeOrb);
    g.userData.rings = [r1, r2, r3];
    g.position.z = -0.9;
    return g;
}

function buildScenes() {
    const scenes = [];
    const floaters = []; // {obj, baseY, speed, phase, spin}

    // 1 — WHMCS modules assembling on a panel
    {
        const g = new THREE.Group();
        const panel = rbox(5.6, 3.9, 0.28, 0.16,
            mat(PALETTE.navy, {roughness: 0.24, metalness: 0.35}));
        g.add(panel);
        const inner = rbox(5.25, 3.55, 0.1, 0.12,
            mat(0x1b3560, {roughness: 0.2, metalness: 0.2, clearcoat: 0.9}));
        g.add(place(inner, 0, 0, 0.14));
        g.add(place(rbox(5.25, 0.42, 0.06, 0.03, mat(0x0b1f3a, {roughness: 0.3})), 0, 1.56, 0.22));
        [PALETTE.red, PALETTE.amber, PALETTE.teal].forEach((col, i) =>
            g.add(place(ball(0.07, mat(col)), 2.32 - i * 0.26, 1.56, 0.28)));
        const cols = ["#dc2626", "#ec008c", "#0d9488", "#0284c7", "#7c3aed", "#d97706"];
        const tiles = [];
        GLYPHS.forEach((draw, i) => {
            const tile = new THREE.Group();
            const body = rbox(1.42, 1.12, 0.3, 0.13, mat(new THREE.Color(cols[i]).getHex(), {roughness: 0.22}));
            tile.add(body);
            const face = new THREE.Mesh(new THREE.PlaneGeometry(0.92, 0.92),
                new THREE.MeshPhysicalMaterial({map: glyphTexture(draw, cols[i]), roughness: 0.35, transparent: true}));
            face.position.z = 0.16;
            tile.add(face);
            const tx = -1.68 + (i % 3) * 1.68;
            const ty = 0.72 - Math.floor(i / 3) * 1.42;
            tile.position.set(tx, ty, 0.42);
            tile.userData.home = new THREE.Vector3(tx, ty, 0.42);
            tile.userData.phase = i * 1.05;
            g.add(tile);
            tiles.push(tile);
        });
        const sh = place(shield(0.95), 3.15, 1.55, 0.7, 0, -0.35);
        const pl = place(telegramPlane(0.95), -3.25, -1.5, 0.8, 0, 0.3, 0.25);
        const sms = place(smsBubble(0.85), 3.3, -1.55, 0.6, 0, -0.3);
        g.add(sh, pl, sms);
        floaters.push({obj: sh, speed: 0.9, phase: 0}, {obj: pl, speed: 1.15, phase: 2},
            {obj: sms, speed: 1.0, phase: 4});
        g.userData.tiles = tiles;
        const rings = orbitRings([PALETTE.red, PALETTE.magenta, PALETTE.sky, PALETTE.teal][scenes.length]);
        g.add(rings);
        g.userData.rings = rings.userData.rings;
        scenes.push(g);
    }

    // 2 — client template windows
    {
        const g = new THREE.Group();
        const back = place(browserWindow(4.7, 3.1, 1, 0xe8edf6), -0.85, 0.55, -0.85, 0, 0.34);
        const front = place(browserWindow(5.0, 3.3, 0), 0.35, -0.1, 0.25, 0, -0.14);
        const ph = place(phone(2), 3.05, -0.55, 0.85, 0, -0.42, 0.05);
        g.add(back, front, ph);
        [PALETTE.red, PALETTE.magenta, PALETTE.teal, PALETTE.amber].forEach((col, i) => {
            const sw = place(rbox(0.52, 0.52, 0.16, 0.12, mat(col, {roughness: 0.2})),
                -2.9 + i * 0.68, -2.05, 0.7, -0.4, 0.3);
            g.add(sw);
            floaters.push({obj: sw, speed: 1.2, phase: i * 1.3, amp: 0.09});
        });
        const sms = place(smsBubble(0.8), -3.3, 1.7, 0.6, 0, 0.35);
        const sh = place(shield(0.8), 3.35, 1.75, 0.3, 0, -0.4);
        g.add(sms, sh);
        floaters.push({obj: sms, speed: 1.0, phase: 1}, {obj: sh, speed: 0.9, phase: 3},
            {obj: ph, speed: 0.8, phase: 2, amp: 0.1});
        const rings = orbitRings([PALETTE.red, PALETTE.magenta, PALETTE.sky, PALETTE.teal][scenes.length]);
        g.add(rings);
        g.userData.rings = rings.userData.rings;
        scenes.push(g);
    }

    // 3 — enterprise server racks + network
    {
        const g = new THREE.Group();
        const racks = [serverRack(3.7), serverRack(4.25), serverRack(3.35)];
        const leds = [];
        racks.forEach((rack, i) => {
            place(rack, -1.95 + i * 1.95, -0.15 + (i === 1 ? 0.28 : 0), i === 1 ? 0.25 : -0.35,
                0, (i - 1) * -0.16);
            g.add(rack);
            leds.push(...rack.userData.leds);
        });
        g.add(cable([[-1.95, 1.85, 0.3], [-1.2, 2.5, 0.7], [-0.2, 2.35, 0.55], [0, 2.15, 0.4]], PALETTE.magenta));
        g.add(cable([[1.95, 1.6, 0.2], [1.3, 2.45, 0.65], [0.4, 2.3, 0.5], [0, 2.15, 0.4]], PALETTE.sky));
        g.add(cable([[-2.6, -1.7, 0.8], [-1.2, -2.25, 1.15], [0.8, -2.2, 1.1], [2.6, -1.65, 0.75]], PALETTE.red));
        const hub = place(ball(0.3, mat(PALETTE.red, {roughness: 0.18, emissive: 0x7f1d1d, emissiveIntensity: 0.7})),
            0, 2.55, 0.45);
        g.add(hub);
        floaters.push({obj: hub, speed: 1.3, phase: 0, amp: 0.12});
        [[-2.7, 2.3], [2.7, 2.35], [-3.3, 0.9], [3.3, 0.85]].forEach(([nx, ny], i) => {
            const node = place(ball(0.17, mat([PALETTE.teal, PALETTE.amber, PALETTE.sky, PALETTE.magenta][i],
                {roughness: 0.2})), nx, ny, 0.3);
            g.add(node);
            g.add(cable([[nx, ny, 0.3], [nx * 0.55, ny + 0.35, 0.4], [0, 2.55, 0.45]],
                [PALETTE.teal, PALETTE.amber, PALETTE.sky, PALETTE.magenta][i]));
            floaters.push({obj: node, speed: 1.1, phase: i * 1.6, amp: 0.1});
        });
        const pl = place(telegramPlane(0.85), 3.35, -1.7, 0.9, 0, -0.3, 0.2);
        g.add(pl);
        floaters.push({obj: pl, speed: 1.15, phase: 2.5});
        g.userData.leds = leds;
        const rings = orbitRings([PALETTE.red, PALETTE.magenta, PALETTE.sky, PALETTE.teal][scenes.length]);
        g.add(rings);
        g.userData.rings = rings.userData.rings;
        scenes.push(g);
    }

    // 4 — website design devices
    {
        const g = new THREE.Group();
        const laptop = new THREE.Group();
        const lid = browserWindow(4.9, 3.25, 3, PALETTE.darkMetal);
        place(lid, 0, 0.35, -0.55, -0.1);
        laptop.add(lid);
        const base = rbox(5.05, 0.18, 3.0, 0.07,
            mat(0x334155, {roughness: 0.3, metalness: 0.7}));
        place(base, 0, -1.42, 0.75, 0.06);
        laptop.add(base);
        for (let r = 0; r < 4; r++) {
            for (let k = 0; k < 12; k++) {
                laptop.add(place(box(0.3, 0.045, 0.3, mat(0x0f172a, {roughness: 0.45})),
                    -2.05 + k * 0.37, -1.3, 0.05 + r * 0.42));
            }
        }
        laptop.add(place(rbox(1.5, 0.04, 0.85, 0.05, mat(0x475569, {roughness: 0.35, metalness: 0.5})),
            0, -1.29, 1.95));
        place(laptop, -0.5, 0.1, 0, 0, 0.22);
        g.add(laptop);
        const ph = place(phone(1), 3.15, -0.5, 0.9, 0, -0.45, 0.04);
        g.add(ph);
        const card = place(idCard(), -3.35, 1.75, 0.7, 0, 0.4, -0.08);
        const sh = place(shield(0.85), 3.45, 1.8, 0.4, 0, -0.4);
        const sms = place(smsBubble(0.85), -3.45, -1.65, 0.9, 0, 0.35);
        const pl = place(telegramPlane(0.9), 2.2, -2.1, 1.15, 0, -0.2, 0.2);
        g.add(card, sh, sms, pl);
        floaters.push({obj: card, speed: 0.85, phase: 0.5}, {obj: sh, speed: 0.95, phase: 2},
            {obj: sms, speed: 1.05, phase: 3.5}, {obj: pl, speed: 1.2, phase: 5},
            {obj: ph, speed: 0.8, phase: 1.5, amp: 0.1});
        const rings = orbitRings([PALETTE.red, PALETTE.magenta, PALETTE.sky, PALETTE.teal][scenes.length]);
        g.add(rings);
        g.userData.rings = rings.userData.rings;
        scenes.push(g);
    }

    floaters.forEach((f) => { f.baseY = f.obj.position.y; f.amp = f.amp ?? 0.16; });
    return {scenes, floaters};
}

export default function HeroScene({slide, rtl}) {
    const mountRef = useRef(null);
    const stateRef = useRef({slide, rtl});
    stateRef.current = {slide, rtl};

    useEffect(() => {
        const mount = mountRef.current;
        if (!mount) return undefined;
        let renderer;
        try {
            renderer = new THREE.WebGLRenderer({antialias: true, alpha: true});
        } catch (e) {
            return undefined; // CSS gradient backdrop remains
        }
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.18;
        mount.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        // Studio softbox environment (3DLanding Lightformers): big
        // white top light, red key side, magenta/teal fills — this
        // is what makes the metal/gloss read as "real".
        const envScene = new THREE.Scene();
        envScene.background = new THREE.Color(0x0a1020);
        const softbox = (color, intensity, w, h, pos) => {
            const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
                new THREE.MeshBasicMaterial({color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide}));
            m.position.set(...pos);
            m.lookAt(0, 0, 0);
            envScene.add(m);
        };
        softbox(0xffffff, 7, 12, 6, [0, 8, 3]);
        softbox(0xff3b30, 5, 4, 10, [-9, 1, 2]);
        softbox(0xec008c, 3.2, 5, 8, [9, -1, 1]);
        softbox(0x14b8a6, 2.2, 8, 4, [3, -7, -2]);
        softbox(0xbfd4ff, 2.6, 10, 5, [0, 2, -9]);
        const pmrem = new THREE.PMREMGenerator(renderer);
        scene.environment = pmrem.fromScene(envScene, 0.06).texture;
        scene.environmentIntensity = 0.95;
        scene.fog = new THREE.Fog(0x0b1f3a, 26, 46);

        const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
        camera.position.set(0, 0.6, 13.5);
        camera.lookAt(0, 0, 0);

        scene.add(new THREE.HemisphereLight(0xdbeafe, 0x1e1b4b, 0.55));
        const key = new THREE.DirectionalLight(0xffffff, 2.6);
        key.position.set(6, 9, 8);
        key.castShadow = true;
        key.shadow.mapSize.set(2048, 2048);
        key.shadow.camera.left = -9; key.shadow.camera.right = 9;
        key.shadow.camera.top = 7; key.shadow.camera.bottom = -7;
        key.shadow.radius = 6;
        key.shadow.bias = -0.0004;
        scene.add(key);
        const rimMagenta = new THREE.PointLight(0xec008c, 60, 30);
        rimMagenta.position.set(-9, 3, 4);
        scene.add(rimMagenta);
        const rimTeal = new THREE.PointLight(0x14b8a6, 42, 30);
        rimTeal.position.set(9, -2, 5);
        scene.add(rimTeal);

        const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 20),
            new THREE.ShadowMaterial({opacity: 0.4}));
        ground.rotation.x = -Math.PI / 2;
        ground.position.y = -2.85;
        ground.receiveShadow = true;
        scene.add(ground);

        // ambient particles for depth
        const pGeo = new THREE.BufferGeometry();
        const pCount = 260;
        const pPos = new Float32Array(pCount * 3);
        for (let i = 0; i < pCount; i++) {
            pPos[i * 3] = (Math.random() - 0.5) * 26;
            pPos[i * 3 + 1] = (Math.random() - 0.5) * 11;
            pPos[i * 3 + 2] = -3 - Math.random() * 6;
        }
        pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
        const particles = new THREE.Points(pGeo, new THREE.PointsMaterial({
            color: 0xbfdbfe, size: 0.055, transparent: true, opacity: 0.65, depthWrite: false,
        }));
        scene.add(particles);

        const {scenes, floaters} = buildScenes();
        const root = new THREE.Group();
        scenes.forEach((g) => root.add(g));
        scene.add(root);

        const resize = () => {
            const w = mount.clientWidth || 1;
            const h = mount.clientHeight || 1;
            renderer.setSize(w, h);
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
        };
        resize();
        const ro = new ResizeObserver(resize);
        ro.observe(mount);

        const mouse = {x: 0, y: 0};
        const onMouse = (e) => {
            const r = mount.getBoundingClientRect();
            // Clamped: the pointer may roam the text column (the
            // listener sits on the whole hero), rotation must stay
            // within the stage's extremes either way.
            mouse.x = THREE.MathUtils.clamp(((e.clientX - r.left) / r.width - 0.5) * 2, -1, 1);
            mouse.y = THREE.MathUtils.clamp(((e.clientY - r.top) / r.height - 0.5) * 2, -1, 1);
        };
        const heroEl = mount.closest(".cl-hero") || mount.parentElement;
        heroEl?.addEventListener("pointermove", onMouse);

        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        let raf = 0;
        let visible = true;
        const io = new IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting;
            if (visible && !reduced) loop();
        }, {threshold: 0.05});
        io.observe(mount);

        let lastNow = performance.now();
        let elapsed = 0;
        let shownSlide = stateRef.current.slide;
        const renderFrame = () => {
            const nowMs = performance.now();
            const dt = Math.min((nowMs - lastNow) / 1000, 0.05);
            lastNow = nowMs;
            elapsed += dt;
            const t = elapsed;
            const k = 1 - Math.exp(-dt * 7);
            const {slide: active, rtl: isRtl} = stateRef.current;
            // The canvas now lives in its own clipped stage column
            // (never under the copy), so the sculpture stays dead
            // centre — no sideways offset. Scale fits the stage:
            // scene half-extents ≈3.75 wide / ≈3.0 tall, camera
            // half-height at z=0 is tan(19°)·13.5 ≈ 4.65.
            root.position.set(0, 0.05, 0);
            const aspect = (mount.clientWidth || 1) / (mount.clientHeight || 1);
            const targetScale = THREE.MathUtils.clamp(
                Math.min((4.65 * aspect) / 4.45, 4.65 / 3.55), 0.5, 1.16);
            const s = reduced ? targetScale
                : root.scale.x + (targetScale - root.scale.x) * k;
            root.scale.setScalar(s);
            // Strong pointer reaction (3DLanding bar): the whole
            // sculpture turns toward the mouse, camera parallaxes,
            // the key light follows — damped, never snapping.
            const sway = reduced ? 0 : Math.sin(t * 0.32) * 0.16;
            const damp = 1 - Math.exp(-dt * 4.5);
            root.rotation.y += ((isRtl ? 0.14 : -0.14) + sway
                + mouse.x * 0.58 - root.rotation.y) * damp;
            root.rotation.x += (mouse.y * 0.34 - root.rotation.x) * damp;
            // Parallax kept small: the stage is narrower than the
            // old full-hero canvas, a big camera swing would shove
            // the sculpture against the clipped edge.
            camera.position.x += (mouse.x * 0.55 - camera.position.x) * damp;
            camera.position.y += (0.6 - mouse.y * 0.4 - camera.position.y) * damp;
            camera.lookAt(0, 0, 0);
            key.position.x = 6 + mouse.x * 5;
            key.position.y = 9 - mouse.y * 3.5;

            scenes.forEach((g, i) => {
                const offset = i - active;
                const targetX = offset * 27;
                g.position.x += (targetX - g.position.x) * k;
                g.rotation.y = THREE.MathUtils.clamp(-g.position.x * 0.045, -0.7, 0.7);
                g.visible = Math.abs(g.position.x) < 21;
                if (!reduced) {
                    g.position.y = Math.sin(t * 0.7 + i * 1.7) * 0.09;
                    (g.userData.rings || []).forEach((ring, ri) => {
                        ring.rotation.z += dt * (ri === 1 ? -0.22 : 0.16 + ri * 0.07);
                        ring.rotation.x += dt * 0.05 * (ri + 1);
                    });
                }
            });
            if (!reduced) {
                floaters.forEach((f) => {
                    f.obj.position.y = f.baseY + Math.sin(t * f.speed + f.phase) * f.amp;
                    f.obj.rotation.z += Math.sin(t * f.speed * 0.7 + f.phase) * 0.0009;
                });
                const tiles = scenes[0].userData.tiles || [];
                tiles.forEach((tile) => {
                    const k = (Math.sin(t * 0.55 + tile.userData.phase) + 1) / 2;
                    const lift = Math.pow(k, 6) * 0.55;
                    tile.position.z = tile.userData.home.z + lift;
                    tile.position.x = tile.userData.home.x + Math.sign(tile.userData.home.x || 1) * lift * 0.22;
                    tile.rotation.y = lift * 0.35;
                });
                const leds = scenes[2].userData.leds || [];
                leds.forEach((led, i) => {
                    led.material.emissiveIntensity = 1.2 + (Math.sin(t * 3.2 + i * 1.37) > 0.25 ? 1.8 : 0.15);
                });
                particles.rotation.y = t * 0.012;
            }
            shownSlide = active;
            renderer.render(scene, camera);
        };
        const loop = () => {
            cancelAnimationFrame(raf);
            const step = () => {
                if (!visible) return;
                renderFrame();
                raf = requestAnimationFrame(step);
            };
            step();
        };
        if (reduced) {
            // one static frame per slide change
            const iv = setInterval(() => {
                if (stateRef.current.slide !== shownSlide) renderFrame();
            }, 400);
            renderFrame();
            return () => { clearInterval(iv); cleanup(); };
        }
        loop();

        function cleanup() {
            cancelAnimationFrame(raf);
            ro.disconnect();
            io.disconnect();
            heroEl?.removeEventListener("pointermove", onMouse);
            scene.traverse((obj) => {
                obj.geometry?.dispose?.();
                const m = obj.material;
                if (Array.isArray(m)) m.forEach((mm) => { mm.map?.dispose?.(); mm.dispose?.(); });
                else if (m) { m.map?.dispose?.(); m.dispose?.(); }
            });
            pmrem.dispose();
            renderer.dispose();
            renderer.domElement.remove();
        }
        return cleanup;
    }, []);

    return <div ref={mountRef} className="cl-hero-gl" aria-hidden="true" />;
}
