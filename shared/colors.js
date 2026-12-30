/* Lyrify
 * shared/colors.js: ابزارهای رنگ برای حالت‌های خودکار (هم‌رنگ متن اصلی) و
 * متضاد/مکمل (چرخ رنگ + تضمین خوانایی روی پس‌زمینهٔ کارت لایریک).
 */
"use strict";

(function (g) {
  function clampByte(n) {
    return Math.max(0, Math.min(255, Math.round(n)));
  }

  function parseColorRgb(str) {
    if (!str || typeof str !== "string") return null;
    const s = str.trim();
    const m = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)/i);
    if (m) {
      const alpha = m[4] !== undefined
        ? (m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]))
        : 1;
      if (isNaN(alpha) || alpha <= 0.05) return null;
      return [clampByte(Number(m[1])), clampByte(Number(m[2])), clampByte(Number(m[3]))];
    }
    const hx = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hx) {
      let h = hx[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      return [
        parseInt(h.slice(0, 2), 16),
        parseInt(h.slice(2, 4), 16),
        parseInt(h.slice(4, 6), 16)
      ];
    }
    return null;
  }

  function rgbToHex(rgb) {
    if (!rgb || rgb.length < 3) return "#ffffaa";
    return "#" + [rgb[0], rgb[1], rgb[2]]
      .map((v) => clampByte(v).toString(16).padStart(2, "0"))
      .join("");
  }

  function srgbToLinear(c) {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }

  function relativeLuminance(rgb) {
    return 0.2126 * srgbToLinear(rgb[0]) + 0.7152 * srgbToLinear(rgb[1]) + 0.0722 * srgbToLinear(rgb[2]);
  }

  function contrastRatio(rgbA, rgbB) {
    const l1 = relativeLuminance(rgbA);
    const l2 = relativeLuminance(rgbB);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }

  function rgbToHsl(rgb) {
    const r = rgb[0] / 255;
    const gr = rgb[1] / 255;
    const b = rgb[2] / 255;
    const max = Math.max(r, gr, b);
    const min = Math.min(r, gr, b);
    let h = 0;
    let s = 0;
    const l = (max + min) / 2;

    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r: h = (gr - b) / d + (gr < b ? 6 : 0); break;
        case gr: h = (b - r) / d + 2; break;
        case b: h = (r - gr) / d + 4; break;
      }
      h *= 60;
    }
    return { h, s, l };
  }

  function hue2rgb(p, q, t) {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  }

  function hslToRgb(hsl) {
    const h = (((hsl.h % 360) + 360) % 360) / 360;
    const s = Math.max(0, Math.min(1, hsl.s));
    const l = Math.max(0, Math.min(1, hsl.l));
    if (s === 0) {
      const v = clampByte(l * 255);
      return [v, v, v];
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    return [
      clampByte(hue2rgb(p, q, h + 1 / 3) * 255),
      clampByte(hue2rgb(p, q, h) * 255),
      clampByte(hue2rgb(p, q, h - 1 / 3) * 255)
    ];
  }

  /* محاسبهٔ رنگ متضاد/مکملِ خوانا نسبت به رنگ خط اصلی و پس‌زمینهٔ کارت.
   * - اگر خط اصلی اشباع رنگی دارد: چرخش ۱۸۰ درجه در چرخ رنگ (مکمل واقعی)
   * - اگر خط اصلی سفید/خاکستری/سیاه است: مکمل رنگ پس‌زمینهٔ کارت (یا رنگ گرم/سرد متضاد روی زمینهٔ خنثی)
   * - سپس روشنایی طوری تنظیم می‌شود که کنتراست با پس‌زمینه حداقل ۴.۵ باشد. */
  function computeComplementaryColor(textRgbInput, bgRgbInput, saturationPercent) {
    const textRgb = Array.isArray(textRgbInput) && textRgbInput.length >= 3
      ? textRgbInput
      : [255, 255, 255];
    const bgRgb = Array.isArray(bgRgbInput) && bgRgbInput.length >= 3
      ? bgRgbInput
      : [24, 24, 24];

    const bgIsDark = relativeLuminance(bgRgb) < 0.35;
    const textHsl = rgbToHsl(textRgb);
    const bgHsl = rgbToHsl(bgRgb);

    let compH;
    let compS;
    let compL;

    if (textHsl.s >= 0.16) {
      compH = (textHsl.h + 180) % 360;
      compS = Math.min(0.9, Math.max(0.58, textHsl.s));
      compL = bgIsDark ? Math.max(0.68, Math.min(0.82, textHsl.l)) : Math.min(0.36, Math.max(0.22, textHsl.l));
    } else if (bgHsl.s >= 0.12) {
      compH = (bgHsl.h + 180) % 360;
      compS = Math.min(0.9, Math.max(0.68, bgHsl.s + 0.18));
      compL = bgIsDark ? 0.74 : 0.30;
    } else {
      // متن و پس‌زمینه هر دو خنثی (سفید/خاکستری/سیاه) → مکمل خوانای گرم/سرد
      compH = bgIsDark ? 44 : 196;
      compS = bgIsDark ? 0.92 : 0.76;
      compL = bgIsDark ? 0.72 : 0.24;
    }

    let candidate = hslToRgb({ h: compH, s: compS, l: compL });
    let guard = 0;
    while (contrastRatio(candidate, bgRgb) < 4.5 && guard < 24) {
      compL = bgIsDark ? Math.min(0.95, compL + 0.03) : Math.max(0.08, compL - 0.03);
      candidate = hslToRgb({ h: compH, s: compS, l: compL });
      guard++;
    }

    const rawSat = (saturationPercent === undefined || saturationPercent === null || saturationPercent === "")
      ? 100
      : Number(saturationPercent);
    const satPct = isNaN(rawSat) ? 100 : Math.max(0, Math.min(150, Math.round(rawSat)));
    if (satPct === 100) {
      return rgbToHex(candidate);
    }
    if (satPct === 0) {
      return "#ffffff";
    }
    const scaledS = Math.max(0, Math.min(1, compS * (satPct / 100)));
    return rgbToHex(hslToRgb({ h: compH, s: scaledS, l: compL }));
  }

  g.LyrifyColors = {
    parseColorRgb,
    rgbToHex,
    relativeLuminance,
    contrastRatio,
    rgbToHsl,
    hslToRgb,
    computeComplementaryColor
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
