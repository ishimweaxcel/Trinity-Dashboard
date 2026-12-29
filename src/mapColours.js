/* Colours for map classes. Terracotta is left out on purpose: it belongs to the interface. */
export const CHART_PALETTE = [
  "#4668C0","#B58A12","#8A4FA8","#5E9A2E","#D873A8","#0F6F78",
  "#8FA3E0","#7A5C1E","#BC93D1","#36611A","#8E2F63","#58B3BB",
];

/* Common land cover names get the colour people expect. Wetland comes before water. */
const CLASS_COLOURS = [
  [/^(natural |planted |dense |open )?(forest|woodland|trees?)\b/i, "#2F7D4F"],
  [/^(crop ?lands?|crops?|agricultur\w*|farm ?land)\b/i, "#C9A227"],
  [/^(wet ?lands?|marsh|swamp)\b/i, "#6DBFA8"],
  [/^(open |surface )?water( bod(y|ies))?$/i, "#2C7FB8"],
  [/^(built[ -]?up|urban|settlements?|buildings?)\b/i, "#5B5B5B"],
  [/^(bare|barren)( ?(land|soil|ground))?$/i, "#B09A7D"],
];

function shade(hex, t) {
  const to = t > 0 ? 255 : 0, k = Math.abs(t);
  return "#" + [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16);
    return Math.round(c + (to - c) * k).toString(16).padStart(2, "0");
  }).join("");
}
const SHADES = [0, 0.35, -0.3, 0.55];

export function buildColorMap(features, field) {
  if (!features?.length || !field) return {};
  const map = {}, used = {};
  let next = 0;
  new Set(features.map(f => String(f.properties?.[field] ?? "N/A"))).forEach(v => {
    const k = CLASS_COLOURS.findIndex(([re]) => re.test(v.trim()));
    const n = k < 0 ? 0 : (used[k] = (used[k] ?? -1) + 1);
    map[v] = k >= 0 && n < SHADES.length
      ? shade(CLASS_COLOURS[k][1], SHADES[n])
      : CHART_PALETTE[next++ % CHART_PALETTE.length];
  });
  return map;
}

/* Default colours, with the ones the user picked in the symbol editor on top. */
export function classColours(features, field, custom) {
  const map = buildColorMap(features, field);
  Object.keys(map).forEach(k => { if (custom?.[k]) map[k] = custom[k]; });
  return map;
}
