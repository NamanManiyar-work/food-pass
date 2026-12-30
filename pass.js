import { SOCIETY } from "./config.js";
import { configured, watchPass } from "./store.js";
import { parseToken, balance } from "./logic.js";
import { tr } from "./i18n.js";
import { h, qrSvg } from "./ui.js";

const $main = document.getElementById("main");
let lang = null, pass, qr;

function render() {
  const L = lang || pass?.lang || "en";
  const t = (k, v) => tr(L, k, v);
  document.getElementById("title").textContent = SOCIETY[L];
  document.getElementById("sub").textContent = t("foodPass");
  document.getElementById("lang").textContent = L === "en" ? "ગુજરાતી" : "English";
  if (pass === undefined) return $main.replaceChildren(h("p", { class: "card" }, t("loading")));
  if (!pass || !pass.active) return $main.replaceChildren(h("p", { class: "card warn" }, t("passBad")));
  const bal = balance(pass), done = pass.served >= pass.members;
  qr ??= qrSvg(location.href);
  $main.replaceChildren(h("div", { class: "card ticket status " + (bal > 0 ? "unpaid" : done ? "done" : "ok") },
    h("div", { class: "badge" }, t(bal > 0 ? "stUnpaid" : done ? "stDone" : "stOk")),
    h("h2", {}, pass.flatId),
    h("p", {}, pass.name),
    h("p", {}, h("b", {}, pass.eventName), h("br"), pass.eventDate),
    qr,
    h("div", { class: "nums" }, [[pass.members, "members"], [pass.served, "served"], [pass.members - pass.served, "left"]].map(([v, k]) =>
      h("div", {}, h("b", {}, v), h("small", {}, t(k))))),
    pass.jain ? h("p", {}, `${t("jainShort")}: ${pass.jain}`) : null,
    bal > 0 && h("div", { class: "alert" }, t("passUnpaid", { n: bal })),
    h("p", { class: "hint" }, t("passHint"))));
}

document.getElementById("lang").addEventListener("click", () => {
  lang = (lang || pass?.lang || "en") === "en" ? "gu" : "en"; render();
});
const token = parseToken(location.hash);
if (!token || !configured) pass = null;
else watchPass(token, (p) => { pass = p; render(); }, () => { pass = null; render(); });
addEventListener("hashchange", () => location.reload());
render();
