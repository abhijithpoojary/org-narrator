// Turns the app's dark stylesheet colours into the extension's light "paper and ink" palette.
// Every colour literal is mapped by role (read from its lightness, saturation and alpha):
//   dark neutral surfaces -> warm paper, light neutral text -> ink, light overlays (borders) -> ink hairlines,
//   dark overlays (shadows) -> soft warm shadows, bright accents -> deeper, calmer pigments.
// The hand-made layer in extension/theme/*.css then sets the identity on top.

const PAPER_HUE = 222; // cool neutral, to sit with the white surfaces

function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360 / 360;
    if (s === 0) return [l, l, l].map((v) => Math.round(v * 255));
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const f = (t) => {
        t = (t + 1) % 1;
        if (t < 1 / 6) return p + (q - p) * 6 * t;
        if (t < 1 / 2) return q;
        if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
        return p;
    };
    return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((v) => Math.round(v * 255));
}

function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h * 60, s, l];
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round = (a) => Math.round(a * 1000) / 1000;

// Calmer pigments for the bright accent hues of the dark theme
function pigmentHue(h) {
    if (h >= 225 && h < 285) return h - 8;   // indigo/violet -> a little bluer, less electric
    if (h >= 285 && h < 330) return h + 6;   // purple -> plum
    return h;
}

/** One colour [r,g,b,a] in the dark theme -> its light-theme colour. */
export function mapColor([r, g, b, a]) {
    const [h, s, l] = rgbToHsl(r, g, b);
    // Neutral = little colour in absolute terms (the dark theme's navy has a high HSL saturation but a tiny spread)
    const neutral = (Math.max(r, g, b) - Math.min(r, g, b)) / 255 < 0.18;
    if (r === 255 && g === 255 && b === 255 && a === 1) return [255, 255, 255, 1]; // text on coloured buttons
    if (neutral) {
        if (a < 1) {
            if (l > 0.4) return [...hslToRgb(PAPER_HUE, 0.2, 0.18), round(clamp(a * 0.85, 0.04, 0.3))]; // hairlines, hovers
            return [...hslToRgb(PAPER_HUE, 0.25, 0.25), round(clamp(a * 0.22, 0.03, 0.14))];             // shadows, scrims
        }
        if (l < 0.3) return hslToRgb(PAPER_HUE, 0.25, clamp(0.955 + (l - 0.06) * 0.35, 0.95, 0.99)).concat(1); // surfaces
        return hslToRgb(PAPER_HUE, 0.14, clamp(1.04 - l, 0.15, 0.5)).concat(1);                                // text
    }
    const hue = pigmentHue(h);
    if (a < 1) {
        // tints and glows: same hue, mid lightness, lighter touch
        return [...hslToRgb(hue, clamp(s * 0.7, 0.25, 0.6), 0.45), round(clamp(a * 0.75, 0.04, 0.45))];
    }
    // solid accents become ink-dark enough to read on paper
    return hslToRgb(hue, clamp(s * 0.55, 0.3, 0.55), clamp(Math.min(l, 0.42) - (l > 0.6 ? 0.04 : 0), 0.26, 0.42)).concat(1);
}

function hex(n) {
    return n.toString(16).padStart(2, '0');
}

function format([r, g, b, a]) {
    return a === 1 ? `#${hex(r)}${hex(g)}${hex(b)}` : `rgba(${r}, ${g}, ${b}, ${a})`;
}

/** Recolours every hex and rgb()/rgba() literal in a stylesheet. */
export function recolor(css) {
    return css
        .replace(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)/g, (_, r, g, b, a) =>
            format(mapColor([+r, +g, +b, a === undefined ? 1 : +a])))
        .replace(/#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g, (_, x) => {
            const full = x.length === 3 ? x.split('').map((c) => c + c).join('') : x;
            const n = (i) => parseInt(full.slice(i, i + 2), 16);
            return format(mapColor([n(0), n(2), n(4), full.length === 8 ? round(n(6) / 255) : 1]));
        });
}
