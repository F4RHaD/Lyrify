/* ترانه‌یاب — TaraneYab
 * shared/detect.js: تشخیص این‌که متن لایریک از پیش فارسی است (تا ترجمه نشود).
 * این فایل هم به‌عنوان content script بارگذاری می‌شود و هم در تست‌های Node
 * (از طریق globalThis.TYshared) استفاده می‌شود.
 *
 * چرا حروف مختص زبان، نه محدودهٔ یونی‌کد؟ بلوک «عربی» (U+0600–06FF) حروف
 * فارسی، عربی، اردو و کردی را با هم شامل می‌شود؛ رجکس روی کل بلوک، متنِ
 * عربی را هم «فارسی» تشخیص می‌داد. تمایز واقعی در حروف اختصاصی است:
 *   فارسی: پ چ ژ گ و اشکال فارسی ی (U+06CC) و ک (U+06A9)
 *   عربی:  اشکال عربی ي (U+064A) و ك (U+0643) و ة
 *   اردو:  ٹ ڈ ڑ ں ے ہ (در فارسی نمی‌آیند)
 *   کردی سورانی: ە ۆ ێ ڵ ڕ (در فارسی نمی‌آیند)
 */
"use strict";

(function (g) {
  function countMatches(text, re) {
    const m = String(text || "").match(re);
    return m ? m.length : 0;
  }

  /* آیا این متن از پیش فارسی است؟ (false = قابل ترجمه) */
  function looksPersian(text) {
    const t = String(text || "");

    // اردو و کردی سورانی حروف اختصاصی خودشان را دارند → ترجمه شوند
    if (countMatches(t, /[\u0679\u0688\u0691\u06BA\u06D2\u06C1\u06BE]/gu) >= 2) return false; // ٹ ڈ ڑ ں ے ہ ھ
    if (countMatches(t, /[\u06D5\u06C6\u06CE\u06B5\u0695]/gu) >= 2) return false;            // ە ۆ ێ ڵ ڕ

    // پ/چ/ژ/گ فقط در فارسی (و اردو/کردی) هستند؛ دوتا یا بیشتر = قطعاً فارسی
    const faOnly = countMatches(t, /[\u067E\u0686\u0698\u06AF]/gu);
    if (faOnly >= 2) return true;

    // شمارش فرم‌های اختصاصی: ی/ک فارسی در برابر ي/ك عربی، و ة عربی
    const faYeh = countMatches(t, /\u06CC/gu); // ی
    const faKaf = countMatches(t, /\u06A9/gu); // ک
    const arYeh = countMatches(t, /\u064A/gu); // ي
    const arKaf = countMatches(t, /\u0643/gu); // ك
    const arTaa = countMatches(t, /\u0629/gu); // ة

    if (faYeh + faKaf + arYeh + arKaf + arTaa === 0) return faOnly > 0;

    const faScore = faOnly * 3 + faYeh + faKaf;
    const arScore = arYeh + arKaf + arTaa;
    return faScore > 0 && faScore >= arScore * 2;
  }

  g.TYshared = { looksPersian, countMatches };
})(typeof globalThis !== "undefined" ? globalThis : this);
