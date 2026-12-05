/* /install: shows the visitor's own steps first (open), the others stay below, folded. Without this script every guide is simply listed, folded.
   The detection only picks which guide to open; it is a guess from the user agent, so every guide stays one tap away.
   SZInstall.detect(ua, maxTouchPoints, uaPlatform) -> guide keys (data-guide in install.html), most specific first. uaPlatform: navigator.userAgentData.platform
   where the browser has it (Chromium), else undefined. */
(() => {
  const LABEL = {
    'iphone-safari': 'iPhone, Safari', 'ipad-safari': 'iPad, Safari', 'ios-other': 'iPhone or iPad, a browser other than Safari',
    'android-chrome': 'Android, Chrome', samsung: 'Samsung Galaxy, Samsung Internet', 'android-firefox': 'Android, Firefox', 'android-edge': 'Android, Microsoft Edge',
    'android-opera': 'Android, Opera', 'android-inapp': 'Android, a page opened inside another app', xiaomi: 'Xiaomi, Redmi or POCO', huawei: 'Huawei', desktop: 'a computer',
  };
  function detect(ua, touchPoints, platform) {
    ua = String(ua || '');
    // A page opened inside another app on Android: a WebView ("; wv)" in the UA, https://android-developers.googleblog.com/2024/12/user-agent-reduction-on-android-webview.html),
    // or the in-app browsers of Facebook (FBAN/FBAV), Instagram and LinkedIn. Their menus have no install item: open the page in Chrome first.
    // (Custom Tabs, e.g. from Gmail, carry Chrome's normal UA and cannot be told apart: the Chrome guide has the same note.)
    const inApp = /Android/.test(ua) && /; wv\)|FBAN|FBAV|Instagram|LinkedInApp/.test(ua);
    // iPadOS 13+ Safari says "Macintosh"; only an iPad has a touch screen with that UA.
    const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && (touchPoints || 0) > 1);
    if (ipad || /iPhone|iPod/.test(ua)) {
      if (/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|GSA\//.test(ua)) return ['ios-other', ipad ? 'ipad-safari' : 'iphone-safari'];
      return [ipad ? 'ipad-safari' : 'iphone-safari'];
    }
    if (/Android/.test(ua)) {
      const out = [];
      if (inApp) out.push('android-inapp', 'android-chrome');
      else if (/SamsungBrowser/.test(ua)) out.push('samsung');
      else if (/HuaweiBrowser|HuaweiHarmony|HarmonyOS/.test(ua)) out.push('huawei');
      else if (/Firefox\//.test(ua)) out.push('android-firefox');
      else if (/EdgA\//.test(ua)) out.push('android-edge');
      else if (/OPR\/|OPX\//.test(ua)) out.push('android-opera');
      else if (!/MiuiBrowser/.test(ua)) out.push('android-chrome');
      // Chrome hides the phone model since 2023 ("Android 10; K"), so a Xiaomi phone is only recognised from older UAs or the MIUI browser.
      if (/Xiaomi|XiaoMi|Redmi|POCO|MiuiBrowser|\bMI \d/i.test(ua)) out.push('xiaomi');
      return out.length ? out : ['android-chrome'];
    }
    // Android tablets can ask for the desktop site (Chrome does by default on tablets with a 10-inch screen or larger and 8 GB of RAM, and anyone can switch
    // it on; Samsung Internet too): the UA is then "X11; Linux x86_64" with no "Android", and the UA-CH platform says "Linux".
    // https://developer.chrome.com/blog/desktop-mode ; https://support.google.com/chrome/answer/13514529 ;
    // https://developer.samsung.com/internet/user-agent-string-format.html (desktop mode keeps "SamsungBrowser/"). A touch screen tells it apart from a computer;
    // userAgentData.platform "Android" (where a browser still reports it) counts too.
    if (platform === 'Android' || (/X11; Linux/.test(ua) && (touchPoints || 0) > 0)) return [/SamsungBrowser/.test(ua) ? 'samsung' : 'android-chrome'];
    return ['desktop'];
  }
  window.SZInstall = { detect };

  const mine = document.getElementById('in-mine');
  if (!mine) return;
  if (window.SZPwa && SZPwa.standalone()) { document.getElementById('in-installed').hidden = false; return; }
  const keys = detect(navigator.userAgent, navigator.maxTouchPoints, navigator.userAgentData && navigator.userAgentData.platform);
  const found = keys.map((k) => document.querySelector(`details[data-guide="${k}"]`)).filter(Boolean);
  if (!found.length) return;
  found.forEach((d, i) => { d.open = i === 0 || keys[i] === 'xiaomi'; mine.append(d); });
  document.getElementById('in-detected').textContent = 'This looks like ' + LABEL[keys[0]] + '. Not right? Pick yours under “Other phones and browsers”.';
  document.getElementById('in-all-h').textContent = 'Other phones and browsers';
  mine.hidden = false;
})();
