/* Shared UGLY ARCADE header context. Production shows an honest "wallet unavailable" chip; the isolated
   test wallet appears only when /api/arcade/status reports it (never in production). No Discord/OAuth here. */
(function () {
  var fmt = function (n) { return Number(n).toLocaleString("en-US", { maximumFractionDigits: 3 }); };
  var box = document.getElementById("uaBalances");
  var banner = document.getElementById("uaTestbar");
  function chip(label, value) {
    if (box) box.innerHTML = '<span class="ua-bal ua-bal--off"><small>' + label + "</small><strong>" + value + "</strong></span>";
  }
  async function refresh() {
    var status;
    try {
      var s = await fetch("/api/arcade/status", { cache: "no-store" });
      if (!s.ok) throw new Error("bad");
      status = await s.json();
    } catch (e) { chip("Wallet", "Status unavailable"); return; }
    window.UglyArcade.status = status;
    if (!status.testWallet) {
      chip("Wallet", "Unavailable");
      if (box) box.setAttribute("aria-label", "Wallet unavailable, open the wallet status page");
      if (banner) banner.hidden = true;
      document.dispatchEvent(new CustomEvent("arcade:account", { detail: { status: status, account: null } }));
      return;
    }
    try {
      var r = await fetch("/api/test-arcade/session", { cache: "no-store" });
      if (!r.ok) throw new Error("bad");
      var p = await r.json();
      box.innerHTML =
        '<span class="ua-bal"><small>Arcade credits · test</small><strong>' + fmt(p.account.balances.credits) + "</strong></span>" +
        '<span class="ua-bal ua-bal--charm"><small>TEST-CHARM</small><strong>' + fmt(p.account.balances.testCharm) + "</strong></span>";
      box.setAttribute("aria-label", "Test balances, open the test wallet");
      if (banner) banner.hidden = false;
      document.dispatchEvent(new CustomEvent("arcade:account", { detail: { status: status, account: p.account } }));
    } catch (e) { chip("Test wallet", "Unavailable"); }
  }
  window.UglyArcade = { refresh: refresh, fmt: fmt, status: null };
  window.addEventListener("arcade:balance", refresh);
  refresh();
})();
