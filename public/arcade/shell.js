/* Shared UGLY ARCADE header context: test balances and the test-only banner. No Discord/OAuth here. */
(function () {
  var fmt = function (n) { return Number(n).toLocaleString("en-US", { maximumFractionDigits: 3 }); };
  var box = document.getElementById("uaBalances");
  var banner = document.getElementById("uaTestbar");
  function off(text) {
    if (box) box.innerHTML = '<span class="ua-bal ua-bal--off"><small>Test wallet</small><strong>' + text + "</strong></span>";
  }
  async function refresh() {
    try {
      var r = await fetch("/api/test-arcade/session", { cache: "no-store" });
      if (r.status === 404) return off("Off");
      if (!r.ok) throw new Error("bad");
      var p = await r.json();
      if (box) box.innerHTML =
        '<span class="ua-bal"><small>Arcade credits · test</small><strong>' + fmt(p.account.balances.credits) + "</strong></span>" +
        '<span class="ua-bal ua-bal--charm"><small>TEST-CHARM</small><strong>' + fmt(p.account.balances.testCharm) + "</strong></span>";
      if (banner) banner.hidden = false;
      document.dispatchEvent(new CustomEvent("arcade:account", { detail: p }));
    } catch (e) { off("Unavailable"); }
  }
  window.addEventListener("arcade:balance", refresh);
  refresh();
  window.UglyArcade = { refresh: refresh, fmt: fmt };
})();
