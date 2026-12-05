/* /install: shows the visitor's own steps first (open), the others stay below, folded. Without this script every guide is simply listed, folded.
   The detection only picks which guide to open; it is a guess from the user agent, so every guide stays one tap away.
   SZInstall.detect(ua, maxTouchPoints) -> guide keys (data-guide in install.html), most specific first. */
(() => {
  const LABEL = {
    'iphone-safari': 'iPhone, Safari', 'ipad-safari': 'iPad, Safari', 'ios-other': 'iPhone or iPad, a browser other than Safari',
    'android-chrome': 'Android, Chrome', samsung: 'Samsung Galaxy, Samsung Internet', 'android-firefox': 'Android, Firefox', 'android-edge': 'Android, Microsoft Edge',
    'android-opera': 'Android, Opera', xiaomi: 'Xiaomi, Redmi or POCO', huawei: 'Huawei', desktop: 'a computer',
  };
  function detect(ua, touchPoints) {
    ua = String(ua || '');
    // iPadOS 13+ Safari says "Macintosh"; only an iPad has a touch screen with that UA.
    const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && (touchPoints || 0) > 1);
    if (ipad || /iPhone|iPod/.test(ua)) {
      if (/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|GSA\//.test(ua)) return ['ios-other', ipad ? 'ipad-safari' : 'iphone-safari'];
      return [ipad ? 'ipad-safari' : 'iphone-safari'];
    }
    if (/Android/.test(ua)) {
      const out = [];
      if (/SamsungBrowser/.test(ua)) out.push('samsung');
      else if (/HuaweiBrowser|HuaweiHarmony|HarmonyOS/.test(ua)) out.push('huawei');
      else if (/Firefox\//.test(ua)) out.push('android-firefox');
      else if (/EdgA\//.test(ua)) out.push('android-edge');
      else if (/OPR\/|OPX\//.test(ua)) out.push('android-opera');
      else if (!/MiuiBrowser/.test(ua)) out.push('android-chrome');
      // Chrome hides the phone model since 2023 ("Android 10; K"), so a Xiaomi phone is only recognised from older UAs or the MIUI browser.
      if (/Xiaomi|XiaoMi|Redmi|POCO|MiuiBrowser|\bMI \d/i.test(ua)) out.push('xiaomi');
      return out.length ? out : ['android-chrome'];
    }
    return ['desktop'];
  }
  window.SZInstall = { detect };

  const mine = document.getElementById('in-mine');
  if (!mine) return;
  if (window.SZPwa && SZPwa.standalone()) { document.getElementById('in-installed').hidden = false; return; }
  const keys = detect(navigator.userAgent, navigator.maxTouchPoints);
  const found = keys.map((k) => document.querySelector(`details[data-guide="${k}"]`)).filter(Boolean);
  if (!found.length) return;
  found.forEach((d, i) => { d.open = i === 0 || keys[i] === 'xiaomi'; mine.append(d); });
  document.getElementById('in-detected').textContent = 'This looks like ' + LABEL[keys[0]] + '. Not right? Pick yours under “Other phones and browsers”.';
  document.getElementById('in-all-h').textContent = 'Other phones and browsers';
  mine.hidden = false;
})();
